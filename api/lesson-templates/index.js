/* eslint-env node */
import { isRecordDateKey, todayKey } from '../_shared/local-time.js';
import { resolveBearerAuthorization } from '../_shared/http.js';
import { withoutTemplateMoney } from '../_shared/member-view.js';
import { createSupabaseAdminClient, readSupabaseAdminConfig } from '../_shared/supabase-admin.js';
import { logAuditEvent, AUDIT_ACTIONS, AUDIT_CATEGORIES } from '../_shared/audit-log.js';
import { logTenantAuditEvent, TENANT_AUDIT_RETENTION } from '../_shared/tenant-audit.js';
import { normalizeDayToken, daySortValue } from '../_shared/day-of-week.js';
import {
  hasConfiguredAvailability,
  isWithinAvailabilityWindows,
  timeToMinutes,
} from '../_shared/instructor-availability.js';
import { checkTemplateInstructorRate, templateUpdateNeedsRateCheck } from '../_shared/employee-finance.js';
import {
  UUID_PATTERN,
  ensureMembership,
  isAdminOrOffice,
  normalizeString,
  parseRequestBody,
  readEnv,
  respond,
  resolveOrgId,
  withOrgScope,
} from '../_shared/org-bff.js';
import { loadStatusTodayByProfile } from '../_shared/client-status.js';
import { fetchStudentIdsForSignedInInstructor } from '../_shared/instructor-student-scope.js';
import { selectInChunks } from '../_shared/query-chunks.js';
import { rowExistsInOrg } from '../_shared/org-row.js';
import { ceilClockTimeToGrid } from '../_shared/time-grid.js';
import { respondTrackedError } from '../_shared/error-events.js';
import { createActorClient } from '../_shared/history-actor.js';

const PAGE_SIZE = 1000;

function normalizeUuid(value) {
  const normalized = normalizeString(value);
  if (!normalized) return '';
  return UUID_PATTERN.test(normalized) ? normalized : '';
}

function normalizeDayOfWeek(value) {
  return normalizeDayToken(value);
}

function compareTemplatesByDayAndTime(left, right) {
  const dayDiff = daySortValue(left?.day_of_week) - daySortValue(right?.day_of_week);
  if (dayDiff !== 0) {
    return dayDiff;
  }

  return String(left?.time_of_day || '').localeCompare(String(right?.time_of_day || ''));
}

function normalizeTime(value) {
  return ceilClockTimeToGrid(value);
}

function normalizeDateForCompare(dateValue, fallback) {
  const normalized = normalizeString(dateValue);
  return normalized || fallback;
}

function rangesOverlap(startA, endA, startB, endB) {
  const normalizedStartA = normalizeDateForCompare(startA, '0001-01-01');
  const normalizedEndA = normalizeDateForCompare(endA, '9999-12-31');
  const normalizedStartB = normalizeDateForCompare(startB, '0001-01-01');
  const normalizedEndB = normalizeDateForCompare(endB, '9999-12-31');

  return normalizedStartA <= normalizedEndB && normalizedStartB <= normalizedEndA;
}

function timeRangesOverlap(startA, durationA, startB, durationB) {
  const startMinutesA = timeToMinutes(startA);
  const startMinutesB = timeToMinutes(startB);
  const safeDurationA = Number(durationA) || 0;
  const safeDurationB = Number(durationB) || 0;
  if (startMinutesA == null || startMinutesB == null || safeDurationA <= 0 || safeDurationB <= 0) {
    return false;
  }

  return startMinutesA < startMinutesB + safeDurationB && startMinutesB < startMinutesA + safeDurationA;
}

// Checks whether any of the given students already appear in an active template
// at the same instructor + day + exact time slot, with an overlapping date range.
// Returns the first conflicting (template_id, student_id) pair found, or null.
async function findStudentTemplateConflicts(client, orgId, {
  studentIds,
  instructorEmployeeId,
  dayOfWeek,
  timeOfDay,
  validFrom,
  validUntil,
  excludeTemplateId = null,
}) {
  if (!studentIds || studentIds.length === 0) {
    return { conflict: null, error: null };
  }

  // Step 1: find active templates at this instructor + day + time
  let query = withOrgScope(client, 'lesson_templates', orgId)
    .select('id, valid_from, valid_until')
    .eq('instructor_employee_id', instructorEmployeeId)
    .eq('day_of_week', dayOfWeek)
    .eq('time_of_day', timeOfDay)
    .eq('is_active', true);

  if (excludeTemplateId) {
    query = query.neq('id', excludeTemplateId);
  }

  const { data: scheduleMatches, error: scheduleError } = await query;
  if (scheduleError) {
    return { conflict: null, error: scheduleError };
  }

  // Keep only those whose date range overlaps
  const overlappingIds = (scheduleMatches || [])
    .filter((t) => rangesOverlap(t.valid_from, t.valid_until, validFrom, validUntil))
    .map((t) => t.id);

  if (overlappingIds.length === 0) {
    return { conflict: null, error: null };
  }

  // Step 2: check whether any of our students are already in those templates
  const { data: participantMatches, error: participantError } = await selectInChunks(
    () => withOrgScope(client, 'lesson_template_participants', orgId)
      .select('template_id, student_id')
      .in('template_id', overlappingIds)
      .or(`valid_until.is.null,valid_until.gte.${validFrom}`),
    'student_id',
    studentIds,
  );

  if (participantError) {
    return { conflict: null, error: participantError };
  }

  return { conflict: participantMatches?.[0] || null, error: null };
}

async function findInstructorSlotConflict(client, orgId, {
  instructorEmployeeId,
  dayOfWeek,
  timeOfDay,
  durationMinutes,
  validFrom,
  validUntil,
  excludeTemplateId = null,
}) {
  let query = withOrgScope(client, 'lesson_templates', orgId)
    .select('id, time_of_day, duration_minutes, valid_from, valid_until')
    .eq('instructor_employee_id', instructorEmployeeId)
    .eq('day_of_week', dayOfWeek)
    .eq('is_active', true);

  if (excludeTemplateId) {
    query = query.neq('id', excludeTemplateId);
  }

  const { data, error } = await query;
  if (error) {
    return { conflict: null, error };
  }

  const overlappingTemplates = (data || []).filter((template) => (
    rangesOverlap(template.valid_from, template.valid_until, validFrom, validUntil)
    && timeRangesOverlap(template.time_of_day, template.duration_minutes, timeOfDay, durationMinutes)
  ));

  if (overlappingTemplates.length === 0) {
    return { conflict: null, error: null };
  }

  return {
    conflict: {
      code: 'instructor_template_time_conflict',
      templates: overlappingTemplates,
    },
    error: null,
  };
}

function buildTemplateSelect() {
  return [
    'id',
    'student_id',
    'instructor_employee_id',
    'service_id',
    'day_of_week',
    'time_of_day',
    'duration_minutes',
    'valid_from',
    'valid_until',
    'price_override',
    'notes_internal',
    'flags',
    'is_active',
    'created_at',
    'updated_at',
    'metadata',
    'instructor:Employees(id, first_name, middle_name, last_name, email)',
    'service:Services(id, name, duration_minutes, color, required_forms)',
    'participants:lesson_template_participants(id, student_id, valid_until, student:students(id, client_profile_id, client_profile:client_profiles(id, first_name, middle_name, last_name, phone, email)))',
  ].join(',');
}

