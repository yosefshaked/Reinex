import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EXPORT_TABLES, exportTenantData, normalizeRestoreRow, upgradeLegacyBackupTables } from './backup-utils.js';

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

test('the dated history tables are backed up after the rows they reference', () => {
  assert.ok(EXPORT_TABLES.indexOf('service_price_history') > EXPORT_TABLES.indexOf('Services'));
  assert.ok(EXPORT_TABLES.indexOf('client_settings_history') > EXPORT_TABLES.indexOf('client_profiles'));
});

test('a backup from before the dated status and prices restores them as versions from 2000-01-01', () => {
  const upgraded = upgradeLegacyBackupTables({
    Services: [
      { id: 'svc-1', org_id: 'org-a', name: 'רכיבה', default_customer_charge_amount: 12000 },
      { id: 'svc-2', org_id: 'org-a', name: 'ללא מחיר', default_customer_charge_amount: null },
    ],
    client_profiles: [
      { id: 'cp-1', org_id: 'org-a', is_active: false },
      { id: 'cp-2', org_id: 'org-a', is_active: true },
    ],
    students: [{ id: 'st-1', org_id: 'org-a', client_profile_id: 'cp-2', special_rate: 9000 }],
  });
  assert.deepEqual(upgraded.Services.map((row) => Object.hasOwn(row, 'default_customer_charge_amount')), [false, false]);
  assert.deepEqual(upgraded.service_price_history.map(({ service_id, effective_date, amount }) => ({ service_id, effective_date, amount })),
    [{ service_id: 'svc-1', effective_date: '2000-01-01', amount: 12000 }]);
  assert.equal(Object.hasOwn(upgraded.client_profiles[0], 'is_active'), false);
  assert.equal(Object.hasOwn(upgraded.students[0], 'special_rate'), false);
  assert.deepEqual(
    upgraded.client_settings_history.map(({ client_profile_id, setting_key, settings_value }) => ({ client_profile_id, setting_key, settings_value })),
    [
      { client_profile_id: 'cp-1', setting_key: 'status', settings_value: 'inactive' },
      { client_profile_id: 'cp-2', setting_key: 'price', settings_value: { amount: 9000 } },
    ],
  );
});

test('a current backup is restored as it is', () => {
  const tables = { Services: [{ id: 'svc-1' }], service_price_history: [{ id: 'p1' }] };
  assert.deepEqual(upgradeLegacyBackupTables(tables), tables);
});

test('an old backup gets the track amounts as a first version, and an authorization equal to its track follows it', () => {
  const upgraded = upgradeLegacyBackupTables({
    hmo_provider_tracks: [{ id: 'tr-1', org_id: 'org-1', name: 'מסלול', default_customer_charge_amount: 4500, default_insurer_claim_amount: 5000, default_post_coverage_customer_charge_amount: null }],
    hmo_authorizations: [
      { id: 'a-follows', provider_track_id: 'tr-1', covered_customer_charge_amount: 4500, covered_insurer_claim_amount: 5000, post_coverage_customer_charge_amount: null },
      { id: 'a-own', provider_track_id: 'tr-1', covered_customer_charge_amount: 2000, covered_insurer_claim_amount: 5000, post_coverage_customer_charge_amount: 7000 },
    ],
  });
  assert.deepEqual(upgraded.hmo_track_price_history.map(({ track_id, effective_date, customer_charge_amount, insurer_claim_amount, post_coverage_customer_charge_amount }) => (
    { track_id, effective_date, customer_charge_amount, insurer_claim_amount, post_coverage_customer_charge_amount })),
  [{ track_id: 'tr-1', effective_date: '2000-01-01', customer_charge_amount: 4500, insurer_claim_amount: 5000, post_coverage_customer_charge_amount: null }]);
  assert.deepEqual(upgraded.hmo_authorizations.map((row) => [row.id, row.covered_customer_charge_amount, row.covered_insurer_claim_amount, row.post_coverage_customer_charge_amount]), [
    ['a-follows', null, null, null],
    ['a-own', 2000, null, 7000],
  ]);
  assert.equal(Object.hasOwn(upgraded.hmo_provider_tracks[0], 'default_customer_charge_amount'), false);
  assert.ok(EXPORT_TABLES.indexOf('hmo_track_price_history') > EXPORT_TABLES.indexOf('hmo_provider_tracks'));
});
