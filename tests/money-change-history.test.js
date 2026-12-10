import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { SETUP_SQL_SCRIPT } from '../database/setup-sql.js';

/** The fields a trigger tracks, from `EXECUTE FUNCTION public.record_money_change(...)`. */
function trackedFields(triggerName) {
  const match = SETUP_SQL_SCRIPT.match(new RegExp(
    `CREATE OR REPLACE TRIGGER ${triggerName}\\s+AFTER ([A-Z ]+?) ON public\\.(\\w+)\\s+FOR EACH ROW\\s+EXECUTE FUNCTION public\\.record_money_change\\(([^)]*)\\)`,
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

describe('the money change history (stage 7 S4)', () => {
  it('records a participant status change and a deleted participant', () => {
    const trigger = trackedFields('trg_lesson_participants_money_change');
    assert.equal(trigger.table, 'lesson_participants');
    assert.equal(trigger.events, 'UPDATE OR DELETE');
    assert.ok(trigger.fields.includes('participant_status'));
  });

  it('records every change of an HMO authorization; a new column must be classified here', () => {
    const trigger = trackedFields('trg_hmo_authorizations_money_change');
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
    const trigger = trackedFields('trg_client_settings_history_money_change');
    assert.equal(trigger.table, 'client_settings_history');
    assert.equal(trigger.events, 'INSERT OR UPDATE OR DELETE');
    assert.deepEqual(trigger.fields, ['setting_key', 'effective_date', 'settings_value']);
  });
});
