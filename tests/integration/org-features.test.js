/* eslint-env node */
/**
 * The Features tab of the system admin console against a real database (local Supabase stack).
 *
 * Calls api/system-admin-org-features as a system admin (MFA is skipped the way the local host
 * skips it) and as an org admin, and checks that:
 *   - GET lists every catalog feature with the org's value;
 *   - POST sets one key, keeps the others, and writes an audit row with the previous value;
 *   - a wrong type, an unknown key and a global key are refused, and so is a user who is not a
 *     system admin.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import process from 'node:process';
import { after, before, describe, it } from 'node:test';
import { createClient } from '@supabase/supabase-js';

import orgFeaturesHandler from '../../api/system-admin-org-features/index.js';
import { ORG_FEATURES } from '../../api/_shared/org-features.js';
import { createActorClient } from '../../api/_shared/history-actor.js';
import { cleanupTestOrgs } from './cleanup-test-orgs.js';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY } = process.env;
const RUN_ID = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) {
  console.error('Missing env vars. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.');
  process.exit(1);
}

const admin = createActorClient({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { system: 'test_seed' });

// What this file created; the after hook removes it (cleanup-test-orgs.js).
const cleanup = { orgIds: [], userIds: [] };
after(() => cleanupTestOrgs(cleanup));

async function createSignedInUser(label) {
  const email = `org-features-${label}-${RUN_ID}@test.local`;
  const password = crypto.randomBytes(12).toString('hex');
  const { data: created, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error(`create user failed: ${error.message}`);
  cleanup.userIds.push(created.user.id);
  const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: session, error: signInError } = await anon.auth.signInWithPassword({ email, password });
  if (signInError) throw new Error(`sign in failed: ${signInError.message}`);
  return { userId: created.user.id, email, token: session.session.access_token };
}

async function call(token, { method = 'GET', query = {}, body = undefined } = {}) {
  const log = Object.assign(() => {}, { error: () => {}, warn: () => {}, info: () => {} });
  const context = {
    env: { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SYSTEM_ADMIN_ALLOW_WITHOUT_MFA: 'true' },
    log,
    res: null,
    bindingData: {},
  };
  await orgFeaturesHandler(context, {
    method,
    headers: { authorization: `Bearer ${token}` },
    query,
    params: {},
    body,
  });
  let payload = context.res?.body;
  if (typeof payload === 'string') {
    try { payload = JSON.parse(payload); } catch { /* keep the text */ }
  }
  return { status: context.res?.status, body: payload };
}

describe('the org Features tab (local stack)', () => {
  const seed = {};

  before(async () => {
    seed.systemAdmin = await createSignedInUser('sysadmin');
    const { error: profileError } = await admin
      .from('profiles')
      .upsert({ id: seed.systemAdmin.userId, is_system_admin: true }, { onConflict: 'id' });
    if (profileError) throw new Error(`profile update failed: ${profileError.message}`);
    seed.orgAdmin = await createSignedInUser('orgadmin');
    const { data: org, error } = await admin
      .from('organizations')
      .insert({ name: `org-features ${RUN_ID}`, slug: `org-features-${RUN_ID}`, created_by: seed.orgAdmin.userId, permissions: { logo_enabled: true } })
      .select('id')
      .single();
    if (error) throw new Error(`insert org failed: ${error.message}`);
    cleanup.orgIds.push(org.id);
    seed.orgId = org.id;
    const { error: memberError } = await admin
      .from('org_memberships')
      .insert({ org_id: org.id, user_id: seed.orgAdmin.userId, role: 'admin' });
    if (memberError) throw new Error(`insert membership failed: ${memberError.message}`);
  });

  it('lists every catalog feature with the org value', async () => {
    const { status, body } = await call(seed.systemAdmin.token, { query: { org_id: seed.orgId } });
    assert.equal(status, 200);
    assert.deepEqual(body.features.map((row) => row.key), ORG_FEATURES.map((feature) => feature.key));
    const logo = body.features.find((row) => row.key === 'logo_enabled');
    assert.equal(logo.value, true);
  });

  it('sets one key, keeps the others and writes the audit row', async () => {
    const { status, body } = await call(seed.systemAdmin.token, {
      method: 'POST',
      body: { org_id: seed.orgId, key: 'session_reports_enabled', value: true },
    });
    assert.equal(status, 200);
    assert.equal(body.features.find((row) => row.key === 'session_reports_enabled').value, true);

    const { data: org } = await admin.from('organizations').select('permissions').eq('id', seed.orgId).single();
    assert.equal(org.permissions.session_reports_enabled, true);
    assert.equal(org.permissions.logo_enabled, true);

    const { data: audits } = await admin
      .from('audit_log')
      .select('event_type, actor_email, details')
      .eq('org_id', seed.orgId)
      .eq('event_type', 'permission.enabled');
    assert.equal(audits.length, 1);
    assert.equal(audits[0].actor_email, seed.systemAdmin.email);
    assert.deepEqual(audits[0].details, { permission_key: 'session_reports_enabled', previous: null, value: true });
  });

  it('refuses a wrong type, an unknown key and a global key', async () => {
    for (const [key, value, code] of [
      ['session_reports_enabled', 'yes', 'invalid_feature_value'],
      ['is_system_admin', true, 'unknown_feature'],
      ['storage_grace_period_days', 5, 'feature_is_global'],
    ]) {
      const { status, body } = await call(seed.systemAdmin.token, { method: 'POST', body: { org_id: seed.orgId, key, value } });
      assert.equal(status, 400, key);
      assert.equal(body.message, code, key);
    }
  });

  it('refuses an org admin who is not a system admin', async () => {
    const { status } = await call(seed.orgAdmin.token, { query: { org_id: seed.orgId } });
    assert.equal(status, 403);
  });
});
