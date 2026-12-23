import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BACKUP_FORMAT_VERSION, EXPORT_TABLES, exportTenantData, validateBackupManifest } from './backup-utils.js';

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


test('the dated history tables are backed up after the rows they reference', () => {
  assert.ok(EXPORT_TABLES.indexOf('service_price_history') > EXPORT_TABLES.indexOf('Services'));
  assert.ok(EXPORT_TABLES.indexOf('client_settings_history') > EXPORT_TABLES.indexOf('client_profiles'));
});

test('a backup of an older format (2.0, or 3.0 with the claim batches) is refused before anything is written; the old shapes are not converted', () => {
  assert.equal(BACKUP_FORMAT_VERSION, '3.2');
  const base = { org_id: 'org-a', created_at: '2026-12-13T00:00:00Z', tables: {} };
  assert.deepEqual(validateBackupManifest({ ...base, version: '2.0' }), { valid: false, error: 'unsupported_manifest_version' });
  assert.deepEqual(validateBackupManifest({ ...base, version: '3.0' }), { valid: false, error: 'unsupported_manifest_version' });
  assert.ok(!EXPORT_TABLES.some((table) => /batch/.test(table)));
  assert.equal(validateBackupManifest({ ...base, version: BACKUP_FORMAT_VERSION }).valid, true);
});

test('the dated track amounts are backed up after the tracks', () => {
  assert.ok(EXPORT_TABLES.indexOf('hmo_track_price_history') > EXPORT_TABLES.indexOf('hmo_provider_tracks'));
});
