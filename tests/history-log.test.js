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

  it('makes "who changed" mandatory: the actor check, and a failure when none is known', () => {
    assert.match(SETUP_SQL_SCRIPT, /CONSTRAINT history_log_actor_check CHECK \(num_nonnulls\(changed_by, changed_by_system\) = 1\)/);
    assert.match(SETUP_SQL_SCRIPT, /RAISE EXCEPTION 'history_actor_missing/);
    assert.match(SETUP_SQL_SCRIPT, /SELECT set_config\('reinex\.actor', 'system:setup_sql', false\);/);
  });
});
