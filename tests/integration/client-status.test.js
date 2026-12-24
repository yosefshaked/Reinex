/**
 * The dated client status against a local Supabase stack: the suspension RPC
 * (set_client_profile_status) through the students-list PATCH, and lesson generation that skips a
 * student on the dates their client is inactive. Stage 7, S2
 * (docs/plans/finance/student-billing-live.md).
 *
 * The owner's Monday example, moved into the future so generation may create the lessons:
 * suspended from Sunday 2027-01-31 with a return on Tuesday 2027-03-02, the last lesson is Monday
 * 2027-01-25 and the first lesson back is Monday 2027-03-08.
 *
 * The handlers run in this process; no Functions host is needed. The test seeds a new org on each
 * run and refuses any Supabase URL that is not on this machine.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.
 * Run: node --test tests/integration/client-status.test.js
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import process from 'node:process';
import { after, before, describe, it } from 'node:test';
import { createClient } from '@supabase/supabase-js';

import studentsListHandler from '../../api/students-list/index.js';
import calendarGenerateHandler from '../../api/calendar-generate/index.js';
import { addDays, localDateKey } from '../../api/_shared/local-time.js';
import { createActorClient } from '../../api/_shared/history-actor.js';
import { cleanupTestOrgs } from './cleanup-test-orgs.js';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY } = process.env;
const RUN_ID = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) {
  console.error('Missing env vars. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.');
  process.exit(1);
}
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(SUPABASE_URL).hostname)) {
  console.error('client-status seeds data; it runs only against a local Supabase stack.');
  process.exit(1);
}

// Seeding is the system's change: history_log needs an actor (api/_shared/history-actor.js).
const admin = createActorClient({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { system: 'test_seed' });

const SUSPEND_FROM = '2027-01-31';
const RETURN_ON = '2027-03-02';
const GENERATE_FROM = '2027-01-04';
const GENERATE_TO = '2027-03-29';
const SUSPENDED_MONDAYS = ['2027-02-01', '2027-02-08', '2027-02-15', '2027-02-22', '2027-03-01'];

async function insertRows(table, rows) {
  const { data, error } = await admin.from(table).insert(rows).select('*');
  if (error) throw new Error(`insert into ${table} failed: ${error.message}`);
  return data;
}

async function seedOrg() {
  const email = `client-status-${RUN_ID}@test.local`;
  const password = crypto.randomBytes(12).toString('hex');
  const { data: created, error: userError } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (userError) throw new Error(`create user failed: ${userError.message}`);
  cleanup.userIds.push(created.user.id);
  const [org] = await insertRows('organizations', [{
    name: `client-status ${RUN_ID}`, slug: `client-status-${RUN_ID}`, created_by: created.user.id,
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
    org_id: org.id, first_name: 'מדריך', last_name: 'בדיקה', employee_id: `status-${RUN_ID}`,
  }]);
  return { orgId: org.id, userId: created.user.id, token: session.session.access_token, serviceId: service.id, employeeId: employee.id };
}

async function seedStudent(org, label) {
  const [profile] = await insertRows('client_profiles', [{ org_id: org.orgId, first_name: 'תלמיד', last_name: label }]);
  const [student] = await insertRows('students', [{ org_id: org.orgId, client_profile_id: profile.id }]);
  return { studentId: student.id, clientProfileId: profile.id };
}

/** A Monday template. `legacy` keeps the student on lesson_templates.student_id with no participant rows. */
async function seedTemplate(org, timeOfDay, students, { legacy = false } = {}) {
  const [template] = await insertRows('lesson_templates', [{
    org_id: org.orgId,
    student_id: legacy ? students[0].studentId : null,
    instructor_employee_id: org.employeeId,
    service_id: org.serviceId,
    day_of_week: 'monday',
    time_of_day: timeOfDay,
    duration_minutes: 45,
    valid_from: '2027-01-01',
    is_active: true,
  }]);
  if (!legacy) {
    await insertRows('lesson_template_participants', students.map((student) => ({
      org_id: org.orgId, template_id: template.id, student_id: student.studentId,
    })));
  }
  return template;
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

async function patchStatus(org, student, body) {
  const context = contextFor({ studentId: student.studentId });
  await studentsListHandler(context, {
    method: 'PATCH',
    headers: { authorization: `Bearer ${org.token}`, 'x-org-id': org.orgId },
    query: {},
    params: { studentId: student.studentId },
    body: { org_id: org.orgId, ...body },
  });
  return readBody(context);
}

async function generateWindow(org, startDate, endDate) {
  const context = contextFor();
  await calendarGenerateHandler(context, {
    method: 'POST',
    headers: { authorization: `Bearer ${org.token}`, 'x-org-id': org.orgId },
    query: {},
    params: {},
    body: { org_id: org.orgId, start_date: startDate, end_date: endDate, dry_run: false },
  });
  return readBody(context);
}

/** Generation takes at most 31 days per call: the range in windows, the skipped lists merged. */
async function generate(org, startDate, endDate) {
  const merged = { status: 200, body: { skipped_inactive_students: [] }, errors: [] };
  for (let from = startDate; from <= endDate; from = addDays(from, 28)) {
    const to = addDays(from, 27) < endDate ? addDays(from, 27) : endDate;
    const result = await generateWindow(org, from, to);
    if (result.status !== 200) return result;
    merged.body.skipped_inactive_students.push(...(result.body.skipped_inactive_students || []));
  }
  return merged;
}

async function rosterIds(org, status) {
  const context = contextFor();
  await studentsListHandler(context, {
    method: 'GET',
    headers: { authorization: `Bearer ${org.token}`, 'x-org-id': org.orgId },
    query: { org_id: org.orgId, status },
    params: {},
  });
  const result = readBody(context);
  assert.equal(result.status, 200, `${JSON.stringify(result.body)} ${result.errors.join(' | ')}`);
  const rows = Array.isArray(result.body) ? result.body : result.body?.data || result.body?.students || [];
  return new Set(rows.map((row) => row.id));
}

/** The local dates of a student's lessons, sorted. */
async function lessonDatesOf(org, student) {
  const { data, error } = await admin
    .from('lesson_participants')
    .select('id, participant_status, instance:lesson_instances(datetime_start)')
    .eq('org_id', org.orgId)
    .eq('student_id', student.studentId);
  if (error) throw new Error(`load lessons failed: ${error.message}`);
  return data.map((row) => localDateKey(row.instance.datetime_start)).sort();
}

async function participantOn(org, student, dateKey) {
  const { data, error } = await admin
    .from('lesson_participants')
    .select('id, instance:lesson_instances(datetime_start)')
    .eq('org_id', org.orgId)
    .eq('student_id', student.studentId);
  if (error) throw new Error(`load participant failed: ${error.message}`);
  return data.find((row) => localDateKey(row.instance.datetime_start) === dateKey) || null;
}

async function instanceCountOn(org, templateId, dateKey) {
  const { data, error } = await admin
    .from('lesson_instances')
    .select('id, datetime_start')
    .eq('org_id', org.orgId)
    .eq('template_id', templateId);
  if (error) throw new Error(`load instances failed: ${error.message}`);
  return data.filter((row) => localDateKey(row.datetime_start) === dateKey).length;
}

// What this file created; the after hook removes it (cleanup-test-orgs.js).
const cleanup = { orgIds: [], userIds: [] };
after(() => cleanupTestOrgs(cleanup));

describe('dated client status', () => {
  let org;
  let solo;
  let documented;
  let groupLeaving;
  let groupStaying;
  let legacy;
  let suspendedBeforeGeneration;
  let soloTemplate;
  let groupTemplate;
  let generation;

  before(async () => {
    org = await seedOrg();
    solo = await seedStudent(org, 'יחיד');
    documented = await seedStudent(org, 'מתועד');
    groupLeaving = await seedStudent(org, 'קבוצה-עוזב');
    groupStaying = await seedStudent(org, 'קבוצה-נשאר');
    legacy = await seedStudent(org, 'ישן');
    suspendedBeforeGeneration = await seedStudent(org, 'מושהה-מראש');

    soloTemplate = await seedTemplate(org, '09:00:00', [solo]);
    await seedTemplate(org, '10:00:00', [documented]);
    groupTemplate = await seedTemplate(org, '11:00:00', [groupLeaving, groupStaying]);
    await seedTemplate(org, '12:00:00', [legacy], { legacy: true });
    await seedTemplate(org, '13:00:00', [suspendedBeforeGeneration]);

    const early = await patchStatus(org, suspendedBeforeGeneration, {
      is_active: false, effective_date: SUSPEND_FROM, return_date: RETURN_ON,
    });
    assert.equal(early.status, 200, `${JSON.stringify(early.body)} ${early.errors.join(' | ')}`);

    generation = await generate(org, GENERATE_FROM, GENERATE_TO);
    assert.equal(generation.status, 200, `${JSON.stringify(generation.body)} ${generation.errors.join(' | ')}`);
  });

  it('generation skips a student on the dates their client is inactive, and only then', async () => {
    const dates = await lessonDatesOf(org, suspendedBeforeGeneration);
    for (const monday of SUSPENDED_MONDAYS) assert.ok(!dates.includes(monday), monday);
    assert.ok(dates.includes('2027-01-25'));
    assert.ok(dates.includes('2027-03-08'));
    const skipped = generation.body.skipped_inactive_students
      .filter((entry) => entry.student_id === suspendedBeforeGeneration.studentId)
      .map((entry) => entry.target_date)
      .sort();
    assert.deepEqual(skipped, SUSPENDED_MONDAYS);
  });

  it('a suspension with a return date removes the lessons in between (the owner\'s Monday example)', async () => {
    const result = await patchStatus(org, solo, { is_active: false, effective_date: SUSPEND_FROM, return_date: RETURN_ON });
    assert.equal(result.status, 200, `${JSON.stringify(result.body)} ${result.errors.join(' | ')}`);
    assert.equal(result.body.status_change.removed_participant_count, SUSPENDED_MONDAYS.length);
    assert.equal(result.body.status_change.deleted_lesson_count, SUSPENDED_MONDAYS.length);

    const dates = await lessonDatesOf(org, solo);
    for (const monday of SUSPENDED_MONDAYS) assert.ok(!dates.includes(monday), monday);
    assert.equal(dates.filter((date) => date < SUSPEND_FROM).at(-1), '2027-01-25');
    assert.equal(dates.find((date) => date >= RETURN_ON), '2027-03-08');
    for (const monday of SUSPENDED_MONDAYS) assert.equal(await instanceCountOn(org, soloTemplate.id, monday), 0, monday);
  });

  it('keeps a documented lesson inside the suspension, and a marked (waived) absence is never removed', async () => {
    // A lesson documented by a form submission (a session report) stays.
    const documentedParticipant = await participantOn(org, documented, '2027-02-08');
    const [form] = await insertRows('forms', [{ org_id: org.orgId, name: `סיכום ${RUN_ID}`, form_schema: { fields: [] }, form_usage: 'session_report' }]);
    await insertRows('form_submissions', [{
      org_id: org.orgId, form_id: form.id, client_profile_id: documented.clientProfileId,
      lesson_participant_id: documentedParticipant.id, answers: { mood: 'טוב' }, otp_metadata: {},
    }]);
    // A waiver exists only on a marked absence (calendar-attendance removes it on a move back to
    // scheduled), and a suspension removes only unmarked lessons, so a waived lesson always stays.
    const waivedParticipant = await participantOn(org, documented, '2027-02-15');
    const { error: waiveError } = await admin.from('lesson_participants')
      .update({ participant_status: 'no_show', charge_waived_at: new Date().toISOString(), charge_waiver_reason: 'client-status integration test' })
      .eq('id', waivedParticipant.id);
    if (waiveError) throw new Error(`waive failed: ${waiveError.message}`);

    const result = await patchStatus(org, documented, { is_active: false, effective_date: SUSPEND_FROM, return_date: RETURN_ON });
    assert.equal(result.status, 200, `${JSON.stringify(result.body)} ${result.errors.join(' | ')}`);
    assert.deepEqual(result.body.status_change.kept_documented_participant_ids, [documentedParticipant.id]);
    assert.equal(result.body.status_change.removed_participant_count, SUSPENDED_MONDAYS.length - 2);

    const dates = await lessonDatesOf(org, documented);
    assert.ok(dates.includes('2027-02-08'));
    assert.ok(dates.includes('2027-02-15'));
    for (const monday of SUSPENDED_MONDAYS.filter((date) => date !== '2027-02-08' && date !== '2027-02-15')) assert.ok(!dates.includes(monday), monday);
  });

  it('a group lesson stays for the others; a return later adds the student back', async () => {
    const leave = await patchStatus(org, groupLeaving, { is_active: false, effective_date: SUSPEND_FROM });
    assert.equal(leave.status, 200, `${JSON.stringify(leave.body)} ${leave.errors.join(' | ')}`);
    assert.equal(leave.body.status_change.deleted_lesson_count, 0);
    assert.ok(!(await lessonDatesOf(org, groupLeaving)).some((date) => date >= SUSPEND_FROM));
    for (const monday of SUSPENDED_MONDAYS) assert.equal(await instanceCountOn(org, groupTemplate.id, monday), 1, monday);
    assert.ok((await lessonDatesOf(org, groupStaying)).includes('2027-02-15'));

    const back = await patchStatus(org, groupLeaving, { is_active: true, effective_date: '2027-02-15' });
    assert.equal(back.status, 200, `${JSON.stringify(back.body)} ${back.errors.join(' | ')}`);
    const dates = await lessonDatesOf(org, groupLeaving);
    assert.ok(!dates.includes('2027-02-08'));
    for (const monday of ['2027-02-15', '2027-02-22', '2027-03-01', '2027-03-08']) assert.ok(dates.includes(monday), monday);
  });

  it('a legacy template (student on lesson_templates.student_id) follows the same rule', async () => {
    const result = await patchStatus(org, legacy, { is_active: false, effective_date: SUSPEND_FROM, return_date: RETURN_ON });
    assert.equal(result.status, 200, `${JSON.stringify(result.body)} ${result.errors.join(' | ')}`);
    const dates = await lessonDatesOf(org, legacy);
    for (const monday of SUSPENDED_MONDAYS) assert.ok(!dates.includes(monday), monday);
    assert.ok(dates.includes('2027-01-25'));
    assert.ok(dates.includes('2027-03-08'));
  });

  it('regenerating the range does not bring back lessons of suspended students', async () => {
    const again = await generate(org, GENERATE_FROM, GENERATE_TO);
    assert.equal(again.status, 200, `${JSON.stringify(again.body)} ${again.errors.join(' | ')}`);
    for (const student of [solo, legacy, suspendedBeforeGeneration]) {
      const dates = await lessonDatesOf(org, student);
      for (const monday of SUSPENDED_MONDAYS) assert.ok(!dates.includes(monday), monday);
    }
  });

  it('a return from today cancels a suspension scheduled ahead', async () => {
    const scheduled = await patchStatus(org, groupStaying, { is_active: false, effective_date: '2027-03-15' });
    assert.equal(scheduled.status, 200, `${JSON.stringify(scheduled.body)} ${scheduled.errors.join(' | ')}`);
    assert.equal(scheduled.body.is_active, true);
    assert.equal(scheduled.body.status_next, 'inactive');
    assert.equal(scheduled.body.status_next_on, '2027-03-15');
    assert.ok(!(await lessonDatesOf(org, groupStaying)).includes('2027-03-15'));

    const cancelled = await patchStatus(org, groupStaying, { is_active: true });
    assert.equal(cancelled.status, 200, `${JSON.stringify(cancelled.body)} ${cancelled.errors.join(' | ')}`);
    assert.equal(cancelled.body.status_next, null);
    assert.ok((await lessonDatesOf(org, groupStaying)).includes('2027-03-15'));
  });

  it('the roster list follows the status today: suspended is inactive, a suspension ahead is still active', async () => {
    const ahead = await seedStudent(org, 'השהיה-עתידית');
    const scheduled = await patchStatus(org, ahead, { is_active: false, effective_date: '2027-05-03' });
    assert.equal(scheduled.status, 200, `${JSON.stringify(scheduled.body)} ${scheduled.errors.join(' | ')}`);
    const suspendedNow = await seedStudent(org, 'מושהה-היום');
    const now = await patchStatus(org, suspendedNow, { is_active: false, return_date: '2027-05-03' });
    assert.equal(now.status, 200, `${JSON.stringify(now.body)} ${now.errors.join(' | ')}`);

    const active = await rosterIds(org, 'active');
    const inactive = await rosterIds(org, 'inactive');
    assert.ok(active.has(ahead.studentId) && !inactive.has(ahead.studentId));
    assert.ok(inactive.has(suspendedNow.studentId) && !active.has(suspendedNow.studentId));
    assert.ok(active.has(groupStaying.studentId));
  });

  it('refuses a return date that is not after the suspension date', async () => {
    const result = await patchStatus(org, solo, { is_active: false, effective_date: '2027-04-05', return_date: '2027-04-05' });
    assert.equal(result.status, 400);
  });
});
