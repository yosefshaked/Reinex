/**
 * Dated billing policies and prices against a local Supabase stack (stage 7, S3,
 * docs/plans/finance/student-billing-live.md):
 *   - the billing policies are saved through api/settings as versions from a date, and the SQL
 *     function that completes a lesson uses the version in force on the lesson's Israel date;
 *   - the service price and the customer's own price are versions from a date as well.
 *
 * The handlers run in this process; no Functions host is needed. The test seeds a new org on each
 * run and refuses any Supabase URL that is not on this machine.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.
 * Run: npm run test:dated-billing-integration
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import process from 'node:process';
import { after, before, describe, it } from 'node:test';
import { createClient } from '@supabase/supabase-js';

import settingsHandler from '../../api/settings/index.js';
import servicesHandler from '../../api/services/index.js';
import studentsHandler from '../../api/students-list/index.js';
import { todayKey } from '../../api/_shared/local-time.js';
import { createActorClient } from '../../api/_shared/history-actor.js';
import { cleanupTestOrgs } from './cleanup-test-orgs.js';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY } = process.env;
const RUN_ID = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) {
  console.error('Missing env vars. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.');
  process.exit(1);
}
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(SUPABASE_URL).hostname)) {
  console.error('dated-billing seeds data; it runs only against a local Supabase stack.');
  process.exit(1);
}

// Seeding is the system's change: history_log needs an actor (api/_shared/history-actor.js).
const admin = createActorClient({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { system: 'test_seed' });

const ATTENDED_ONLY = { attended: true, no_show: false, cancelled_student: false, cancelled_clinic: false };
const CHARGE_NO_SHOW = { attended: true, no_show: true, cancelled_student: false, cancelled_clinic: false };

async function insertRows(table, rows) {
  const { data, error } = await admin.from(table).insert(rows).select('*');
  if (error) throw new Error(`insert into ${table} failed: ${error.message}`);
  return data;
}

let seededOrgs = 0;

async function seedOrg() {
  seededOrgs += 1;
  const email = `dated-billing-${RUN_ID}-${seededOrgs}@test.local`;
  const password = crypto.randomBytes(12).toString('hex');
  const { data: created, error: userError } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (userError) throw new Error(`create user failed: ${userError.message}`);
  cleanup.userIds.push(created.user.id);
  const [org] = await insertRows('organizations', [{
    name: `dated-billing ${RUN_ID}-${seededOrgs}`, slug: `dated-billing-${RUN_ID}-${seededOrgs}`, created_by: created.user.id,
  }]);
  cleanup.orgIds.push(org.id);
  await insertRows('org_memberships', [{ org_id: org.id, user_id: created.user.id, role: 'admin' }]);
  const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: session, error: signInError } = await anon.auth.signInWithPassword({ email, password });
  if (signInError) throw new Error(`sign in failed: ${signInError.message}`);
  const [service] = await insertRows('Services', [{ org_id: org.id, name: `רכיבה ${RUN_ID}`, duration_minutes: 45 }]);
  const [employee] = await insertRows('Employees', [{
    org_id: org.id, first_name: 'מדריך', last_name: 'בדיקה', employee_id: `dated-${RUN_ID}`,
  }]);
  return { orgId: org.id, userId: created.user.id, token: session.session.access_token, serviceId: service.id, employeeId: employee.id };
}

function contextFor(bindingData = {}) {
  const errors = [];
  const log = Object.assign(() => {}, {
    error: (message, details) => errors.push(`${message} ${JSON.stringify(details || {})}`),
    warn: () => {},
    info: () => {},
  });
  return { env: { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY }, log, res: null, bindingData, errors };
}

function readBody(context) {
  let body = context.res?.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { /* keep the text */ }
  }
  return { status: context.res?.status ?? 200, body, errors: context.errors };
}

async function callSettings(org, method, { body, query } = {}) {
  const context = contextFor();
  await settingsHandler(context, {
    method,
    headers: { authorization: `Bearer ${org.token}`, 'x-org-id': org.orgId },
    query: { org_id: org.orgId, ...(query || {}) },
    params: {},
    body: body ? { org_id: org.orgId, ...body } : undefined,
  });
  return readBody(context);
}

async function callHandler(handler, org, method, { body, query, bindingData } = {}) {
  const context = contextFor(bindingData);
  await handler(context, {
    method,
    headers: { authorization: `Bearer ${org.token}`, 'x-org-id': org.orgId },
    query: { org_id: org.orgId, ...(query || {}) },
    params: bindingData || {},
    body: body ? { org_id: org.orgId, ...body } : undefined,
  });
  return readBody(context);
}

