import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveStudentSubmissionsSubject } from '../api/_shared/submission-subject.js';
import { createMockSupabaseClient } from './support/mock-supabase-client.js';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const USER = '00000000-0000-4000-8000-0000000000b1';
const EMPLOYEE = '00000000-0000-4000-8000-0000000000c1';
const MY_STUDENT = '00000000-0000-4000-8000-0000000000d1';
const MY_PROFILE = '00000000-0000-4000-8000-0000000000e1';
const OTHER_STUDENT = '00000000-0000-4000-8000-0000000000d2';
const OTHER_PROFILE = '00000000-0000-4000-8000-0000000000e2';

function buildClient() {
  const client = createMockSupabaseClient({
    Employees: [{ id: EMPLOYEE, org_id: ORG, user_id: USER }],
    lesson_templates: [
      { id: 't1', org_id: ORG, instructor_employee_id: EMPLOYEE, student_id: MY_STUDENT, is_active: true },
    ],
    lesson_template_participants: [],
    students: [
      { id: MY_STUDENT, org_id: ORG, client_profile_id: MY_PROFILE },
      { id: OTHER_STUDENT, org_id: ORG, client_profile_id: OTHER_PROFILE },
    ],
    form_submissions: [
      { id: 's1', org_id: ORG, client_profile_id: OTHER_PROFILE, answers: { secret: true } },
    ],
  });
  const tables = [];
  const originalFrom = client.from.bind(client);
  client.from = (table) => {
    tables.push(table);
    return originalFrom(table);
  };
  return { client, tables };
}

const instructor = { userId: USER, canManageRoster: false };
const manager = { userId: USER, canManageRoster: true };

test('instructor: own student with another client profile is refused, and no submission is read', async () => {
  const { client, tables } = buildClient();
  const result = await resolveStudentSubmissionsSubject(client, ORG, {
    ...instructor,
    requestedStudentId: MY_STUDENT,
    requestedClientProfileId: OTHER_PROFILE,
  });
  assert.deepEqual(result, { ok: false, status: 403, message: 'forbidden' });
  assert.ok(!tables.includes('form_submissions'), tables.join(', '));
});

test('instructor: own student with its own client profile reads that profile', async () => {
  const { client } = buildClient();
  const result = await resolveStudentSubmissionsSubject(client, ORG, {
    ...instructor,
    requestedStudentId: MY_STUDENT,
    requestedClientProfileId: MY_PROFILE,
  });
  assert.deepEqual(result, { ok: true, studentId: MY_STUDENT, clientProfileId: MY_PROFILE });
});

test('instructor: own student alone reads the profile from the student row', async () => {
  const { client } = buildClient();
  const result = await resolveStudentSubmissionsSubject(client, ORG, { ...instructor, requestedStudentId: MY_STUDENT });
  assert.deepEqual(result, { ok: true, studentId: MY_STUDENT, clientProfileId: MY_PROFILE });
});

test('instructor: another instructor\'s student is refused before the student row is read', async () => {
  const { client, tables } = buildClient();
  const result = await resolveStudentSubmissionsSubject(client, ORG, { ...instructor, requestedStudentId: OTHER_STUDENT });
  assert.deepEqual(result, { ok: false, status: 403, message: 'forbidden' });
  assert.ok(!tables.includes('students') && !tables.includes('form_submissions'), tables.join(', '));
});

test('instructor: a client profile without a student is refused', async () => {
  const { client, tables } = buildClient();
  const result = await resolveStudentSubmissionsSubject(client, ORG, { ...instructor, requestedClientProfileId: MY_PROFILE });
  assert.deepEqual(result, { ok: false, status: 403, message: 'forbidden' });
  assert.deepEqual(tables, []);
});

test('manager: a student alone reads the profile from the student row', async () => {
  const { client } = buildClient();
  const result = await resolveStudentSubmissionsSubject(client, ORG, { ...manager, requestedStudentId: OTHER_STUDENT });
  assert.deepEqual(result, { ok: true, studentId: OTHER_STUDENT, clientProfileId: OTHER_PROFILE });
});

test('manager: a client profile alone is allowed (one-time customers)', async () => {
  const { client } = buildClient();
  const result = await resolveStudentSubmissionsSubject(client, ORG, { ...manager, requestedClientProfileId: OTHER_PROFILE });
  assert.deepEqual(result, { ok: true, studentId: '', clientProfileId: OTHER_PROFILE });
});

test('manager: student and client profile together keep the requested profile, as before', async () => {
  const { client } = buildClient();
  const result = await resolveStudentSubmissionsSubject(client, ORG, {
    ...manager,
    requestedStudentId: MY_STUDENT,
    requestedClientProfileId: MY_PROFILE,
  });
  assert.deepEqual(result, { ok: true, studentId: MY_STUDENT, clientProfileId: MY_PROFILE });
});

test('neither id is a 400', async () => {
  const { client } = buildClient();
  const result = await resolveStudentSubmissionsSubject(client, ORG, { ...manager, requestedStudentId: 'nope' });
  assert.deepEqual(result, { ok: false, status: 400, message: 'invalid_client_profile_or_student_id' });
});