function normalizeTemplateParticipant(row) {
  if (!row || typeof row !== 'object') return row;
  const student = row.student || null;
  const profile = student?.client_profile || null;
  return {
    id: row.id,
    student_id: row.student_id,
    // The last day of the place, when the student leaves the farm from a date.
    valid_until: row.valid_until || null,
    student: student
      ? {
          id: student.id,
          client_profile_id: student.client_profile_id || profile?.id || null,
          first_name: profile?.first_name || '',
          middle_name: profile?.middle_name || null,
          last_name: profile?.last_name || '',
          phone: profile?.phone || '',
          email: profile?.email || '',
        }
      : null,
  };
}

function normalizeTemplateRecord(template) {
  if (!template || typeof template !== 'object') return template;
  const today = todayKey();
  const participants = (Array.isArray(template.participants) ? template.participants : [])
    .filter((row) => !row?.valid_until || row.valid_until >= today)
    .map(normalizeTemplateParticipant);
  return {
    ...template,
    // Keep legacy student_id field for backward compat with generator fallback.
    participants,
  };
}

/**
 * Each participant's student gets the client status today and the next scheduled change, so the
 * template screens can mute a suspended student (with the return date) and hide an inactive one.
 * Display only: when the status cannot be read, the participants are returned as they are.
 */
async function attachParticipantStatusToTemplateRecords(client, orgId, records, context) {
  const rows = Array.isArray(records) ? records : [];
  const clientProfileIds = rows.flatMap((template) => (
    Array.isArray(template?.participants)
      ? template.participants.map((participant) => participant?.student?.client_profile_id).filter(Boolean)
      : []
  ));
  if (!clientProfileIds.length) return rows;

  let statusByProfile;
  try {
    statusByProfile = await loadStatusTodayByProfile(client, orgId, clientProfileIds);
  } catch (error) {
    context?.log?.warn?.('lesson-templates failed to load participant client status', { message: error?.message });
    return rows;
  }

  return rows.map((template) => ({
    ...template,
    participants: Array.isArray(template?.participants)
      ? template.participants.map((participant) => {
          const status = statusByProfile.get(participant?.student?.client_profile_id);
          if (!status || !participant?.student) return participant;
          return {
            ...participant,
            student: {
              ...participant.student,
              is_active: status.is_active,
              status_next: status.next_status,
              status_next_on: status.next_status_on,
            },
          };
        })
      : [],
  }));
}

async function attachPrimaryGuardiansToTemplateRecords(client, orgId, records, context) {
  const rows = Array.isArray(records) ? records : [];
  const clientProfileIds = Array.from(new Set(
    rows.flatMap((template) => (
      Array.isArray(template?.participants)
        ? template.participants.map((participant) => participant?.student?.client_profile_id).filter(Boolean)
        : []
    )),
  ));

  if (!clientProfileIds.length) return rows;

  let guardianLinks = [];
  try {
    const { data, error } = await selectInChunks(
      () => withOrgScope(client, 'client_guardians', orgId)
        .select('client_profile_id, guardian_id, relationship, is_primary, created_at')
        .order('client_profile_id', { ascending: true })
        .order('is_primary', { ascending: false })
        .order('created_at', { ascending: true })
        .order('id', { ascending: true }),
      'client_profile_id',
      clientProfileIds,
      { pageSize: PAGE_SIZE },
    );

    if (error) throw error;
    guardianLinks = Array.isArray(data) ? data : [];
  } catch (error) {
    context?.log?.warn?.('lesson-templates failed to fetch template participant guardian links', { message: error?.message });
    return rows;
  }

  const primaryLinkByClientProfile = new Map();
  for (const link of guardianLinks) {
    if (!link?.client_profile_id || !link?.guardian_id || primaryLinkByClientProfile.has(link.client_profile_id)) continue;
    primaryLinkByClientProfile.set(link.client_profile_id, link);
  }

  const guardianIds = Array.from(new Set(
    Array.from(primaryLinkByClientProfile.values()).map((link) => link.guardian_id).filter(Boolean),
  ));
  if (!guardianIds.length) return rows;

  const guardiansById = new Map();
  try {
    const { data, error } = await selectInChunks(
      () => withOrgScope(client, 'guardians', orgId).select('id, first_name, middle_name, last_name, phone, email'),
      'id',
      guardianIds,
    );

    if (error) throw error;
    for (const guardian of data || []) {
      if (guardian?.id) guardiansById.set(guardian.id, guardian);
    }
  } catch (error) {
    context?.log?.warn?.('lesson-templates failed to fetch template participant guardians', { message: error?.message });
    return rows;
  }

  return rows.map((template) => ({
    ...template,
    participants: Array.isArray(template?.participants)
      ? template.participants.map((participant) => {
          const clientProfileId = participant?.student?.client_profile_id;
          const link = clientProfileId ? primaryLinkByClientProfile.get(clientProfileId) : null;
          const guardian = link?.guardian_id ? guardiansById.get(link.guardian_id) : null;
          if (!guardian || !participant?.student) return participant;

          return {
            ...participant,
            student: {
              ...participant.student,
              primary_guardian: {
                id: guardian.id,
                first_name: guardian.first_name,
                middle_name: guardian.middle_name,
                last_name: guardian.last_name,
                phone: guardian.phone ?? null,
                email: guardian.email ?? null,
                relationship: link.relationship ?? null,
                is_primary: link.is_primary ?? true,
              },
            },
          };
        })
      : [],
  }));
}

function isDuplicateTemplateConstraintError(error) {
  const code = normalizeString(error?.code);
  if (code === '23P01' || code === '23505') {
    return true;
  }

  const text = [error?.message, error?.details, error?.hint]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  return text.includes('lesson_templates_active_overlap') || text.includes('duplicate_template_conflict');
}

function resolveTemplateConstraintMessage(error) {
  const text = [error?.message, error?.details, error?.hint]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (text.includes('instructor_template_time_conflict') || text.includes('lesson_templates_active_overlap')) {
    return 'instructor_template_time_conflict';
  }

  return 'duplicate_template_conflict';
}

function computeSafeDeactivationUntil(existingTemplate, today) {
  let safeValidUntil = today;

  if (existingTemplate?.valid_until && existingTemplate.valid_until < safeValidUntil) {
    safeValidUntil = existingTemplate.valid_until;
  }

  if (existingTemplate?.valid_from && safeValidUntil < existingTemplate.valid_from) {
    safeValidUntil = existingTemplate.valid_from;
  }

  return safeValidUntil;
}

async function loadServiceForTemplate(client, orgId, serviceId, { requireActive = false } = {}) {
  if (!serviceId) {
    return { service: null, error: null };
  }

  let query = withOrgScope(client, 'Services', orgId)
    .select('id, duration_minutes, is_active, required_forms')
    .eq('id', serviceId);

  if (requireActive) {
    query = query.eq('is_active', true);
  }

  const { data, error } = await query.maybeSingle();

  if (error) {
    throw error;
  }

  return { service: data || null, error: null };
}

function resolveServiceDurationMinutes(service) {
  const durationMinutes = Number(service?.duration_minutes);
  return Number.isFinite(durationMinutes) && durationMinutes > 0
    ? Math.round(durationMinutes)
    : 0;
}