async function savePolicies(org, settings, effectiveDate) {
  const result = await callSettings(org, 'POST', {
    body: {
      settings: Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, { value, effective_date: effectiveDate }])),
    },
  });
  assert.ok(result.status < 300, `save ${effectiveDate}: ${result.status} ${JSON.stringify(result.body)} ${result.errors.join(' | ')}`);
}

async function seedScheduledLesson(org, datetimeStart) {
  const [profile] = await insertRows('client_profiles', [{ org_id: org.orgId, first_name: 'תלמיד', last_name: datetimeStart }]);
  const [student] = await insertRows('students', [{ org_id: org.orgId, client_profile_id: profile.id }]);
  const [lesson] = await insertRows('lesson_instances', [{
    org_id: org.orgId,
    datetime_start: datetimeStart,
    duration_minutes: 45,
    instructor_employee_id: org.employeeId,
    service_id: org.serviceId,
    status: 'scheduled',
    created_source: 'one_time',
  }]);
  await insertRows('lesson_participants', [{
    org_id: org.orgId,
    lesson_instance_id: lesson.id,
    client_profile_id: profile.id,
    student_id: student.id,
    participant_status: 'scheduled',
  }]);
  return lesson;
}

/** Completes the lesson through the SQL function and returns the billing policy it recorded. */
async function completeAndReadPolicy(org, lesson) {
  const { data, error } = await admin.rpc('complete_lesson_instance_with_participants', {
    p_org_id: org.orgId,
    p_instance_id: lesson.id,
    p_actor_user_id: org.userId,
  });
  if (error) throw new Error(`complete failed: ${error.message}`);
  const row = Array.isArray(data) ? data[0] : data;
  const snapshots = Object.values(row?.instance_metadata?.attendance_resolution_snapshots || {});
  assert.equal(snapshots.length, 1, `one participant snapshot: ${JSON.stringify(row?.instance_metadata)}`);
  return snapshots[0].billing_consumption_policy;
}

// What this file created; the after hook removes it (cleanup-test-orgs.js).
const cleanup = { orgIds: [], userIds: [] };
after(() => cleanupTestOrgs(cleanup));

describe('dated billing policies (local stack)', () => {
  let org;

  before(async () => {
    org = await seedOrg();
    await savePolicies(org, {
      billing_consumption_policy: ATTENDED_ONLY,
      hmo_non_attendance_billing_policy: 'student_private_rate',
    }, '2027-01-01');
    await savePolicies(org, {
      billing_consumption_policy: CHARGE_NO_SHOW,
      hmo_non_attendance_billing_policy: 'copay_only',
    }, '2027-02-01');
  });

  it('keeps every saved version and returns the one in force on the asked date', async () => {
    const before = await callSettings(org, 'GET', {
      query: { keys: 'billing_consumption_policy,hmo_non_attendance_billing_policy', as_of: '2027-01-31', include_versions: '1' },
    });
    assert.equal(before.status, 200, JSON.stringify(before.body));
    assert.deepEqual(before.body.settings.billing_consumption_policy, ATTENDED_ONLY);
    assert.equal(before.body.settings.hmo_non_attendance_billing_policy, 'student_private_rate');
    assert.deepEqual(before.body.versions.billing_consumption_policy.map((row) => row.effective_date), ['2027-02-01', '2027-01-01']);

    const after = await callSettings(org, 'GET', {
      query: { keys: 'billing_consumption_policy,hmo_non_attendance_billing_policy', as_of: '2027-02-01' },
    });
    assert.deepEqual(after.body.settings.billing_consumption_policy, CHARGE_NO_SHOW);
    assert.equal(after.body.settings.hmo_non_attendance_billing_policy, 'copay_only');

    const { data: plainRows } = await admin.from('Settings').select('key')
      .eq('org_id', org.orgId).in('key', ['billing_consumption_policy', 'hmo_non_attendance_billing_policy']);
    assert.deepEqual(plainRows, [], 'a dated key is never stored in "Settings"');
  });

  it('refuses an invalid policy value', async () => {
    const result = await callSettings(org, 'POST', {
      body: { settings: { hmo_non_attendance_billing_policy: { value: 'free', effective_date: '2027-03-01' } } },
    });
    assert.equal(result.status, 400, JSON.stringify(result.body));
  });

  it('a completed lesson records the policy of its own Israel date', async () => {
    const january = await seedScheduledLesson(org, '2027-01-25T10:00:00+02:00');
    // 00:30 on 1.2 in Israel is still 31.1 in UTC: the February version applies.
    const firstOfFebruary = await seedScheduledLesson(org, '2027-01-31T22:30:00Z');
    assert.deepEqual(await completeAndReadPolicy(org, january), ATTENDED_ONLY);
    assert.deepEqual(await completeAndReadPolicy(org, firstOfFebruary), CHARGE_NO_SHOW);
  });
});

