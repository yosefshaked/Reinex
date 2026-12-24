/**
 * Marking attendance moves the lesson's own status, against a local Supabase stack.
 *
 * api/calendar-attendance saves the participant, then the lesson's aggregate status (filtered by the
 * lesson version the dialog sent), then an attendance snapshot in the lesson's metadata. Every
 * update of lesson_instances raises its version (trigger), so the status must be written before the
 * snapshot: written after it, the version check matched no row and the lesson kept its old status.
 *
 * The handler runs in this process; no Functions host is needed. The test seeds a new org on each
 * run and refuses any Supabase URL that is not on this machine.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.
 * Run: node --test tests/integration/attendance-lesson-status.test.js
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import process from 'node:process';
import { after, before, describe, it } from 'node:test';
import { createClient } from '@supabase/supabase-js';

import attendanceHandler from '../../api/calendar-attendance/index.js';
import { createActorClient } from '../../api/_shared/history-actor.js';
import { cleanupTestOrgs } from './cleanup-test-orgs.js';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY } = process.env;
const RUN_ID = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) {
  console.error('Missing env vars. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.');
  process.exit(1);
}
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(SUPABASE_URL).hostname)) {
  console.error('attendance-lesson-status seeds data; it runs only against a local Supabase stack.');
  process.exit(1);
}

// Seeds go through the history actor: a tracked table refuses a write with no actor (history_log).
const admin = createActorClient({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { system: 'test_seed' });

async function insertRow(table, row) {
  const { data, error } = await admin.from(table).insert(row).select('*').single();
  if (error) throw new Error(`insert into ${table} failed: ${error.message}`);
  return data;
}

async function seedOrg(role = 'admin') {
  const email = `attendance-status-${RUN_ID}-${role}@test.local`;
  const password = crypto.randomBytes(12).toString('hex');
  const { data: created, error: userError } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (userError) throw new Error(`create user failed: ${userError.message}`);
  cleanup.userIds.push(created.user.id);
  const org = await insertRow('organizations', {
    name: `attendance-status ${RUN_ID} ${role}`, slug: `attendance-status-${RUN_ID}-${role}`, created_by: created.user.id,
  });
  cleanup.orgIds.push(org.id);
  await insertRow('org_memberships', { org_id: org.id, user_id: created.user.id, role });
  const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: session, error: signInError } = await anon.auth.signInWithPassword({ email, password });
  if (signInError) throw new Error(`sign in failed: ${signInError.message}`);
  const service = await insertRow('Services', { org_id: org.id, name: `רכיבה ${RUN_ID}`, duration_minutes: 45 });
  const employee = await insertRow('Employees', {
    org_id: org.id, first_name: 'מדריך', last_name: 'בדיקה', employee_id: `attendance-${RUN_ID}`,
  });
  return { orgId: org.id, userId: created.user.id, token: session.session.access_token, serviceId: service.id, employeeId: employee.id };
}

/** A lesson two days ago with the given participants, all scheduled. */
async function seedPastLesson(org, participantCount) {
  const lesson = await insertRow('lesson_instances', {
    org_id: org.orgId,
    service_id: org.serviceId,
    instructor_employee_id: org.employeeId,
    datetime_start: new Date(Date.now() - 2 * 86400000).toISOString(),
    duration_minutes: 45,
    status: 'scheduled',
    created_source: 'one_time',
  });
  const participants = [];
  for (let index = 0; index < participantCount; index += 1) {
    const profile = await insertRow('client_profiles', { org_id: org.orgId, first_name: 'תלמיד', last_name: `${RUN_ID}-${index}` });
    const student = await insertRow('students', { org_id: org.orgId, client_profile_id: profile.id });
    participants.push(await insertRow('lesson_participants', {
      org_id: org.orgId,
      lesson_instance_id: lesson.id,
      student_id: student.id,
      client_profile_id: profile.id,
      participant_status: 'scheduled',
    }));
  }
  return { lesson, participants };
}

async function readLesson(lessonId) {
  const { data, error } = await admin.from('lesson_instances').select('status, version, metadata').eq('id', lessonId).single();
  if (error) throw error;
  return data;
}

/** Calls api/calendar-attendance as the org's user; returns the response. */
async function callAttendance(org, body) {
  const context = {
    env: { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY },
    log: Object.assign(() => {}, { info: () => {}, warn: () => {}, error: () => {} }),
    res: null,
  };
  await attendanceHandler(context, {
    method: 'POST',
    headers: { authorization: `Bearer ${org.token}`, 'x-org-id': org.orgId },
    query: {},
    body: { org_id: org.orgId, ...body },
  });
  return context.res;
}

