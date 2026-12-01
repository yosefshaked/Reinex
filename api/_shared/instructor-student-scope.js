import { normalizeString, withOrgScope } from './org-bff.js';
import { resolveActorInstructorId } from './calendar-editing.js';
import { selectInChunks } from './query-chunks.js';

/**
 * Returns all student IDs visible to a given instructor via their active templates.
 * Covers both single-student templates (lesson_templates.student_id) and
 * multi-student group templates (lesson_template_participants).
 *
 * The argument is the instructor's **employee** id ("Employees".id), not the auth user id: the two
 * are different. For the signed-in user, use fetchStudentIdsForSignedInInstructor.
 *
 * @param {object} tenantClient - Supabase client (the service-role client: RLS is bypassed)
 * @param {string} instructorEmployeeId - The instructor's employee record ID
 * @param {{ orgId: string }} options - The organisation the request is signed in to; required
 */
export async function fetchStudentIdsByInstructor(tenantClient, instructorEmployeeId, { orgId } = /** @type {any} */ ({})) {
  if (!normalizeString(orgId)) {
    return { studentIds: [], error: new Error('fetchStudentIdsByInstructor needs the organisation id') };
  }
  if (!instructorEmployeeId) {
    return { studentIds: [], error: null };
  }

  const scope = (table) => withOrgScope(tenantClient, table, orgId);

  // Step 1: find all active template IDs (and direct student_id) for this instructor
  const { data: templates, error } = await scope('lesson_templates')
    .select('id, student_id')
    .eq('instructor_employee_id', instructorEmployeeId)
    .eq('is_active', true);

  if (error) {
    return { studentIds: [], error };
  }

  const directStudentIds = (templates || []).map((r) => normalizeString(r.student_id)).filter(Boolean);
  const templateIds = (templates || []).map((r) => r.id).filter(Boolean);

  // Step 2: collect students linked via lesson_template_participants (group templates)
  const { data: participants, error: participantError } = await selectInChunks(
    () => scope('lesson_template_participants').select('student_id'),
    'template_id',
    templateIds,
  );

  if (participantError) {
    return { studentIds: [], error: participantError };
  }

  const participantStudentIds = (participants || []).map((r) => normalizeString(r.student_id)).filter(Boolean);
  const studentIds = Array.from(new Set([...directStudentIds, ...participantStudentIds]));
  return { studentIds, error: null };
}

/**
 * The students of the signed-in instructor: their employee row in this organisation
 * (resolveActorInstructorId, by "Employees".user_id), then that employee's active templates.
 * A user with no employee row in the organisation sees no students.
 *
 * @returns {Promise<{ studentIds: string[], instructorId: string, error: any }>}
 */
export async function fetchStudentIdsForSignedInInstructor(tenantClient, userId, { orgId } = /** @type {any} */ ({})) {
  if (!normalizeString(orgId)) {
    return { studentIds: [], instructorId: '', error: new Error('fetchStudentIdsForSignedInInstructor needs the organisation id') };
  }
  const { instructorId, error: instructorError } = await resolveActorInstructorId(tenantClient, orgId, userId);
  if (instructorError) {
    return { studentIds: [], instructorId: '', error: instructorError };
  }
  if (!instructorId) {
    return { studentIds: [], instructorId: '', error: null };
  }
  const { studentIds, error } = await fetchStudentIdsByInstructor(tenantClient, instructorId, { orgId });
  return { studentIds, instructorId, error };
}