describe('dated prices (local stack)', () => {
  let org;

  before(async () => {
    org = await seedOrg();
  });

  it('a service price change is a new version from its date; the same price is no change; removal is refused', async () => {
    const service = { serviceId: org.serviceId };
    const first = await callHandler(servicesHandler, org, 'PUT', {
      bindingData: service,
      body: { name: `רכיבה ${RUN_ID}`, default_customer_charge_amount: 12000, price_effective_date: '2000-01-01' },
    });
    assert.ok(first.status < 300, `${first.status} ${JSON.stringify(first.body)} ${first.errors.join(' | ')}`);
    const later = await callHandler(servicesHandler, org, 'PUT', {
      bindingData: service,
      body: { default_customer_charge_amount: 15000, price_effective_date: '2099-01-01' },
    });
    assert.ok(later.status < 300, `${later.status} ${JSON.stringify(later.body)} ${later.errors.join(' | ')}`);
    const same = await callHandler(servicesHandler, org, 'PUT', {
      bindingData: service,
      body: { default_customer_charge_amount: 12000, price_effective_date: '2050-01-01' },
    });
    assert.ok(same.status < 300, 'the same price on a date is no change');

    const { data: versions } = await admin.from('service_price_history').select('effective_date, amount')
      .eq('org_id', org.orgId).eq('service_id', org.serviceId).order('effective_date');
    assert.deepEqual(versions, [{ effective_date: '2000-01-01', amount: 12000 }, { effective_date: '2099-01-01', amount: 15000 }]);

    const listed = await callHandler(servicesHandler, org, 'GET', {});
    const row = (Array.isArray(listed.body) ? listed.body : listed.body?.services || []).find((item) => item.id === org.serviceId);
    assert.equal(row?.default_customer_charge_amount, 12000, JSON.stringify(listed.body));
    assert.equal(row?.price_next, 15000);
    assert.equal(row?.price_next_on, '2099-01-01');

    const removed = await callHandler(servicesHandler, org, 'PUT', {
      bindingData: service,
      body: { default_customer_charge_amount: null },
    });
    assert.equal(removed.status, 400);
    assert.equal(removed.body?.message, 'service_price_cannot_be_removed');
  });

  it('a personal price is saved as a version and returned on the student', async () => {
    const created = await callHandler(studentsHandler, org, 'POST', {
      body: {
        first_name: 'מחיר', last_name: RUN_ID, identity_number: `9${String(Date.now()).slice(-8)}`,
        phone: '0501234567', special_rate: 9000,
      },
    });
    assert.equal(created.status, 201, `${JSON.stringify(created.body)} ${created.errors.join(' | ')}`);
    assert.equal(created.body.special_rate, 9000);

    const changed = await callHandler(studentsHandler, org, 'PUT', {
      bindingData: { studentId: created.body.id },
      body: { special_rate: 9500, special_rate_effective_date: '2099-01-01' },
    });
    assert.ok(changed.status < 300, `${changed.status} ${JSON.stringify(changed.body)} ${changed.errors.join(' | ')}`);
    assert.equal(changed.body.special_rate, 9000, 'today the first price is still in force');
    assert.equal(changed.body.special_rate_next, 9500);
    assert.equal(changed.body.special_rate_next_on, '2099-01-01');

    const { data: rows } = await admin.from('client_settings_history').select('effective_date, settings_value')
      .eq('org_id', org.orgId).eq('client_profile_id', created.body.client_profile_id).eq('setting_key', 'price')
      .order('effective_date');
    assert.deepEqual(rows, [
      { effective_date: '2000-01-01', settings_value: { amount: 9000 } },
      { effective_date: '2099-01-01', settings_value: { amount: 9500 } },
    ]);

    const cleared = await callHandler(studentsHandler, org, 'PUT', {
      bindingData: { studentId: created.body.id },
      body: { special_rate: null },
    });
    assert.ok(cleared.status < 300, JSON.stringify(cleared.body));
    assert.equal(cleared.body.special_rate, null, `cleared from ${todayKey()}`);
  });
});
