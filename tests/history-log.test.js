import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { SETUP_SQL_SCRIPT } from '../database/setup-sql.js';

/** The fields a trigger tracks, from `EXECUTE FUNCTION public.record_history(...)`. */
function trackedFields(triggerName) {
  const match = SETUP_SQL_SCRIPT.match(new RegExp(
    `CREATE OR REPLACE TRIGGER ${triggerName}\\s+AFTER ([A-Z ]+?) ON public\\.(\\w+)\\s+FOR EACH ROW\\s+EXECUTE FUNCTION public\\.record_history\\(([^)]*)\\)`,
  ));
  assert.ok(match, `${triggerName} is created in database/setup-sql.js`);
  return {
    events: match[1].trim(),
    table: match[2],
    fields: match[3].split(',').map((field) => field.trim().replace(/^'|'$/g, '')).filter(Boolean),
  };
}

/** The columns of a table, from its CREATE TABLE and later ADD COLUMN lines in the snapshot. */
function tableColumns(table) {
  const create = SETUP_SQL_SCRIPT.match(new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table} \\(([\\s\\S]*?)\\n\\);`));
  assert.ok(create, `CREATE TABLE public.${table}`);
  const columns = new Set(create[1].split('\n')
    .map((line) => line.trim().match(/^([a-z_]+) /)?.[1])
    .filter((name) => name && name !== 'constraint'));
  for (const added of SETUP_SQL_SCRIPT.matchAll(new RegExp(`ALTER TABLE public\\.${table}[\\s\\S]*?;`, 'g'))) {
    for (const column of added[0].matchAll(/ADD COLUMN IF NOT EXISTS ([a-z_]+)/g)) columns.add(column[1]);
  }
  return columns;
}

describe('history_log: the tracked tables and fields', () => {
  it('records a lesson: created, every field that changes what it is, and deleted', () => {
    const trigger = trackedFields('trg_lesson_instances_history');
    assert.equal(trigger.table, 'lesson_instances');
    assert.equal(trigger.events, 'INSERT OR UPDATE OR DELETE');
    // Columns that do not change the lesson itself: bookkeeping, and the closure removed in S8.
    const untracked = new Set([
      'id', 'org_id', 'applied_override_id', 'documentation_status', 'is_closed', 'closed_reason', 'closed_by',
      'closed_at', 'version', 'created_by', 'updated_by', 'created_at', 'updated_at',
    ]);
    const unclassified = [...tableColumns('lesson_instances')]
      .filter((column) => !untracked.has(column) && !trigger.fields.includes(column));
    assert.deepEqual(unclassified, [], 'track the column in the trigger, or list it as untracked');
  });

  it('records a participant: joining, every field that changes its lesson or charge, and leaving', () => {
    const trigger = trackedFields('trg_lesson_participants_history');
    assert.equal(trigger.table, 'lesson_participants');
    assert.equal(trigger.events, 'INSERT OR UPDATE OR DELETE');
    // Columns that do not change the participation: bookkeeping, documentation (the session report
    // has its own record), the lock removed in S8, and legacy price columns nothing reads.
    const untracked = new Set([
      'id', 'org_id', 'price_charged', 'pricing_breakdown', 'documentation_ref', 'attendance_confirmed_at',
      'attendance_confirmed_by', 'documented_at', 'documented_by', 'locked_at', 'version', 'updated_by',
      'metadata', 'charge_waived_by',
    ]);
    const unclassified = [...tableColumns('lesson_participants')]
      .filter((column) => !untracked.has(column) && !trigger.fields.includes(column));
    assert.deepEqual(unclassified, [], 'track the column in the trigger, or list it as untracked');
  });

  it('records every change of an HMO authorization; a new column must be classified here', () => {
    const trigger = trackedFields('trg_hmo_authorizations_history');
    assert.equal(trigger.table, 'hmo_authorizations');
    assert.equal(trigger.events, 'INSERT OR UPDATE OR DELETE');
    // Columns that do not change what is charged or claimed.
    const notMoney = new Set([
      'id', 'org_id', 'provider_id', 'authorization_reference', 'reminder_date',
      'workflow_notes_override', 'notes', 'metadata', 'created_at', 'updated_at',
    ]);
    const unclassified = [...tableColumns('hmo_authorizations')]
      .filter((column) => !notMoney.has(column) && !trigger.fields.includes(column));
    assert.deepEqual(unclassified, [], 'track the column in the trigger, or list it as not money');
  });

  it('records every version of a client\'s dated status and personal price', () => {
    const trigger = trackedFields('trg_client_settings_history_history');
    assert.equal(trigger.table, 'client_settings_history');
    assert.equal(trigger.events, 'INSERT OR UPDATE OR DELETE');
    assert.deepEqual(trigger.fields, ['setting_key', 'effective_date', 'settings_value']);
  });

  it('records a recurring template: created, every field that changes when and with whom it runs, and deleted', () => {
    const trigger = trackedFields('trg_lesson_templates_history');
    assert.equal(trigger.table, 'lesson_templates');
    assert.equal(trigger.events, 'INSERT OR UPDATE OR DELETE');
    // Columns that do not change when, with whom or for how much the template runs.
    const untracked = new Set(['id', 'org_id', 'notes_internal', 'flags', 'version', 'created_at', 'updated_at', 'metadata']);
    const unclassified = [...tableColumns('lesson_templates')]
      .filter((column) => !untracked.has(column) && !trigger.fields.includes(column));
    assert.deepEqual(unclassified, [], 'track the column in the trigger, or list it as untracked');
    assert.equal(tableColumns('lesson_templates').has('supersedes_template_id'), false, 'migration 0018 dropped it');
  });

  it('records the pay facts: non-lesson hours, bonuses and deductions, leave requests', () => {
    const expected = {
      trg_employee_attendance_records_history: ['employee_attendance_records', ['employee_id', 'attendance_date', 'status', 'other_minutes', 'notes']],
      trg_finance_corrections_history: ['finance_corrections', ['employee_id', 'correction_type', 'amount', 'effective_date', 'notes']],
      trg_employee_leave_entries_history: ['employee_leave_entries', [
        'employee_id', 'leave_type', 'status', 'duration_mode', 'half_day_part', 'start_date', 'end_date', 'reason', 'notes', 'approved_by',
      ]],
    };
    for (const [name, [table, fields]] of Object.entries(expected)) {
      const trigger = trackedFields(name);
      assert.equal(trigger.table, table);
      assert.equal(trigger.events, 'INSERT OR UPDATE OR DELETE');
      assert.deepEqual(trigger.fields, fields);
    }
  });

  it('records only the rows that are not derived or already kept: manual leave balance rows, session reports, the in-place fields of a submission line', () => {
    assert.match(SETUP_SQL_SCRIPT, /trg_employee_leave_balance_events_history_insert\s+AFTER INSERT ON public\.employee_leave_balance_events\s+FOR EACH ROW\s+WHEN \(NEW\.event_type <> 'usage'\)/);
    assert.match(SETUP_SQL_SCRIPT, /trg_employee_leave_balance_events_history_change\s+AFTER UPDATE OR DELETE ON public\.employee_leave_balance_events\s+FOR EACH ROW\s+WHEN \(OLD\.event_type <> 'usage'\)/);
    assert.match(SETUP_SQL_SCRIPT, /trg_session_reports_history\s+AFTER UPDATE OR DELETE ON public\.form_submissions\s+FOR EACH ROW\s+WHEN \(OLD\.lesson_participant_id IS NOT NULL\)\s+EXECUTE FUNCTION public\.record_history\('answers', 'metadata\.notes', 'reviewed_by', 'reviewed_at', 'locked_at'\)/);
    const submissions = trackedFields('trg_insurance_submissions_history');
    assert.equal(submissions.events, 'UPDATE', 'the line\'s own columns record its submission, voiding and rejection');
    assert.deepEqual(submissions.fields, ['client_charge', 'resolution', 'resolution_note']);
    assert.doesNotMatch(SETUP_SQL_SCRIPT, /ON public\.hmo_month_closures\s+FOR EACH ROW\s+EXECUTE FUNCTION public\.record_history/, 'a closure is a row with who and when');
    assert.doesNotMatch(SETUP_SQL_SCRIPT, /ON public\.employee_leave_days\s+FOR EACH ROW\s+EXECUTE FUNCTION public\.record_history/, 'leave days are rebuilt from the request');
  });

  it('keeps audit_log and history_log append-only, and audit_log for at least 24 months', () => {
    assert.match(SETUP_SQL_SCRIPT, /CREATE OR REPLACE TRIGGER trg_audit_log_append_only\s+BEFORE UPDATE OR DELETE ON public\.audit_log/);
    assert.match(SETUP_SQL_SCRIPT, /CREATE OR REPLACE TRIGGER trg_history_log_append_only\s+BEFORE UPDATE OR DELETE ON public\.history_log/);
    assert.match(SETUP_SQL_SCRIPT, /WHEN 'critical' THEN base_timestamp \+ interval '7 years'\s+ELSE base_timestamp \+ interval '24 months'/);
    assert.match(SETUP_SQL_SCRIPT, /DELETE FROM public\.audit_log WHERE expires_at < now\(\);/);
  });

  it('makes "who changed" mandatory: the actor check, and a failure when none is known', () => {
    assert.match(SETUP_SQL_SCRIPT, /CONSTRAINT history_log_actor_check CHECK \(num_nonnulls\(changed_by, changed_by_system\) = 1\)/);
    assert.match(SETUP_SQL_SCRIPT, /RAISE EXCEPTION 'history_actor_missing/);
    assert.match(SETUP_SQL_SCRIPT, /SELECT set_config\('reinex\.actor', 'system:setup_sql', false\);/);
  });
});