/** Marks one participant as the lesson dialog does: with the lesson's and the participant's versions. */
async function mark(org, lessonId, participantId, participantStatus) {
  const lesson = await readLesson(lessonId);
  const { data: participant } = await admin.from('lesson_participants').select('version').eq('id', participantId).single();
  const context = {
    env: { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY },
    log: Object.assign(() => {}, { info: () => {}, warn: () => {}, error: () => {} }),
    res: null,
  };
  await attendanceHandler(context, {
    method: 'POST',
    headers: { authorization: `Bearer ${org.token}`, 'x-org-id': org.orgId },
    query: {},
    body: {
      org_id: org.orgId,
      instance_id: lessonId,
      participant_id: participantId,
      participant_status: participantStatus,
      instance_version: lesson.version,
      participant_version: participant.version,
    },
  });
  assert.ok(context.res?.status < 300, `mark ${participantStatus}: ${context.res?.status} ${JSON.stringify(context.res?.body)}`);
}

// What this file created; the after hook removes it (cleanup-test-orgs.js).
const cleanup = { orgIds: [], userIds: [] };
after(() => cleanupTestOrgs(cleanup));

describe('attendance moves the lesson status (local stack)', () => {
  let org;

  before(async () => {
    org = await seedOrg();
  });

  it('a lesson whose only participant is marked attended is completed, and keeps the snapshot', async () => {
    const { lesson, participants } = await seedPastLesson(org, 1);
    await mark(org, lesson.id, participants[0].id, 'attended');
    const after = await readLesson(lesson.id);
    assert.equal(after.status, 'completed');
    assert.ok(after.metadata?.attendance_resolution_snapshots?.[participants[0].id], 'the attendance snapshot is saved too');
  });

  it('a lesson whose participants are all absent is cancelled, and comes back when one is marked attended', async () => {
    const { lesson, participants } = await seedPastLesson(org, 2);
    await mark(org, lesson.id, participants[0].id, 'no_show');
    await mark(org, lesson.id, participants[1].id, 'no_show');
    assert.equal((await readLesson(lesson.id)).status, 'cancelled');
    await mark(org, lesson.id, participants[1].id, 'attended');
    assert.notEqual((await readLesson(lesson.id)).status, 'cancelled', 'a lesson with an attended participant is not cancelled');
  });

  it('the office marks attendance on a lesson it does not teach (business process S4.1)', async () => {
    const office = await seedOrg('office');
    const { lesson, participants } = await seedPastLesson(office, 1);
    await mark(office, lesson.id, participants[0].id, 'attended');
    assert.equal((await readLesson(lesson.id)).status, 'completed');
  });

  it('a participant of another lesson is not found, for a save and for a preview', async () => {
    const first = await seedPastLesson(org, 1);
    const second = await seedPastLesson(org, 1);
    const save = await callAttendance(org, {
      instance_id: first.lesson.id, participant_id: second.participants[0].id, participant_status: 'attended',
    });
    assert.equal(save.status, 404);
    const preview = await callAttendance(org, {
      action: 'preview-participant-status-change', instance_id: first.lesson.id, participant_id: second.participants[0].id,
      participant_status: 'no_show',
    });
    assert.equal(preview.status, 404);
    const reminder = await callAttendance(org, {
      action: 'update-reminder', instance_id: first.lesson.id, participant_id: second.participants[0].id, reminder_sent: true,
    });
    assert.equal(reminder.status, 404);
  });

  it('a waiver already in place keeps who waived it, when and why when the absence is saved again', async () => {
    const { lesson, participants } = await seedPastLesson(org, 1);
    const id = participants[0].id;
    const first = await callAttendance(org, {
      instance_id: lesson.id, participant_id: id, participant_status: 'no_show', is_excused: true, reason: 'חולה',
    });
    assert.ok(first.status < 300, JSON.stringify(first.body));
    const read = async () => (await admin.from('lesson_participants')
      .select('charge_waived_at, charge_waiver_reason, charge_waived_by').eq('id', id).single()).data;
    const waived = await read();
    assert.equal(waived.charge_waiver_reason, 'חולה');
    const again = await callAttendance(org, {
      instance_id: lesson.id, participant_id: id, participant_status: 'no_show', is_excused: true, reason: 'אחר', notes: 'עדכון הערה',
    });
    assert.ok(again.status < 300, JSON.stringify(again.body));
    assert.deepEqual(await read(), waived, 'the waiver is the first one, untouched');
  });

  it('an instructor changes the reminder marks of their own lessons only', async () => {
    const teacher = await seedOrg('member');
    await admin.from('Employees').update({ user_id: teacher.userId }).eq('id', teacher.employeeId);
    const own = await seedPastLesson(teacher, 1);
    const ok = await callAttendance(teacher, {
      action: 'update-reminder', instance_id: own.lesson.id, participant_id: own.participants[0].id, reminder_sent: true,
    });
    assert.ok(ok.status < 300, JSON.stringify(ok.body));
    const other = await insertRow('Employees', { org_id: teacher.orgId, first_name: 'אחר', last_name: 'מדריך', employee_id: `other-${RUN_ID}` });
    await admin.from('lesson_instances').update({ instructor_employee_id: other.id }).eq('id', own.lesson.id);
    const refused = await callAttendance(teacher, {
      action: 'update-reminder', instance_id: own.lesson.id, participant_id: own.participants[0].id, reminder_sent: false,
    });
    assert.equal(refused.status, 403);
  });
});
