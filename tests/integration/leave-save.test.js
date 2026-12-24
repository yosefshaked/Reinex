/**
 * Saving a leave entry is one transaction (owner decision 2026-12-22): the entry, its leave days and
 * their balance usage are written together by save_employee_leave_entry, and cancelled together by
 * cancel_employee_leave_entry. Before, an edit updated the entry, deleted the days and usage without
 * checking, then wrote them again: a failure in the middle left an approved leave with no days, and
 * pay was silently wrong. Proves the save and the edit through api/employee-leave, and that a failed
 * edit leaves the entry, its days and its usage as they were.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY. Seeds a new org on
 * each run and refuses any Supabase URL that is not on this machine.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import process from 'node:process';
import { after, before, describe, it } from 'node:test';
import { createClient } from '@supabase/supabase-js';

import leaveHandler from '../../api/employee-leave/index.js';
import { createActorClient } from '../../api/_shared/history-actor.js';
import { cleanupTestOrgs } from './cleanup-test-orgs.js';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY } = process.env;
const RUN_ID = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) {
  console.error('Missing env vars. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.');
  process.exit(1);
}
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(SUPABASE_URL).hostname)) {
  console.error('leave-save seeds data; it runs only against a local Supabase stack.');
  process.exit(1);
}

// Seeding is the system's change: history_log needs an actor (api/_shared/history-actor.js).
const admin = createActorClient({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { system: 'test_seed' });

async function insertRows(table, rows) {
  const { data, error } = await admin.from(table).insert(rows).select('*');
  if (error) throw new Error(`insert into ${table} failed: ${error.message}`);
  return data;
}

async function seedOrg() {
  const email = `leave-save-${RUN_ID}@test.local`;
  const password = crypto.randomBytes(12).toString('hex');
  const { data: created, error: userError } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (userError) throw new Error(`create user failed: ${userError.message}`);
  cleanup.userIds.push(created.user.id);
  const [org] = await insertRows('organizations', [{ name: `leave-save ${RUN_ID}`, slug: `leave-save-${RUN_ID}`, created_by: created.user.id }]);
  cleanup.orgIds.push(org.id);
  await insertRows('org_memberships', [{ org_id: org.id, user_id: created.user.id, role: 'admin' }]);
  const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: session, error: signInError } = await anon.auth.signInWithPassword({ email, password });
  if (signInError) throw new Error(`sign in failed: ${signInError.message}`);
  const [employee] = await insertRows('Employees', [{ org_id: org.id, first_name: 'עובד', last_name: 'חופשה', employee_id: `leave-${RUN_ID}` }]);
  return { orgId: org.id, userId: created.user.id, token: session.session.access_token, employeeId: employee.id };
}

async function callLeave(org, method, body) {
  const context = { env: { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY }, log: Object.assign(() => {}, { error: () => {}, warn: () => {}, info: () => {} }), res: null, bindingData: {} };
  await leaveHandler(context, {
    method,
    headers: { authorization: `Bearer ${org.token}`, 'x-org-id': org.orgId },
    query: { org_id: org.orgId },
    params: {},
    body: { org_id: org.orgId, ...body },
  });
  let responseBody = context.res?.body;
  if (typeof responseBody === 'string') {
    try { responseBody = JSON.parse(responseBody); } catch { /* keep the text */ }
  }
  return { status: context.res?.status ?? 200, body: responseBody };
}

async function artifactsOf(org, entryId) {
  const [{ data: entry }, { data: days }, { data: usage }] = await Promise.all([
    admin.from('employee_leave_entries').select('status, start_date, end_date').eq('org_id', org.orgId).eq('id', entryId).single(),
    admin.from('employee_leave_days').select('leave_date').eq('org_id', org.orgId).eq('leave_entry_id', entryId).order('leave_date'),
    admin.from('employee_leave_balance_events').select('effective_date, quantity_days, event_type').eq('org_id', org.orgId).eq('leave_entry_id', entryId).order('effective_date'),
  ]);
  return { entry, days: (days || []).map((row) => row.leave_date), usage: (usage || []).map((row) => [row.effective_date, Number(row.quantity_days), row.event_type]) };
}

// What this file created; the after hook removes it (cleanup-test-orgs.js).
const cleanup = { orgIds: [], userIds: [] };
after(() => cleanupTestOrgs(cleanup));

describe('saving a leave entry is one transaction (local stack)', () => {
  const seed = {};

  before(async () => {
    seed.org = await seedOrg();
  });

  it('an approved paid leave writes its days and one usage event per day', async () => {
    const saved = await callLeave(seed.org, 'POST', {
      employee_id: seed.org.employeeId, leave_type: 'employee_paid', status: 'approved',
      start_date: '2027-03-01', end_date: '2027-03-03',
    });
    assert.equal(saved.status, 201, JSON.stringify(saved.body));
    seed.entryId = saved.body.id;
    const { days, usage } = await artifactsOf(seed.org, seed.entryId);
    assert.deepEqual(days, ['2027-03-01', '2027-03-02', '2027-03-03']);
    assert.deepEqual(usage, [['2027-03-01', -1, 'usage'], ['2027-03-02', -1, 'usage'], ['2027-03-03', -1, 'usage']]);
  });

  it('an edit rebuilds the days and the usage', async () => {
    const saved = await callLeave(seed.org, 'PUT', {
      id: seed.entryId, employee_id: seed.org.employeeId, leave_type: 'employee_paid', status: 'approved',
      start_date: '2027-03-02', end_date: '2027-03-03',
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const { days, usage } = await artifactsOf(seed.org, seed.entryId);
    assert.deepEqual(days, ['2027-03-02', '2027-03-03']);
    assert.equal(usage.length, 2);
  });

  it('an edit that fails in the middle leaves the entry, its days and its usage as they were', async () => {
    // The second day breaks a check after the entry was updated and the old days deleted.
    const { error } = await admin.rpc('save_employee_leave_entry', {
      p_org_id: seed.org.orgId,
      p_entry_id: seed.entryId,
      p_entry: { employee_id: seed.org.employeeId, leave_type: 'employee_paid', status: 'approved', duration_mode: 'full_day', start_date: '2027-03-05', end_date: '2027-03-06', source_type: 'admin_manual' },
      p_days: [
        { leave_date: '2027-03-05', day_portion: 'full_day', leave_type: 'employee_paid', balance_days_delta: -1, pay_fraction: 1, metadata: {} },
        { leave_date: '2027-03-06', day_portion: 'not_a_portion', leave_type: 'employee_paid', balance_days_delta: -1, pay_fraction: 1, metadata: {} },
      ],
      p_actor_user_id: seed.org.userId,
    });
    assert.ok(error, 'the save fails');
    const { entry, days, usage } = await artifactsOf(seed.org, seed.entryId);
    assert.deepEqual([entry.start_date, entry.end_date], ['2027-03-02', '2027-03-03']);
    assert.deepEqual(days, ['2027-03-02', '2027-03-03']);
    assert.equal(usage.length, 2);
  });

  it('cancelling removes the days and the usage with the status change', async () => {
    const cancelled = await callLeave(seed.org, 'DELETE', { id: seed.entryId });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.equal(cancelled.body.status, 'cancelled');
    const { days, usage } = await artifactsOf(seed.org, seed.entryId);
    assert.deepEqual([days.length, usage.length], [0, 0]);
  });
});
