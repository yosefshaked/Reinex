/**
 * Student billing at real sizes, against a local Supabase stack with Kong's regular URL limit.
 * Stage 7 (docs/plans/finance/student-billing-live.md), S0.2: the old pages failed both (every
 * participant id in the request URL; only the 200 most recent students). Since S6 the wallet and
 * the "חיובי לקוחות" overview read their facts through one RPC, with no id list.
 *
 * The billing handler runs in this process; no Functions host is needed. The test seeds a new org
 * on each run and refuses any Supabase URL that is not on this machine.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.
 * Run: node --test tests/integration/billing-scale.test.js
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import process from 'node:process';
import { after, before, describe, it } from 'node:test';
import { createClient } from '@supabase/supabase-js';

import billingHandler from '../../api/billing/index.js';
import { addDays } from '../../api/_shared/local-time.js';
import { createActorClient } from '../../api/_shared/history-actor.js';
import { cleanupTestOrgs } from './cleanup-test-orgs.js';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY } = process.env;
const RUN_ID = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
const LESSONS_FOR_ONE_STUDENT = 300;
const STUDENTS_IN_OVERVIEW = 250;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) {
  console.error('Missing env vars. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.');
  process.exit(1);
}
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(SUPABASE_URL).hostname)) {
  console.error('billing-scale seeds data; it runs only against a local Supabase stack.');
  process.exit(1);
}

// Seeding is the system's change: history_log needs an actor (api/_shared/history-actor.js).
const admin = createActorClient({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { system: 'test_seed' });

async function insertRows(table, rows) {
  const inserted = [];
  for (let from = 0; from < rows.length; from += 500) {
    const { data, error } = await admin.from(table).insert(rows.slice(from, from + 500)).select('id');
    if (error) throw new Error(`insert into ${table} failed: ${error.message}`);
    inserted.push(...data);
  }
  return inserted;
}

/** A new org with an admin user, a service and an instructor. */
async function seedOrg(label) {
  const email = `billing-scale-${label}-${RUN_ID}@test.local`;
  const password = crypto.randomBytes(12).toString('hex');
  const { data: created, error: userError } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (userError) throw new Error(`create user failed: ${userError.message}`);
  cleanup.userIds.push(created.user.id);
  const [org] = await insertRows('organizations', [{
    name: `billing-scale ${label} ${RUN_ID}`,
    slug: `billing-scale-${label}-${RUN_ID}`,
    created_by: created.user.id,
  }]);
  cleanup.orgIds.push(org.id);
  await insertRows('org_memberships', [{ org_id: org.id, user_id: created.user.id, role: 'admin' }]);
  const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: session, error: signInError } = await anon.auth.signInWithPassword({ email, password });
  if (signInError) throw new Error(`sign in failed: ${signInError.message}`);
  const [service] = await insertRows('Services', [{ org_id: org.id, name: `רכיבה ${RUN_ID}`, duration_minutes: 45 }]);
  // A price is a version from a date (service_price_history, migrations/0010).
  await insertRows('service_price_history', [{ org_id: org.id, service_id: service.id, effective_date: '2000-01-01', amount: 15000 }]);
  const [employee] = await insertRows('Employees', [{
    org_id: org.id, first_name: 'מדריך', last_name: 'בדיקה', employee_id: `scale-${label}-${RUN_ID}`,
  }]);
  return { orgId: org.id, token: session.session.access_token, serviceId: service.id, employeeId: employee.id };
}

async function seedStudents(org, count) {
  const profiles = await insertRows('client_profiles', Array.from({ length: count }, (_, index) => ({
    org_id: org.orgId, first_name: 'תלמיד', last_name: `${index + 1}`,
  })));
  const students = await insertRows('students', profiles.map((profile) => ({
    org_id: org.orgId, client_profile_id: profile.id,
  })));
  return students.map((student, index) => ({ studentId: student.id, clientProfileId: profiles[index].id }));
}

/** One attended lesson per start time for each student given, at 10:00 Israel time. */
async function seedAttendedLessons(org, pairs) {
  const lessons = await insertRows('lesson_instances', pairs.map(({ dateKey }) => ({
    org_id: org.orgId,
    datetime_start: `${dateKey}T10:00:00+02:00`,
    duration_minutes: 45,
    instructor_employee_id: org.employeeId,
    service_id: org.serviceId,
    status: 'completed',
    created_source: 'one_time',
  })));
  await insertRows('lesson_participants', pairs.map(({ student }, index) => ({
    org_id: org.orgId,
    lesson_instance_id: lessons[index].id,
    client_profile_id: student.clientProfileId,
    student_id: student.studentId,
    participant_status: 'attended',
  })));
}

async function getBilling(org, query = {}) {
  const errors = [];
  const log = Object.assign(() => {}, {
    error: (message, details) => errors.push(`${message} ${JSON.stringify(details || {})}`),
    warn: () => {},
    info: () => {},
  });
  const context = { env: { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY }, log, res: null, bindingData: {} };
  await billingHandler(context, {
    method: 'GET',
    headers: { authorization: `Bearer ${org.token}`, 'x-org-id': org.orgId },
    query: { org_id: org.orgId, ...query },
    params: {},
  });
  let body = context.res?.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { /* keep the text */ }
  }
  return { status: context.res?.status ?? 200, body, errors };
}

function weeklyDateKeys(count, firstDateKey) {
  return Array.from({ length: count }, (_, index) => addDays(firstDateKey, index * 7));
}

// What this file created; the after hook removes it (cleanup-test-orgs.js).
const cleanup = { orgIds: [], userIds: [] };
after(() => cleanupTestOrgs(cleanup));

describe('student billing at real sizes', () => {
  let oneStudentOrg;
  let oneStudent;
  let overviewOrg;

  before(async () => {
    oneStudentOrg = await seedOrg('student');
    [oneStudent] = await seedStudents(oneStudentOrg, 1);
    await seedAttendedLessons(oneStudentOrg, weeklyDateKeys(LESSONS_FOR_ONE_STUDENT, '2021-01-04')
      .map((dateKey) => ({ dateKey, student: oneStudent })));

    overviewOrg = await seedOrg('overview');
    const students = await seedStudents(overviewOrg, STUDENTS_IN_OVERVIEW);
    await seedAttendedLessons(overviewOrg, students.map((student) => ({ dateKey: '2026-11-10', student })));
  });

  it(`opens the billing page of a student with ${LESSONS_FOR_ONE_STUDENT} lessons`, async () => {
    const result = await getBilling(oneStudentOrg, { view: 'wallet', student_id: oneStudent.studentId });
    assert.equal(result.status, 200, `status ${result.status}: ${JSON.stringify(result.body)} ${result.errors.join(' | ')}`);
    assert.equal(result.body?.lines?.filter((line) => line.kind === 'lesson').length, LESSONS_FOR_ONE_STUDENT);
    assert.equal(result.body?.wallet?.balance, -LESSONS_FOR_ONE_STUDENT * 15000);
  });

  it(`lists all ${STUDENTS_IN_OVERVIEW} clients in the Financials overview`, async () => {
    const result = await getBilling(overviewOrg, { view: 'clients', month: '2026-11' });
    assert.equal(result.status, 200, `status ${result.status}: ${result.errors.join(' | ')}`);
    assert.equal(result.body?.clients?.length, STUDENTS_IN_OVERVIEW);
    assert.equal(result.body?.totals?.charged_in_month, STUDENTS_IN_OVERVIEW * 15000);
  });
});