async function validateInstructorServiceAvailability(client, orgId, {
  instructorEmployeeId,
  serviceId,
  dayOfWeek,
  timeOfDay,
  durationMinutes,
}) {
  const { data, error } = await withOrgScope(client, 'instructor_service_capabilities', orgId)
    .select('employee_id, service_id, availability_windows')
    .eq('employee_id', instructorEmployeeId)
    .eq('service_id', serviceId)
    .maybeSingle();

  if (error) {
    throw error;
  }

  if (!data) {
    return { ok: false, code: 'missing_instructor_service_capability' };
  }

  if (!hasConfiguredAvailability(data.availability_windows)) {
    return { ok: false, code: 'missing_instructor_service_availability' };
  }

  if (!isWithinAvailabilityWindows({
    availabilityWindows: data.availability_windows,
    day: dayOfWeek,
    startTime: timeOfDay,
    durationMinutes,
  })) {
    return { ok: false, code: 'outside_instructor_service_availability' };
  }

  return { ok: true, code: null };
}

async function writeTenantAudit(context, client, params) {
  try {
    await logTenantAuditEvent(client, params);
  } catch (auditError) {
    context.log?.warn?.('lesson-templates failed to write tenant audit event', {
      message: auditError?.message,
      eventType: params?.eventType,
      resourceType: params?.resourceType,
      resourceId: params?.resourceId,
    });
  }
}

/** The clients of the given students. A student who is not in the org is missing from the map. */
async function loadClientProfileIdByStudent(client, orgId, studentIds) {
  const { data, error } = await selectInChunks(
    () => withOrgScope(client, 'students', orgId).select('id, client_profile_id'),
    'id',
    studentIds,
  );
  if (error) throw error;
  return new Map(data.map((row) => [row.id, row.client_profile_id]));
}

/** The ids of a body list, each once; null when the list has something that is not an id. */
function readStudentIds(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const ids = value.map(normalizeUuid);
  return ids.every(Boolean) ? Array.from(new Set(ids)) : null;
}

/** The change (save_lesson_template in setup-sql.js): one transaction, or nothing. */
async function saveLessonTemplate(client, orgId, {
  templateId = null, template = null, addStudentIds = [], removeStudentIds = [],
  enrollment = null, futureLessons = null, actorUserId,
}) {
  const { data, error } = await client.rpc('save_lesson_template', {
    p_org_id: orgId,
    p_template_id: templateId,
    p_template: template,
    p_add_student_ids: addStudentIds,
    p_remove_student_ids: removeStudentIds,
    p_enrollment: enrollment,
    p_future_lessons: futureLessons,
    p_actor_user_id: actorUserId,
  });
  if (error) throw error;
  return data;
}

const NOT_FOUND_ON_SAVE = new Set(['lesson_template_not_found', 'waiting_list_entry_not_found', 'client_profile_not_found']);

/** Answers a save the database refused. Returns false when the error is a failure of ours. */
function respondSaveRefusal(context, error) {
  const message = error?.message;
  if (NOT_FOUND_ON_SAVE.has(message)) {
    respond(context, 404, { message });
  } else if (message === 'waiting_list_entry_not_open') {
    respond(context, 409, { message });
  } else if (message === 'invalid_student_id') {
    respond(context, 400, { message });
  } else if (isDuplicateTemplateConstraintError(error)) {
    respond(context, 409, { message: resolveTemplateConstraintMessage(error) });
  } else {
    return false;
  }
  return true;
}

/** The change touches lessons that were already generated and the user has not chosen what to do. */
function respondFutureLessonsChoice(context, saved) {
  return respond(context, 409, {
    message: 'future_lessons_choice_required',
    future_lessons: {
      affected_lesson_count: saved.affected_lesson_count,
      kept_lesson_count: saved.kept_lesson_count,
    },
  });
}

/**
 * The required forms already answered, as `client:form`. Counts the same answers as the client's
 * forms tab (submissionFor in student-required-forms): sent for this service, or without a service.
 */
async function loadRequiredFormSubmissionKeysForEnrollment(client, orgId, {
  clientProfileIds,
  formIds,
  serviceId,
}) {
  const profileIds = Array.from(new Set((clientProfileIds || []).filter(Boolean)));
  const normalizedFormIds = Array.from(new Set((formIds || []).filter(Boolean)));
  if (!profileIds.length || !normalizedFormIds.length || !serviceId) {
    return new Set();
  }

  const { data, error } = await selectInChunks(
    () => withOrgScope(client, 'form_submissions', orgId)
      .select('client_profile_id, form_id')
      .in('form_id', normalizedFormIds)
      .or(`service_id.eq.${serviceId},service_id.is.null`)
      .contains('metadata', { workflow_status: 'submitted' })
      .order('id', { ascending: true }),
    'client_profile_id',
    profileIds,
    { pageSize: PAGE_SIZE },
  );

  if (error) throw error;

  const submissionKeys = new Set();
  for (const row of (data || [])) {
    const profileId = normalizeUuid(row?.client_profile_id);
    const formId = normalizeUuid(row?.form_id);
    if (!profileId || !formId) continue;
    submissionKeys.add(`${profileId}:${formId}`);
  }

  return submissionKeys;
}

