import { UUID_PATTERN, normalizeString, withOrgScope } from './org-bff.js';
import { fetchStudentIdsForSignedInInstructor } from './instructor-student-scope.js';

/**
 * Whose form submissions a request may read (GET /api/form-submissions?student_id=&client_profile_id=).
 * Decide this before reading or changing anything.
 *
 * - A manager (admin, owner or office) may read by student or by client profile. With only a
 *   student, the student's client profile is used.
 * - An instructor must name a student on one of their own active templates. The client profile is
 *   always that student's own profile, read from the database: a client_profile_id in the request
 *   that is not the authorised student's profile is refused, so it cannot widen the read.
 *
 * @returns {Promise<{ ok: true, studentId: string, clientProfileId: string }
 *   | { ok: false, status: number, message: string, error?: any, action?: string }>}
 */
export async function resolveStudentSubmissionsSubject(client, orgId, {
  userId,
  canManageRoster,
  requestedStudentId,
  requestedClientProfileId,
}) {
  const studentId = UUID_PATTERN.test(normalizeString(requestedStudentId)) ? normalizeString(requestedStudentId) : '';
  const requestedProfileId = UUID_PATTERN.test(normalizeString(requestedClientProfileId))
    ? normalizeString(requestedClientProfileId)
    : '';

  if (!studentId && !requestedProfileId) {
    return { ok: false, status: 400, message: 'invalid_client_profile_or_student_id' };
  }

  if (!canManageRoster) {
    if (!studentId) {
      return { ok: false, status: 403, message: 'forbidden' };
    }
    const { studentIds, error: accessError } = await fetchStudentIdsForSignedInInstructor(client, userId, { orgId });
    if (accessError) {
      return { ok: false, status: 500, message: 'failed_to_check_student_access', error: accessError, action: 'resolve_instructor_student_access' };
    }
    if (!studentIds.includes(studentId)) {
      return { ok: false, status: 403, message: 'forbidden' };
    }
  }

  if (!studentId) {
    return { ok: true, studentId: '', clientProfileId: requestedProfileId };
  }

  if (canManageRoster && requestedProfileId) {
    return { ok: true, studentId, clientProfileId: requestedProfileId };
  }

  const { data: student, error: studentError } = await withOrgScope(client, 'students', orgId)
    .select('id, client_profile_id')
    .eq('id', studentId)
    .maybeSingle();
  if (studentError) {
    return { ok: false, status: 500, message: 'failed_to_load_form_submissions', error: studentError, action: 'resolve_student_client_profile' };
  }

  const studentProfileId = normalizeString(student?.client_profile_id);
  if (!canManageRoster && requestedProfileId && requestedProfileId !== studentProfileId) {
    return { ok: false, status: 403, message: 'forbidden' };
  }

  return { ok: true, studentId, clientProfileId: studentProfileId };
}
