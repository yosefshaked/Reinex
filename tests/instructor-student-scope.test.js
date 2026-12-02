import test from 'node:test';
import assert from 'node:assert/strict';

import {
  fetchStudentIdsByInstructor,
  fetchStudentIdsForSignedInInstructor,
} from '../api/_shared/instructor-student-scope.js';
import { createMockSupabaseClient } from './support/mock-supabase-client.js';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const OTHER_ORG = '00000000-0000-4000-8000-0000000000a2';
const USER = '00000000-0000-4000-8000-0000000000b1';
const EMPLOYEE = '00000000-0000-4000-8000-0000000000c1'; // "Employees".id: not the user id
const OTHER_ORG_EMPLOYEE = '00000000-0000-4000-8000-0000000000c2';
const STUDENT_DIRECT = '00000000-0000-4000-8000-0000000000d1';
const STUDENT_GROUP = '00000000-0000-4000-8000-0000000000d2';
const STUDENT_INACTIVE_TEMPLATE = '00000000-0000-4000-8000-0000000000d3';
const STUDENT_OTHER_ORG = '00000000-0000-4000-8000-0000000000d4';

function buildStore() {
  return {
    Employees: [
      { id: EMPLOYEE, org_id: ORG, user_id: USER },
      // The same person is also an employee of another organisation, with another row.
      { id: OTHER_ORG_EMPLOYEE, org_id: OTHER_ORG, user_id: USER },
    ],
    lesson_templates: [
      { id: 't-direct', org_id: ORG, instructor_employee_id: EMPLOYEE, student_id: STUDENT_DIRECT, is_active: true },
      { id: 't-group', org_id: ORG, instructor_employee_id: EMPLOYEE, student_id: null, is_active: true },
      { id: 't-old', org_id: ORG, instructor_employee_id: EMPLOYEE, student_id: STUDENT_INACTIVE_TEMPLATE, is_active: false },
      { id: 't-other-org', org_id: OTHER_ORG, instructor_employee_id: OTHER_ORG_EMPLOYEE, student_id: STUDENT_OTHER_ORG, is_active: true },
    ],
    lesson_template_participants: [
      { org_id: ORG, template_id: 't-group', student_id: STUDENT_GROUP },
    ],
  };
}

test('the signed-in instructor sees the students of their own employee row: direct and group templates', async () => {
  const client = createMockSupabaseClient(buildStore());
  const result = await fetchStudentIdsForSignedInInstructor(client, USER, { orgId: ORG });
  assert.equal(result.error, null);
  assert.equal(result.instructorId, EMPLOYEE);
  assert.deepEqual(result.studentIds.sort(), [STUDENT_DIRECT, STUDENT_GROUP].sort());
});

test('the auth user id is not an employee id (the old call returned nothing)', async () => {
  const client = createMockSupabaseClient(buildStore());
  const result = await fetchStudentIdsByInstructor(client, USER, { orgId: ORG });
  assert.deepEqual(result.studentIds, []);
});

test('the employee row of another organisation is not used', async () => {
  const client = createMockSupabaseClient(buildStore());
  const result = await fetchStudentIdsForSignedInInstructor(client, USER, { orgId: OTHER_ORG });
  assert.equal(result.instructorId, OTHER_ORG_EMPLOYEE);
  assert.deepEqual(result.studentIds, [STUDENT_OTHER_ORG]);
});

test('a user with no employee row in the organisation sees no students', async () => {
  const client = createMockSupabaseClient(buildStore());
  const stranger = '00000000-0000-4000-8000-0000000000b9';
  const result = await fetchStudentIdsForSignedInInstructor(client, stranger, { orgId: ORG });
  assert.deepEqual(result, { studentIds: [], instructorId: '', error: null });
});

test('the organisation id is required', async () => {
  const client = createMockSupabaseClient(buildStore());
  const result = await fetchStudentIdsForSignedInInstructor(client, USER, {});
  assert.ok(result.error instanceof Error);
  assert.deepEqual(result.studentIds, []);
});