export default async function lessonTemplates(context, req) {
  const method = String(req.method || 'GET').toUpperCase();

  const env = readEnv(context);
  const adminConfig = readSupabaseAdminConfig(env);

  if (!adminConfig.supabaseUrl || !adminConfig.serviceRoleKey) {
    context.log?.error?.('lesson-templates missing Supabase admin credentials');
    return respondTrackedError(context, req, null, { status: 500, message: 'server_misconfigured' });
  }

  const authorization = resolveBearerAuthorization(req);
  if (!authorization?.token) {
    return respond(context, 401, { message: 'missing_bearer' });
  }

  const authClient = createSupabaseAdminClient(adminConfig, {
    global: { headers: { 'Cache-Control': 'no-store' } },
  });

  let authResult;
  try {
    authResult = await authClient.auth.getUser(authorization.token);
  } catch (error) {
    context.log?.error?.('lesson-templates failed to validate token', { message: error?.message });
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  if (authResult.error || !authResult.data?.user?.id) {
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  const userId = authResult.data.user.id;
  // Writes carry the user to history_log (api/_shared/history-actor.js).
  const supabase = createActorClient(adminConfig, { userId, requestId: context.invocationId }, {
    global: { headers: { 'Cache-Control': 'no-store' } },
  });
  const userEmail = normalizeString(authResult.data.user.email) || `missing-email-${userId}`;
  const body = parseRequestBody(req);
  const orgId = resolveOrgId(req, body);

  if (!orgId) {
    return respond(context, 400, { message: 'invalid_org_id' });
  }

  // Convenience: log 500 to error_events and return a tracked error response.
  const tracked500 = (message, error = null) =>
    respondTrackedError(context, req, supabase, { status: 500, message, orgId, userId, error });

  let role;
  try {
    role = await ensureMembership(supabase, orgId, userId);
  } catch (membershipError) {
    context.log?.error?.('lesson-templates failed to verify membership', {
      message: membershipError?.message,
      orgId,
      userId,
    });
    return tracked500('failed_to_verify_membership', membershipError);
  }

  if (!role) {
    return respond(context, 403, { message: 'forbidden' });
  }

  const isAdmin = isAdminOrOffice(role);

  // The records of the entry match name what changed; the names of the people stay out of the log.
  const auditWaitingListMatch = async (saved, entryId) => {
    const details = { origin: 'api/lesson-templates', waiting_list_entry_id: entryId, lesson_template_id: saved.template_id };
    if (saved.student_reactivated) {
      await writeTenantAudit(context, supabase, {
        orgId,
        actorUserId: userId,
        eventType: 'student.reactivated_from_waiting_list_match',
        retentionCategory: TENANT_AUDIT_RETENTION.STANDARD,
        resourceType: 'client_profile',
        resourceId: saved.client_profile_id,
        details: { ...details, changed_fields: ['status', 'onboarding_status', 'metadata'] },
      });
    }
    await writeTenantAudit(context, supabase, {
      orgId,
      actorUserId: userId,
      eventType: 'waiting_list.entry.matched',
      retentionCategory: TENANT_AUDIT_RETENTION.STANDARD,
      resourceType: 'waiting_list_entry',
      resourceId: entryId,
      details: { ...details, changed_fields: ['status', 'metadata'] },
    });
  };

  if (method === 'GET') {
    const studentId = normalizeUuid(req?.query?.student_id || body?.student_id || body?.studentId);
    const listAll = normalizeString(req?.query?.all) === 'true';

    // Mode 1: List all templates (Template Manager grid view) — admin/office only
    if (listAll || !studentId) {
      if (!isAdmin) {
        return respond(context, 403, { message: 'forbidden' });
      }

      const showInactive = normalizeString(req?.query?.show_inactive) === 'true';
      const instructorId = normalizeUuid(req?.query?.instructor_id);

      const data = [];
      for (;;) {
        let query = withOrgScope(supabase, 'lesson_templates', orgId)
          .select(buildTemplateSelect())
          .order('id', { ascending: true })
          .range(data.length, data.length + PAGE_SIZE - 1);
        if (!showInactive) {
          query = query.eq('is_active', true);
        }
        if (instructorId) {
          query = query.eq('instructor_employee_id', instructorId);
        }

        const { data: page, error } = await query;
        if (error) {
          context.log?.error?.('lesson-templates failed to list all templates', { message: error.message });
          return tracked500('failed_to_load_lesson_templates', error);
        }
        data.push(...page);
        if (page.length < PAGE_SIZE) break;
      }

      const rows = await attachParticipantStatusToTemplateRecords(supabase, orgId, await attachPrimaryGuardiansToTemplateRecords(
        supabase,
        orgId,
        data.map(normalizeTemplateRecord),
        context,
      ), context);
      rows.sort(compareTemplatesByDayAndTime);

      return respond(context, 200, rows);
    }

    // Mode 2: Student-scoped (student detail page)
    // An instructor reads their own students only, also inside a group with other students.
    let visibleStudentIds = null;
    if (!isAdmin) {
      const { studentIds: ownStudentIds, error: scopeError } = await fetchStudentIdsForSignedInInstructor(supabase, userId, { orgId });
      if (scopeError) {
        context.log?.error?.('lesson-templates failed to load the students of the instructor', { message: scopeError.message, userId });
        return tracked500('failed_to_load_lesson_templates', scopeError);
      }
      visibleStudentIds = new Set(ownStudentIds);
      if (!visibleStudentIds.has(studentId)) {
        return respond(context, 403, { message: 'student_not_assigned_to_user' });
      }
    }

    // Resolve template IDs for this student via lesson_template_participants
    const { data: studentParticipantRows, error: participantLookupError } = await withOrgScope(supabase, 'lesson_template_participants', orgId)
      .select('template_id')
      .eq('student_id', studentId)
      .or(`valid_until.is.null,valid_until.gte.${todayKey()}`);

    if (participantLookupError) {
      context.log?.error?.('lesson-templates failed to resolve student template ids', {
        message: participantLookupError.message,
        studentId,
      });
      return tracked500('failed_to_load_lesson_templates', participantLookupError);
    }

    const studentTemplateIds = (studentParticipantRows || []).map((row) => row.template_id).filter(Boolean);
    if (studentTemplateIds.length === 0) {
      return respond(context, 200, []);
    }

    const { data, error } = await selectInChunks(
      () => withOrgScope(supabase, 'lesson_templates', orgId)
        .select(buildTemplateSelect())
        .order('is_active', { ascending: false })
        .order('valid_from', { ascending: false })
        .order('created_at', { ascending: false }),
      'id',
      studentTemplateIds,
    );

    if (error) {
      context.log?.error?.('lesson-templates failed to load templates', { message: error.message, studentId });
      return tracked500('failed_to_load_lesson_templates', error);
    }

    const rows = await attachParticipantStatusToTemplateRecords(supabase, orgId, await attachPrimaryGuardiansToTemplateRecords(
      supabase,
      orgId,
      data.map(normalizeTemplateRecord).map((template) => (visibleStudentIds
        ? {
            ...withoutTemplateMoney(template),
            student_id: visibleStudentIds.has(template.student_id) ? template.student_id : null,
            participants: template.participants.filter((participant) => visibleStudentIds.has(participant.student_id)),
          }
        : template)),
      context,
    ), context);
    return respond(context, 200, rows);
  }

  if (!isAdmin) {
    return respond(context, 403, { message: 'forbidden' });
  }

  if (method === 'POST') {
    // student_ids[] is the new multi-student API; student_id (singular) is
    // the legacy single-student path still used by the waiting-list flow.
    const rawStudentIds = readStudentIds(body?.student_ids);
    if (!rawStudentIds) {
      return respond(context, 400, { message: 'invalid_student_id' });
    }
    const singleStudentId = normalizeUuid(body?.student_id || body?.studentId);
    const clientProfileIdFromBody = normalizeUuid(body?.client_profile_id || body?.clientProfileId);
    const instructorEmployeeId = normalizeUuid(body?.instructor_employee_id || body?.instructorEmployeeId);
    const serviceId = normalizeUuid(body?.service_id || body?.serviceId);
    const waitingListEntryId = normalizeUuid(body?.waiting_list_entry_id || body?.waitingListEntryId);
    const dayOfWeek = normalizeDayOfWeek(body?.day_of_week ?? body?.dayOfWeek);
    const timeOfDay = normalizeTime(body?.time_of_day || body?.timeOfDay);
    const validFrom = normalizeString(body?.valid_from || body?.validFrom);
    const validUntil = normalizeString(body?.valid_until || body?.validUntil);

    // Resolve the canonical student list for this request.
    // Waiting-list / legacy paths may only supply a single student_id.
    const studentId = singleStudentId || (rawStudentIds.length === 1 ? rawStudentIds[0] : null);

    if (rawStudentIds.length === 0 && !studentId && !clientProfileIdFromBody && !waitingListEntryId) {
      return respond(context, 400, { message: 'invalid_student_id' });
    }

    if (!instructorEmployeeId) {
      return respond(context, 400, { message: 'invalid_instructor_id' });
    }

    if (!serviceId) {
      return respond(context, 400, { message: 'invalid_service_id' });
    }

    let selectedService = null;
    try {
      const serviceLookup = await loadServiceForTemplate(supabase, orgId, serviceId, { requireActive: true });
      selectedService = serviceLookup.service;
      if (!selectedService) {
        return respond(context, 400, { message: 'invalid_service_id' });
      }
    } catch (serviceLookupError) {
      context.log?.error?.('lesson-templates failed to validate service on create', {
        message: serviceLookupError.message,
        serviceId,
      });
      return tracked500('failed_to_create_lesson_template');
    }

    const durationMinutes = resolveServiceDurationMinutes(selectedService);

    if (dayOfWeek === null) {
      return respond(context, 400, { message: 'invalid_day_of_week' });
    }

    if (!timeOfDay) {
      return respond(context, 400, { message: 'invalid_time_of_day' });
    }

    if (durationMinutes <= 0) {
      return respond(context, 400, { message: 'invalid_service_duration' });
    }

    if (!validFrom || !isRecordDateKey(validFrom)) {
      return respond(context, 400, { message: 'invalid_valid_from' });
    }

    if (validUntil && !isRecordDateKey(validUntil)) {
      return respond(context, 400, { message: 'invalid_valid_until' });
    }

    if (validUntil && validUntil < validFrom) {
      return respond(context, 400, { message: 'invalid_valid_until' });
    }

    try {
      const availabilityResult = await validateInstructorServiceAvailability(supabase, orgId, {
        instructorEmployeeId,
        serviceId,
        dayOfWeek,
        timeOfDay,
        durationMinutes,
      });
      if (!availabilityResult.ok) {
        return respond(context, 409, { message: availabilityResult.code });
      }
    } catch (availabilityError) {
      context.log?.error?.('lesson-templates failed to validate instructor service availability on create', {
        message: availabilityError.message,
        instructorEmployeeId,
        serviceId,
      });
      return tracked500('failed_to_create_lesson_template');
    }

    const createRateCheck = await checkTemplateInstructorRate(supabase, orgId, { instructorEmployeeId, serviceId, validFrom }, context);
    if (createRateCheck?.error) return tracked500(createRateCheck.body.message, createRateCheck.error);
    if (createRateCheck) return respond(context, 422, createRateCheck.body);

    // Everything up to the save only reads: a refusal or a question to the user leaves no trace.
    // A client who is not a student yet becomes one inside the save.
    const allStudentIds = rawStudentIds.length > 0 ? rawStudentIds : (studentId ? [studentId] : []);
    let clientProfileIdByStudent;
    try {
      clientProfileIdByStudent = await loadClientProfileIdByStudent(supabase, orgId, allStudentIds);
      if (clientProfileIdFromBody && !(await rowExistsInOrg(supabase, 'client_profiles', orgId, clientProfileIdFromBody))) {
        return respond(context, 400, { message: 'invalid_student_id' });
      }
    } catch (studentLookupError) {
      return tracked500('failed_to_create_lesson_template', studentLookupError);
    }
    if (allStudentIds.some((id) => !clientProfileIdByStudent.has(id))) {
      return respond(context, 400, { message: 'invalid_student_id' });
    }

    let resolvedClientProfileId = clientProfileIdFromBody;
    if (waitingListEntryId) {
      const { data: waitingListEntry, error: waitingListError } = await withOrgScope(supabase, 'waiting_list_entries', orgId)
        .select('id, client_profile_id, student_id, desired_service_id, status')
        .eq('id', waitingListEntryId)
        .maybeSingle();

      if (waitingListError) {
        context.log?.error?.('lesson-templates failed to load waiting-list entry for create', {
          message: waitingListError.message,
          waitingListEntryId,
        });
        return tracked500('failed_to_create_lesson_template', waitingListError);
      }

      if (!waitingListEntry) {
        return respond(context, 404, { message: 'waiting_list_entry_not_found' });
      }

      if (!['new', 'open'].includes(normalizeString(waitingListEntry.status).toLowerCase())) {
        return respond(context, 409, { message: 'waiting_list_entry_not_open' });
      }

      if (studentId && waitingListEntry.student_id && waitingListEntry.student_id !== studentId) {
        return respond(context, 400, { message: 'waiting_list_student_mismatch' });
      }

      if (waitingListEntry.desired_service_id !== serviceId) {
        return respond(context, 400, { message: 'waiting_list_service_mismatch' });
      }

      if (allStudentIds.length === 0 && waitingListEntry.student_id) {
        allStudentIds.push(waitingListEntry.student_id);
        clientProfileIdByStudent.set(waitingListEntry.student_id, waitingListEntry.client_profile_id);
      }
      resolvedClientProfileId = waitingListEntry.client_profile_id;
    }

    if (allStudentIds.length === 0 && !resolvedClientProfileId) {
      return respond(context, 400, { message: 'invalid_student_id' });
    }

    const { conflict: studentConflict, error: conflictCheckError } = await findStudentTemplateConflicts(supabase, orgId, {
      studentIds: allStudentIds,
      instructorEmployeeId,
      dayOfWeek,
      timeOfDay,
      validFrom,
      validUntil,
    });

    if (conflictCheckError) {
      context.log?.error?.('lesson-templates failed to check duplicate conflict', {
        message: conflictCheckError.message,
        studentIds: allStudentIds,
      });
      return tracked500('failed_to_create_lesson_template');
    }

    if (studentConflict) {
      return respond(context, 409, {
        message: 'duplicate_template_conflict',
        conflicting_template_id: studentConflict.template_id,
        conflicting_student_id: studentConflict.student_id,
      });
    }

    const { conflict: instructorSlotConflict, error: instructorSlotConflictError } = await findInstructorSlotConflict(supabase, orgId, {
      instructorEmployeeId,
      dayOfWeek,
      timeOfDay,
      durationMinutes,
      validFrom,
      validUntil,
    });

    if (instructorSlotConflictError) {
      context.log?.error?.('lesson-templates failed to check instructor slot conflict on create', {
        message: instructorSlotConflictError.message,
        instructorEmployeeId,
        serviceId,
      });
      return tracked500('failed_to_create_lesson_template');
    }

    if (instructorSlotConflict) {
      return respond(context, 409, {
        message: instructorSlotConflict.code,
        conflicting_template_ids: (instructorSlotConflict.templates || []).map((template) => template.id).filter(Boolean),
      });
    }

    // Required-form compliance check
    const requiredForms = Array.isArray(selectedService?.required_forms) ? selectedService.required_forms : [];
    const enrolled = allStudentIds.length > 0
      ? allStudentIds.map((sid) => ({ studentId: sid, clientProfileId: clientProfileIdByStudent.get(sid) }))
      : [{ studentId: null, clientProfileId: resolvedClientProfileId }];
    if (requiredForms.length > 0) {
      const acknowledgeWarnings = Boolean(body?.acknowledge_required_form_warnings);
      try {
        const requiredFormIds = Array.from(new Set(requiredForms
          .map((rf) => normalizeUuid(rf?.form_id))
          .filter(Boolean)));
        const clientProfileIds = enrolled.map((entry) => entry.clientProfileId);
        const submittedRequiredFormKeys = await loadRequiredFormSubmissionKeysForEnrollment(supabase, orgId, {
          clientProfileIds,
          formIds: requiredFormIds,
          serviceId,
        });
        const hardBlocks = [];
        const warnings = [];
        for (const { studentId: sid, clientProfileId: cpId } of enrolled) {
          if (!cpId) continue;
          for (const rf of requiredForms) {
            const requiredFormId = normalizeUuid(rf?.form_id);
            if (!requiredFormId) continue;
            const submitted = submittedRequiredFormKeys.has(`${cpId}:${requiredFormId}`);
            if (!submitted) {
              const entry = {
                student_id: sid,
                client_profile_id: cpId,
                form_id: requiredFormId,
                label: rf.label || 'טופס חובה',
              };
              if (rf.enforcement === 'block') {
                hardBlocks.push(entry);
              } else {
                warnings.push(entry);
              }
            }
          }
        }
        if (hardBlocks.length > 0) {
          return respond(context, 409, {
            message: 'required_form_missing',
            hard_blocks: hardBlocks,
            warnings,
          });
        }
        if (warnings.length > 0 && !acknowledgeWarnings) {
          return respond(context, 200, { required_form_warnings: warnings });
        }
      } catch (complianceError) {
        // Non-blocking: log and proceed (compliance check failure should not block enrollment)
        context.log?.warn?.('lesson-templates failed required-form compliance check, proceeding', {
          message: complianceError?.message,
          serviceId,
          studentIds: allStudentIds,
        });
      }
    }

    let saved;
    try {
      saved = await saveLessonTemplate(supabase, orgId, {
        template: {
          instructor_employee_id: instructorEmployeeId,
          service_id: serviceId,
          day_of_week: dayOfWeek,
          time_of_day: timeOfDay,
          duration_minutes: durationMinutes,
          valid_from: validFrom,
          valid_until: validUntil || null,
        },
        addStudentIds: allStudentIds,
        enrollment: waitingListEntryId || allStudentIds.length === 0
          ? { waiting_list_entry_id: waitingListEntryId || null, client_profile_id: resolvedClientProfileId || null }
          : null,
        actorUserId: userId,
      });
    } catch (saveError) {
      if (respondSaveRefusal(context, saveError)) return undefined;
      context.log?.error?.('lesson-templates failed to create template', { message: saveError?.message, waitingListEntryId });
      return tracked500('failed_to_create_lesson_template', saveError);
    }

    if (waitingListEntryId) await auditWaitingListMatch(saved, waitingListEntryId);

    const { data, error: createdLoadError } = await withOrgScope(supabase, 'lesson_templates', orgId)
      .select(buildTemplateSelect())
      .eq('id', saved.template_id)
      .single();
    if (createdLoadError) {
      return tracked500('failed_to_load_lesson_templates', createdLoadError);
    }

    try {
      await logAuditEvent(supabase, {
        orgId,
        userId,
        userEmail,
        userRole: role,
        actionType: AUDIT_ACTIONS.TEMPLATE_CREATED,
        actionCategory: AUDIT_CATEGORIES.CALENDAR,
        resourceType: 'lesson_template',
        resourceId: data.id,
        details: {
          student_id: data.student_id,
          instructor_employee_id: data.instructor_employee_id,
          service_id: data.service_id,
          day_of_week: data.day_of_week,
          time_of_day: data.time_of_day,
          valid_from: data.valid_from,
          valid_until: data.valid_until,
          duration_minutes: data.duration_minutes,
          waiting_list_entry_id: waitingListEntryId || null,
        },
      });
    } catch (auditError) {
      context.log?.error?.('lesson-templates failed to write audit event (create)', {
        message: auditError?.message,
        templateId: data?.id,
      });
    }

    return respond(context, 201, {
      ...normalizeTemplateRecord(data),
      waiting_list_match: waitingListEntryId
        ? {
            waiting_list_entry_id: waitingListEntryId,
            student_created: saved.student_created,
            student_reactivated: saved.student_reactivated,
          }
        : null,
    });
  }

  // The answer to 'future_lessons_choice_required': what to do with the generated lessons.
  const futureLessons = normalizeString(body?.future_lessons) || null;
  if (futureLessons && !['keep', 'apply'].includes(futureLessons)) {
    return respond(context, 400, { message: 'invalid_future_lessons' });
  }

  if (method === 'PUT') {
    const templateId = normalizeUuid(
      context?.bindingData?.templateId || body?.template_id || body?.templateId,
    );
    if (!templateId) {
      return respond(context, 400, { message: 'invalid_template_id' });
    }

    const { data: existingTemplate, error: existingTemplateError } = await withOrgScope(supabase, 'lesson_templates', orgId)
      .select('id, student_id, instructor_employee_id, service_id, day_of_week, time_of_day, duration_minutes, valid_from, valid_until, is_active')
      .eq('id', templateId)
      .maybeSingle();

    if (existingTemplateError) {
      context.log?.error?.('lesson-templates failed to load existing template for update', {
        message: existingTemplateError.message,
        templateId,
      });
      return tracked500('failed_to_update_lesson_template');
    }

    if (!existingTemplate) {
      return respond(context, 404, { message: 'lesson_template_not_found' });
    }

    const updates = {};

    // --- Participant management (add / remove students) ---
    const addStudentIds = readStudentIds(body?.add_student_ids);
    const removeStudentIds = readStudentIds(body?.remove_student_ids);
    if (!addStudentIds || !removeStudentIds) {
      return respond(context, 400, { message: 'invalid_student_id' });
    }
    try {
      const known = await loadClientProfileIdByStudent(supabase, orgId, addStudentIds);
      if (addStudentIds.some((id) => !known.has(id))) {
        return respond(context, 400, { message: 'invalid_student_id' });
      }
    } catch (studentLookupError) {
      return tracked500('failed_to_update_lesson_template', studentLookupError);
    }
    const waitingListEntryId = normalizeUuid(body?.waiting_list_entry_id || body?.waitingListEntryId);

    if (Object.prototype.hasOwnProperty.call(body, 'instructor_employee_id') || Object.prototype.hasOwnProperty.call(body, 'instructorEmployeeId')) {
      const instructorEmployeeId = normalizeUuid(body?.instructor_employee_id || body?.instructorEmployeeId);
      if (!instructorEmployeeId) {
        return respond(context, 400, { message: 'invalid_instructor_id' });
      }
      updates.instructor_employee_id = instructorEmployeeId;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'service_id') || Object.prototype.hasOwnProperty.call(body, 'serviceId')) {
      const serviceId = normalizeUuid(body?.service_id || body?.serviceId);
      if (!serviceId) {
        return respond(context, 400, { message: 'invalid_service_id' });
      }

      try {
        const serviceLookup = await loadServiceForTemplate(supabase, orgId, serviceId, { requireActive: true });
        if (!serviceLookup.service) {
          return respond(context, 400, { message: 'invalid_service_id' });
        }
      } catch (serviceLookupError) {
        context.log?.error?.('lesson-templates failed to validate service on update', {
          message: serviceLookupError.message,
          serviceId,
          templateId,
        });
        return tracked500('failed_to_update_lesson_template');
      }
      updates.service_id = serviceId;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'day_of_week') || Object.prototype.hasOwnProperty.call(body, 'dayOfWeek')) {
      const dayOfWeek = normalizeDayOfWeek(body?.day_of_week ?? body?.dayOfWeek);
      if (dayOfWeek === null) {
        return respond(context, 400, { message: 'invalid_day_of_week' });
      }
      updates.day_of_week = dayOfWeek;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'time_of_day') || Object.prototype.hasOwnProperty.call(body, 'timeOfDay')) {
      const timeOfDay = normalizeTime(body?.time_of_day || body?.timeOfDay);
      if (!timeOfDay) {
        return respond(context, 400, { message: 'invalid_time_of_day' });
      }
      updates.time_of_day = timeOfDay;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'valid_from') || Object.prototype.hasOwnProperty.call(body, 'validFrom')) {
      const validFrom = normalizeString(body?.valid_from || body?.validFrom);
      if (!validFrom || !isRecordDateKey(validFrom)) {
        return respond(context, 400, { message: 'invalid_valid_from' });
      }
      updates.valid_from = validFrom;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'valid_until') || Object.prototype.hasOwnProperty.call(body, 'validUntil')) {
      const validUntil = normalizeString(body?.valid_until || body?.validUntil);
      if (validUntil && !isRecordDateKey(validUntil)) {
        return respond(context, 400, { message: 'invalid_valid_until' });
      }
      updates.valid_until = validUntil || null;
    }

    if (Object.prototype.hasOwnProperty.call(body, 'is_active') || Object.prototype.hasOwnProperty.call(body, 'isActive')) {
      updates.is_active = Boolean(body?.is_active ?? body?.isActive);
    }

    const hasScheduleUpdates = Object.keys(updates).length > 0;
    const hasParticipantUpdates = addStudentIds.length > 0 || removeStudentIds.length > 0;

    if (!hasScheduleUpdates && !hasParticipantUpdates && !waitingListEntryId) {
      return respond(context, 400, { message: 'missing_updates' });
    }

    // A new instructor, service or start date (or switching the template back on) is a person's
    // choice of who teaches what from when, so it must pay. Adding or removing riders is not.
    if (templateUpdateNeedsRateCheck(existingTemplate, updates)) {
      const updateRateCheck = await checkTemplateInstructorRate(supabase, orgId, {
        instructorEmployeeId: updates.instructor_employee_id ?? existingTemplate.instructor_employee_id,
        serviceId: updates.service_id ?? existingTemplate.service_id,
        validFrom: updates.valid_from ?? existingTemplate.valid_from,
      }, context);
      if (updateRateCheck?.error) return tracked500(updateRateCheck.body.message, updateRateCheck.error);
      if (updateRateCheck) return respond(context, 422, updateRateCheck.body);
    }

    // A waiting-list entry assigned to this template. Its student joins inside the save.
    const activeStudentIds = [...addStudentIds];
    if (waitingListEntryId) {
      const { data: waitingEntry, error: waitingLoadError } = await withOrgScope(supabase, 'waiting_list_entries', orgId)
        .select('id, student_id, client_profile_id, status')
        .eq('id', waitingListEntryId)
        .maybeSingle();

      if (waitingLoadError) {
        context.log?.error?.('lesson-templates failed to load waiting-list entry for capacity assign', {
          message: waitingLoadError.message,
          waitingListEntryId,
          templateId,
        });
        return tracked500('failed_to_link_waiting_list_entry', waitingLoadError);
      }

      if (!waitingEntry) {
        return respond(context, 404, { message: 'waiting_list_entry_not_found' });
      }

      if (!['new', 'open'].includes(String(waitingEntry.status).toLowerCase())) {
        return respond(context, 409, { message: 'waiting_list_entry_not_open' });
      }

      if (addStudentIds.length === 0) {
        if (waitingEntry.student_id) {
          activeStudentIds.push(waitingEntry.student_id);
        } else if (!waitingEntry.client_profile_id) {
          return respond(context, 400, { message: 'waiting_list_entry_has_no_student' });
        }
      }
    }

    const effectiveServiceId = updates.service_id ?? existingTemplate.service_id;
    let effectiveService = null;
    try {
      const serviceLookup = await loadServiceForTemplate(supabase, orgId, effectiveServiceId, {
        requireActive: Object.prototype.hasOwnProperty.call(updates, 'service_id'),
      });
      effectiveService = serviceLookup.service;
      if (!effectiveService) {
        return respond(context, 400, { message: 'invalid_service_id' });
      }
    } catch (serviceLookupError) {
      context.log?.error?.('lesson-templates failed to load effective service on update', {
        message: serviceLookupError.message,
        serviceId: effectiveServiceId,
        templateId,
      });
      return tracked500('failed_to_update_lesson_template');
    }

    const effectiveDurationMinutes = resolveServiceDurationMinutes(effectiveService);
    if (effectiveDurationMinutes <= 0) {
      return respond(context, 400, { message: 'invalid_service_duration' });
    }
    if (Number(existingTemplate.duration_minutes) !== effectiveDurationMinutes) {
      updates.duration_minutes = effectiveDurationMinutes;
    }

    const nextTemplateState = {
      student_id: updates.student_id ?? existingTemplate.student_id,
      instructor_employee_id: updates.instructor_employee_id ?? existingTemplate.instructor_employee_id,
      service_id: effectiveServiceId,
      duration_minutes: effectiveDurationMinutes,
      day_of_week: updates.day_of_week ?? existingTemplate.day_of_week,
      time_of_day: updates.time_of_day ?? existingTemplate.time_of_day,
      valid_from: updates.valid_from ?? existingTemplate.valid_from,
      valid_until: Object.prototype.hasOwnProperty.call(updates, 'valid_until')
        ? updates.valid_until
        : existingTemplate.valid_until,
      is_active: Object.prototype.hasOwnProperty.call(updates, 'is_active')
        ? updates.is_active
        : existingTemplate.is_active,
    };

    if (nextTemplateState.valid_until && nextTemplateState.valid_until < nextTemplateState.valid_from) {
      return respond(context, 400, { message: 'invalid_valid_until' });
    }

    try {
      const availabilityResult = await validateInstructorServiceAvailability(supabase, orgId, {
        instructorEmployeeId: nextTemplateState.instructor_employee_id,
        serviceId: nextTemplateState.service_id,
        dayOfWeek: nextTemplateState.day_of_week,
        timeOfDay: nextTemplateState.time_of_day,
        durationMinutes: nextTemplateState.duration_minutes,
      });
      if (!availabilityResult.ok) {
        return respond(context, 409, { message: availabilityResult.code });
      }
    } catch (availabilityError) {
      context.log?.error?.('lesson-templates failed to validate instructor service availability on update', {
        message: availabilityError.message,
        templateId,
      });
      return tracked500('failed_to_update_lesson_template');
    }

    const isReactivating = !existingTemplate.is_active && nextTemplateState.is_active;
    if (isReactivating) {
      const hasValidFromUpdate = Object.prototype.hasOwnProperty.call(updates, 'valid_from');
      const hasValidUntilUpdate = Object.prototype.hasOwnProperty.call(updates, 'valid_until');
      const rangeChanged = (
        (hasValidFromUpdate && updates.valid_from !== existingTemplate.valid_from)
        || (hasValidUntilUpdate && updates.valid_until !== existingTemplate.valid_until)
      );

      // Prevent accidental re-activation with stale dates.
      if (!hasValidFromUpdate || !rangeChanged) {
        return respond(context, 400, { message: 'reactivation_requires_new_valid_range' });
      }
    }

    if (nextTemplateState.is_active) {
      // Collect all students currently in this template plus any being added.
      const { data: existingParticipants, error: participantsError } = await withOrgScope(supabase, 'lesson_template_participants', orgId)
        .select('student_id')
        .eq('template_id', templateId)
        .or(`valid_until.is.null,valid_until.gte.${todayKey()}`);
      if (participantsError) {
        return tracked500('failed_to_update_lesson_template', participantsError);
      }

      const existingStudentIds = (existingParticipants || []).map((p) => p.student_id);
      const allActiveStudentIds = Array.from(new Set([
        ...existingStudentIds,
        ...activeStudentIds,
      ])).filter((sid) => !removeStudentIds.includes(sid));

      if (allActiveStudentIds.length > 0) {
        const { conflict: studentConflict, error: conflictCheckError } = await findStudentTemplateConflicts(supabase, orgId, {
          studentIds: allActiveStudentIds,
          instructorEmployeeId: nextTemplateState.instructor_employee_id,
          dayOfWeek: nextTemplateState.day_of_week,
          timeOfDay: nextTemplateState.time_of_day,
          validFrom: nextTemplateState.valid_from,
          validUntil: nextTemplateState.valid_until,
          excludeTemplateId: templateId,
        });

        if (conflictCheckError) {
          context.log?.error?.('lesson-templates failed to check duplicate conflict on update', {
            message: conflictCheckError.message,
            templateId,
          });
          return tracked500('failed_to_update_lesson_template');
        }

        if (studentConflict) {
          return respond(context, 409, {
            message: 'duplicate_template_conflict',
            conflicting_template_id: studentConflict.template_id,
            conflicting_student_id: studentConflict.student_id,
          });
        }
      }

      const { conflict: instructorSlotConflict, error: instructorSlotConflictError } = await findInstructorSlotConflict(supabase, orgId, {
        instructorEmployeeId: nextTemplateState.instructor_employee_id,
        dayOfWeek: nextTemplateState.day_of_week,
        timeOfDay: nextTemplateState.time_of_day,
        durationMinutes: nextTemplateState.duration_minutes,
        validFrom: nextTemplateState.valid_from,
        validUntil: nextTemplateState.valid_until,
        excludeTemplateId: templateId,
      });

      if (instructorSlotConflictError) {
        context.log?.error?.('lesson-templates failed to check instructor slot conflict on update', {
          message: instructorSlotConflictError.message,
          templateId,
        });
        return tracked500('failed_to_update_lesson_template');
      }

      if (instructorSlotConflict) {
        return respond(context, 409, {
          message: instructorSlotConflict.code,
          conflicting_template_ids: (instructorSlotConflict.templates || []).map((template) => template.id).filter(Boolean),
        });
      }
    }

    let saved;
    try {
      saved = await saveLessonTemplate(supabase, orgId, {
        templateId,
        template: hasScheduleUpdates ? updates : null,
        addStudentIds,
        removeStudentIds,
        enrollment: waitingListEntryId ? { waiting_list_entry_id: waitingListEntryId } : null,
        futureLessons,
        actorUserId: userId,
      });
    } catch (saveError) {
      if (respondSaveRefusal(context, saveError)) return undefined;
      context.log?.error?.('lesson-templates failed to update template', { message: saveError?.message, templateId });
      return tracked500('failed_to_update_lesson_template', saveError);
    }
    if (saved.choice_required) return respondFutureLessonsChoice(context, saved);

    if (waitingListEntryId) await auditWaitingListMatch(saved, waitingListEntryId);

    const { data, error: updatedLoadError } = await withOrgScope(supabase, 'lesson_templates', orgId)
      .select(buildTemplateSelect())
      .eq('id', templateId)
      .maybeSingle();
    if (updatedLoadError) {
      return tracked500('failed_to_load_lesson_templates', updatedLoadError);
    }
    if (!data) {
      return respond(context, 404, { message: 'lesson_template_not_found' });
    }

    const actionType = !existingTemplate.is_active && data.is_active
      ? AUDIT_ACTIONS.TEMPLATE_REACTIVATED
      : existingTemplate.is_active && !data.is_active
        ? AUDIT_ACTIONS.TEMPLATE_DEACTIVATED
        : AUDIT_ACTIONS.TEMPLATE_UPDATED;

    try {
      await logAuditEvent(supabase, {
        orgId,
        userId,
        userEmail,
        userRole: role,
        actionType,
        actionCategory: AUDIT_CATEGORIES.CALENDAR,
        resourceType: 'lesson_template',
        resourceId: data.id,
        details: {
          before: {
            student_id: existingTemplate.student_id,
            instructor_employee_id: existingTemplate.instructor_employee_id,
            day_of_week: existingTemplate.day_of_week,
            time_of_day: existingTemplate.time_of_day,
            valid_from: existingTemplate.valid_from,
            valid_until: existingTemplate.valid_until,
            is_active: existingTemplate.is_active,
          },
          updates,
          add_student_ids: addStudentIds,
          remove_student_ids: removeStudentIds,
          future_lessons: saved.future_lessons,
          after: {
            student_id: data.student_id,
            instructor_employee_id: data.instructor_employee_id,
            day_of_week: data.day_of_week,
            time_of_day: data.time_of_day,
            valid_from: data.valid_from,
            valid_until: data.valid_until,
            is_active: data.is_active,
          },
        },
      });
    } catch (auditError) {
      context.log?.error?.('lesson-templates failed to write audit event (update)', {
        message: auditError?.message,
        templateId: data?.id,
      });
    }

    return respond(context, 200, { ...normalizeTemplateRecord(data), future_lessons: saved.future_lessons });
  }

  if (method === 'DELETE') {
    const templateId = normalizeUuid(
      context?.bindingData?.templateId || body?.template_id || body?.templateId,
    );
    if (!templateId) {
      return respond(context, 400, { message: 'invalid_template_id' });
    }

    const today = todayKey();

    const { data: existingTemplate, error: loadTemplateError } = await withOrgScope(supabase, 'lesson_templates', orgId)
      .select('id, student_id, instructor_employee_id, day_of_week, time_of_day, valid_from, valid_until, is_active')
      .eq('id', templateId)
      .maybeSingle();

    if (loadTemplateError) {
      context.log?.error?.('lesson-templates failed to load template for deactivation', {
        message: loadTemplateError.message,
        templateId,
      });
      return tracked500('failed_to_deactivate_lesson_template');
    }

    if (!existingTemplate) {
      return respond(context, 404, { message: 'lesson_template_not_found' });
    }

    const safeValidUntil = computeSafeDeactivationUntil(existingTemplate, today);

    let saved;
    try {
      saved = await saveLessonTemplate(supabase, orgId, {
        templateId,
        template: { is_active: false, valid_until: safeValidUntil },
        futureLessons,
        actorUserId: userId,
      });
    } catch (saveError) {
      if (respondSaveRefusal(context, saveError)) return undefined;
      context.log?.error?.('lesson-templates failed to deactivate template', { message: saveError?.message, templateId });
      return tracked500('failed_to_deactivate_lesson_template', saveError);
    }
    if (saved.choice_required) return respondFutureLessonsChoice(context, saved);

    try {
      await logAuditEvent(supabase, {
        orgId,
        userId,
        userEmail,
        userRole: role,
        actionType: AUDIT_ACTIONS.TEMPLATE_DEACTIVATED,
        actionCategory: AUDIT_CATEGORIES.CALENDAR,
        resourceType: 'lesson_template',
        resourceId: templateId,
        details: {
          before: {
            valid_from: existingTemplate.valid_from,
            valid_until: existingTemplate.valid_until,
            is_active: existingTemplate.is_active,
          },
          after: {
            valid_from: existingTemplate.valid_from,
            valid_until: safeValidUntil,
            is_active: false,
          },
          future_lessons: saved.future_lessons,
          deactivated_on: today,
        },
      });
    } catch (auditError) {
      context.log?.error?.('lesson-templates failed to write audit event (deactivate)', {
        message: auditError?.message,
        templateId,
      });
    }

    return respond(context, 200, { message: 'template_deactivated', id: templateId, future_lessons: saved.future_lessons });
  }

  return respond(context, 405, { message: 'method_not_allowed' });
}
