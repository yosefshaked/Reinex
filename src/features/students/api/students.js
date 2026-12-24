import { authenticatedFetch } from '@/lib/api-client.js';
import { toAgorot } from '@/lib/currency.js';
import { normalizeTagIdsForWrite } from '@/features/students/utils/tags.js';

function normalizeSpecialRate(value) {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || value === '') {
    return null;
  }
  return toAgorot(value);
}

export function buildStudentUpdateBody(payload, orgId, overrides = {}) {
  return {
    org_id: orgId,
    firstName: payload.firstName,
    middleName: payload.middleName,
    lastName: payload.lastName,
    identityNumber: payload.identityNumber,
    dateOfBirth: payload.dateOfBirth,
    phone: payload.phone,
    email: payload.email,
    medicalProvider: payload.medicalProvider,
    notificationMethod: payload.notificationMethod,
    specialRate: normalizeSpecialRate(payload.specialRate),
    specialRateEffectiveDate: payload.specialRateEffectiveDate || undefined,
    notesInternal: payload.notesInternal,
    tags: normalizeTagIdsForWrite(payload.tags),
    isActive: payload.isActive,
    guardianId: payload.guardianId,
    guardianRelationship: payload.guardianRelationship,
    ...overrides,
  };
}

export async function updateStudentFromForm(payload, { orgId, session, overrides = {} } = {}) {
  if (!payload?.id || !orgId) {
    throw new Error('missing_student_update_context');
  }

  return authenticatedFetch(`students-list/${payload.id}`, {
    method: 'PUT',
    body: buildStudentUpdateBody(payload, orgId, overrides),
    session,
  });
}

/**
 * Changes a student's dated status in one call: active or inactive from `effectiveDate` (today
 * when empty), and for a suspension an optional `returnDate`. The server writes the status
 * versions and removes the undocumented scheduled lessons of the suspension in one transaction.
 * Returns the student with `status_change` (the counts of what changed).
 */
export async function changeStudentStatus(student, { isActive, effectiveDate = '', returnDate = '', notes = '' }, { orgId, session } = {}) {
  if (!student?.id || !orgId) {
    throw new Error('missing_student_update_context');
  }
  return authenticatedFetch(`students-list/${student.id}`, {
    method: 'PATCH',
    body: {
      org_id: orgId,
      is_active: Boolean(isActive),
      effective_date: effectiveDate || undefined,
      return_date: returnDate || undefined,
      notes: notes || undefined,
    },
    session,
  });
}

export async function fetchStudentById(studentId, { orgId, session } = {}) {
  if (!studentId || !orgId) {
    throw new Error('missing_student_update_context');
  }

  return authenticatedFetch(`students-list/${studentId}`, {
    session,
    params: {
      org_id: orgId,
      _: Date.now(),
    },
  });
}
