/* eslint-env node */
/**
 * Org purge against a real database (local Supabase stack).
 *
 * Seeds two orgs with students, lessons, an HMO authorization and their money history, purges one
 * through executePhases (the code api/org-purge/execute runs), and checks that:
 *   - every table of the purge manifest has no row left for the purged org, and no phase failed
 *     (a wrong table or column name, a foreign key order, a trigger writing rows during the purge);
 *   - the tombstone wiped the organizations row and marked purged_at;
 *   - the other org kept every row.
 * The managed files step is replaced: its R2 behaviour is covered in api/org-purge/execute-phases.test.js.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, it } from 'node:test';

import { executePhases, TOMBSTONE_PRESERVED_COLUMNS } from '../../api/org-purge/execute-phases.js';
import { DELETABLE_ENTRIES } from '../../api/org-purge/purge-manifest.js';
import { createActorClient, historyLogDeleteOptions } from '../../api/_shared/history-actor.js';
import { cleanupTestOrgs } from './cleanup-test-orgs.js';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY } = process.env;
const RUN_ID = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) {
  console.error('Missing env vars. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.');
  process.exit(1);
}
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(SUPABASE_URL).hostname)) {
  console.error('org-purge deletes data; it runs only against a local Supabase stack.');
  process.exit(1);
}

// Seeding is the system's change: history_log needs an actor (api/_shared/history-actor.js).
const admin = createActorClient({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { system: 'test_seed' });
// As api/org-purge/execute: the purge deletes the org's history_log rows, which only this header allows.
const purgeClient = createActorClient(
  { supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { system: 'test_seed' }, historyLogDeleteOptions('org_purge'),
);

async function insertRows(table, rows) {
  const { data, error } = await admin.from(table).insert(rows).select('*');
  if (error) throw new Error(`insert into ${table} failed: ${error.message}`);
  return data;
}

async function seedOrg(label) {
  const { data: created, error: userError } = await admin.auth.admin.createUser({
    email: `purge-${label}-${RUN_ID}@test.local`,
    password: crypto.randomBytes(12).toString('hex'),
    email_confirm: true,
  });
  if (userError) throw new Error(`create user failed: ${userError.message}`);
  const userId = created.user.id;
  cleanup.userIds.push(userId);
  const [org] = await insertRows('organizations', [{
    name: `purge-${label} ${RUN_ID}`, slug: `purge-${label}-${RUN_ID}`, created_by: userId,
  }]);
  const orgId = org.id;
  cleanup.orgIds.push(orgId);
  await insertRows('org_memberships', [{ org_id: orgId, user_id: userId, role: 'owner' }]);
  await insertRows('SettingsHistory', [{
    org_id: orgId, key: 'billing_consumption_policy', effective_date: '2000-01-01',
    settings_value: { attended: true, no_show: true, cancelled_student: false, cancelled_clinic: false },
  }]);
  const [service] = await insertRows('Services', [{ org_id: orgId, name: `רכיבה ${RUN_ID}`, duration_minutes: 45 }]);
  await insertRows('service_price_history', [{ org_id: orgId, service_id: service.id, effective_date: '2000-01-01', amount: 18000 }]);
  const [employee] = await insertRows('Employees', [{
    org_id: orgId, first_name: 'מדריך', last_name: 'בדיקה', employee_id: `purge-${label}-${RUN_ID}`,
  }]);
  const [profile] = await insertRows('client_profiles', [{ org_id: orgId, first_name: 'תלמיד', last_name: RUN_ID }]);
  const [student] = await insertRows('students', [{ org_id: orgId, client_profile_id: profile.id }]);
  await insertRows('client_settings_history', [{
    org_id: orgId, client_profile_id: profile.id, setting_key: 'price', effective_date: '2027-01-01',
    settings_value: { amount: 15000 },
  }]);
  const [provider] = await insertRows('hmo_providers', [{ org_id: orgId, name: `קופה ${RUN_ID}` }]);
  const [track] = await insertRows('hmo_provider_tracks', [{
    org_id: orgId, provider_id: provider.id, service_id: service.id, name: 'מסלול',
    payment_mode: 'partially_paid_by_hmo', default_post_coverage_policy: 'manual_block',
  }]);
  await insertRows('hmo_track_price_history', [{
    org_id: orgId, track_id: track.id, effective_date: '2000-01-01', customer_charge_amount: 4500, insurer_claim_amount: 5000,
  }]);
  await insertRows('hmo_authorizations', [{
    org_id: orgId, student_id: student.id, service_id: service.id, provider_id: provider.id, provider_track_id: track.id,
    authorized_lessons: 5, valid_from: '2027-01-01', expires_at: '2027-12-31', status: 'active',
  }]);
  for (const [day, status] of [['2027-01-05', 'attended'], ['2027-01-12', 'no_show']]) {
    const [lesson] = await insertRows('lesson_instances', [{
      org_id: orgId, datetime_start: `${day}T08:00:00Z`, duration_minutes: 45, instructor_employee_id: employee.id,
      service_id: service.id, status: 'completed', created_source: 'one_time',
    }]);
    await insertRows('lesson_participants', [{
      org_id: orgId, lesson_instance_id: lesson.id, client_profile_id: profile.id, student_id: student.id,
      participant_status: status,
    }]);
  }
  return { orgId, name: org.name };
}

async function countRows(entry, orgId) {
  const { count, error } = await admin
    .from(entry.pgName)
    .select('*', { count: 'exact', head: true })
    .eq(entry.orgIdColumn, orgId);
  if (error) throw new Error(`count ${entry.table} failed: ${error.message}`);
  return count ?? 0;
}

async function countsOf(orgId) {
  const counts = {};
  for (const entry of DELETABLE_ENTRIES) counts[entry.table] = await countRows(entry, orgId);
  return counts;
}

// What this file created; the after hook removes it (cleanup-test-orgs.js), the purged tombstone included.
const cleanup = { orgIds: [], userIds: [] };
after(() => cleanupTestOrgs(cleanup));

describe('org purge on a real database (local stack)', () => {
  const seed = {};

  before(async () => {
    seed.purged = await seedOrg('gone');
    seed.kept = await seedOrg('kept');
    seed.keptBefore = await countsOf(seed.kept.orgId);
    seed.purgedBefore = await countsOf(seed.purged.orgId);
    seed.result = await executePhases(purgeClient, seed.purged.orgId, seed.purged.name, {}, {
      deleteManagedFiles: async () => ({ prefixes: [], deleted: 0, byosFilesKept: 0, skipped: true, error: null }),
    });
  });

  it('the seed reached the tables the purge must clear', () => {
    for (const table of ['students', 'lesson_participants', 'hmo_authorizations', 'history_log', 'org_memberships']) {
      assert.ok(seed.purgedBefore[table] > 0, `the seed wrote no ${table} row`);
    }
  });

  it('every phase ran without an error and no row of the purged org is left', async () => {
    assert.equal(seed.result.aborted, false);
    assert.deepEqual(seed.result.phaseErrors, []);
    const after = await countsOf(seed.purged.orgId);
    const left = Object.entries(after).filter(([, count]) => count > 0);
    assert.deepEqual(left, [], `rows left after the purge: ${JSON.stringify(left)}`);
  });

  it('the tombstone wiped the organizations row and marked purged_at', async () => {
    const { data: org, error } = await admin.from('organizations').select('*').eq('id', seed.purged.orgId).single();
    if (error) throw new Error(error.message);
    assert.equal(org.name, `PURGED: ${seed.purged.name}`);
    assert.equal(org.slug, `purged-${seed.purged.orgId}`);
    assert.ok(org.purged_at, 'purged_at is set');
    assert.deepEqual(org.backup_history, []);
    assert.deepEqual(org.permissions, {});
    for (const column of ['verified_at', 'logo_url', 'policy_links', 'legal_settings', 'metadata', 'storage_grace_ends_at']) {
      assert.equal(org[column], null, `${column} is wiped`);
    }
    for (const column of TOMBSTONE_PRESERVED_COLUMNS) {
      assert.ok(column in org, `the preserved column ${column} exists`);
    }
  });

  it('the other org kept every row', async () => {
    assert.deepEqual(await countsOf(seed.kept.orgId), seed.keptBefore);
  });
});
