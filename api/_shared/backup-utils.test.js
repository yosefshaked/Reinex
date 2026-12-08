import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXPORT_TABLES, exportTenantData } from './backup-utils.js';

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
