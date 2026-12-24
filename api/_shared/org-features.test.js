/* eslint-env node */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  ORG_FEATURES,
  buildOrgFeatureRows,
  setOrgPermission,
  validateOrgFeatureValue,
} from './org-features.js';

const sql = readFileSync(new URL('../../database/setup-sql.js', import.meta.url), 'utf8');

function registrySeedKeys() {
  const start = sql.indexOf('INSERT INTO public.permission_registry (');
  const end = sql.indexOf('ON CONFLICT (permission_key)', start);
  assert.ok(start >= 0 && end > start, 'the registry seed is in the snapshot');
  return [...sql.slice(start, end).matchAll(/\(\s*\n\s*'([a-z0-9_]+)',/g)].map((match) => match[1]);
}

test('every registry key has a catalog entry, and every entry a registry key', () => {
  const seeded = registrySeedKeys();
  const cataloged = ORG_FEATURES.map((feature) => feature.key);
  assert.ok(seeded.length > 5, 'the parser reads the seed');
  assert.deepEqual([...cataloged].sort(), [...seeded].sort());
});

test('a feature marked available is read by code outside the catalog', () => {
  const unread = ORG_FEATURES
    .filter((feature) => feature.status === 'available')
    .filter((feature) => {
      const files = execFileSync('git', ['grep', '-l', feature.key, '--', 'api/**/*.js', 'src/**/*.js', 'src/**/*.jsx'], {
        encoding: 'utf8',
      }).split('\n').filter(Boolean);
      return files.filter((file) => !file.endsWith('.test.js') && !file.endsWith('org-features.js')).length === 0;
    })
    .map((feature) => feature.key);
  assert.deepEqual(unread, []);
});

test('each explanation is one short line and names no old product', () => {
  for (const feature of ORG_FEATURES) {
    assert.ok(feature.description.length <= 120, `${feature.key}: ${feature.description.length} characters`);
    assert.doesNotMatch(feature.description, /\n|tuttiud/i, feature.key);
    assert.ok(['available', 'not_available', 'global'].includes(feature.status), feature.key);
  }
});

test('a value is accepted only in the type of its feature', () => {
  assert.deepEqual(validateOrgFeatureValue('session_reports_enabled', true), { ok: true, value: true });
  assert.equal(validateOrgFeatureValue('session_reports_enabled', 'true').ok, false);
  assert.deepEqual(validateOrgFeatureValue('session_form_preanswers_cap', 20), { ok: true, value: 20 });
  assert.equal(validateOrgFeatureValue('session_form_preanswers_cap', 0).ok, false);
  assert.equal(validateOrgFeatureValue('session_form_preanswers_cap', 2.5).ok, false);
  assert.deepEqual(validateOrgFeatureValue('storage_access_level', 'byos_only'), { ok: true, value: 'byos_only' });
  assert.deepEqual(validateOrgFeatureValue('storage_access_level', false), { ok: true, value: false });
  assert.equal(validateOrgFeatureValue('storage_access_level', 'everything').ok, false);
  assert.deepEqual(validateOrgFeatureValue('storage_grace_period_days', 10), { ok: false, code: 'feature_is_global' });
  assert.deepEqual(validateOrgFeatureValue('is_system_admin', true), { ok: false, code: 'unknown_feature' });
});

test('a key the org has not stored reads as its default; a global key always reads the default', () => {
  const rows = buildOrgFeatureRows(
    { session_reports_enabled: true, storage_grace_period_days: 99 },
    { session_reports_enabled: false, logo_enabled: false, storage_grace_period_days: 30 },
  );
  const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
  assert.equal(byKey.session_reports_enabled.value, true);
  assert.equal(byKey.session_reports_enabled.is_default, false);
  assert.equal(byKey.logo_enabled.value, false);
  assert.equal(byKey.logo_enabled.is_default, true);
  assert.equal(byKey.storage_grace_period_days.value, 30);
});

function fakeSupabase(rows) {
  const state = { org: { ...rows }, audits: [], updates: 0, beforeUpdate: null };
  const client = {
    from(table) {
      const filters = [];
      let pendingUpdate = null;
      const builder = {
        select() { return builder; },
        eq(column, value) { filters.push([column, value]); return builder; },
        is(column, value) { filters.push([column, value]); return builder; },
        update(values) { pendingUpdate = values; return builder; },
        insert(values) { state.audits.push(values); return { select: () => ({ single: async () => ({ data: { id: 'a1' }, error: null }) }) }; },
        async maybeSingle() { return { data: { ...state.org }, error: null }; },
        then(resolve) {
          if (table !== 'organizations' || !pendingUpdate) return resolve({ data: null, error: null });
          state.beforeUpdate?.();
          const matches = filters.every(([column, value]) => state.org[column] === value);
          if (!matches) return resolve({ data: [], error: null });
          state.updates += 1;
          state.org = { ...state.org, ...pendingUpdate };
          return resolve({ data: [{ id: state.org.id }], error: null });
        },
      };
      return builder;
    },
  };
  return { client, state };
}

const admin = { userId: 'u1', email: 'admin@example.test' };

test('setOrgPermission keeps the other keys and writes one audit row with the previous value', async () => {
  const { client, state } = fakeSupabase({ id: 'o1', permissions: { logo_enabled: true }, updated_at: 't0' });
  const result = await setOrgPermission(client, { orgId: 'o1', key: 'session_reports_enabled', value: true, admin, source: 'test' });
  assert.deepEqual(state.org.permissions, { logo_enabled: true, session_reports_enabled: true });
  assert.equal(result.previous, null);
  assert.equal(state.audits.length, 1);
  assert.equal(state.audits[0].event_type, 'permission.enabled');
  assert.equal(state.audits[0].action_category, 'permissions');
  assert.deepEqual(state.audits[0].details, { permission_key: 'session_reports_enabled', previous: null, value: true });
});

test('a change made between the read and the write is kept: the write runs again on the new row', async () => {
  const { client, state } = fakeSupabase({ id: 'o1', permissions: {}, updated_at: 't0' });
  let raced = false;
  state.beforeUpdate = () => {
    if (raced) return;
    raced = true;
    state.org = { ...state.org, permissions: { logo_enabled: true }, updated_at: 't1' };
  };
  await setOrgPermission(client, { orgId: 'o1', key: 'session_form_preanswers_cap', value: 20, admin, source: 'test' });
  assert.deepEqual(state.org.permissions, { logo_enabled: true, session_form_preanswers_cap: 20 });
  assert.equal(state.updates, 1);
  assert.equal(state.audits[0].event_type, 'permission.updated');
});
