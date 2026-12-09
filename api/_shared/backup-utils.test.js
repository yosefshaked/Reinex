import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXPORT_TABLES, exportTenantData, normalizeRestoreRow } from './backup-utils.js';

function clientWithTables(tables) {
  return {
    rpc: async () => ({ data: tables.map(table_name => ({ table_name })) }),
    from: () => ({ select: () => ({ eq: async () => ({ data: [] }) }) }),
  };
}

test('the shared migration ledger does not block or enter an organization backup', async () => {
  const manifest = await exportTenantData(clientWithTables([...EXPORT_TABLES, 'schema_migrations']), 'org-a');
  assert.deepEqual(Object.keys(manifest.tables), EXPORT_TABLES);
  assert.equal(Object.hasOwn(manifest.tables, 'schema_migrations'), false);
});

test('an unclassified table still blocks backup', async () => {
  const client = clientWithTables([...EXPORT_TABLES, 'new_tenant_table']);
  await assert.rejects(exportTenantData(client, 'org-a'), /not included.*new_tenant_table/);
});

test('SettingsHistory is restored after Employees, which an employee version references', () => {
  assert.ok(EXPORT_TABLES.indexOf('SettingsHistory') > EXPORT_TABLES.indexOf('Employees'));
});

test('a restore writes an old organisation version of SettingsHistory with a NULL employee', () => {
  const row = { id: 'v1', key: 'leave_pay_policy', employee_id: '00000000-0000-0000-0000-000000000000' };
  assert.equal(normalizeRestoreRow('SettingsHistory', row).employee_id, null);
  assert.equal(normalizeRestoreRow('RateHistory', row), row);
});
