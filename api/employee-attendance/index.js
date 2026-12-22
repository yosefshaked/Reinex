/* eslint-env node */
import { respondTrackedError } from '../_shared/error-events.js';
import { resolveBearerAuthorization } from '../_shared/http.js';
import { createSupabaseAdminClient, readSupabaseAdminConfig } from '../_shared/supabase-admin.js';
import { createActorClient } from '../_shared/history-actor.js';
import {
  ensureMembership,
  normalizeString,
  readEnv,
  respond,
  resolveOrgId,
  withOrgScope,
} from '../_shared/org-bff.js';
import { parseJsonBodyWithLimit } from '../_shared/validation.js';
import {
  ATTENDANCE_STATUSES,
  assertNoLeaveForAttendance,
  canManageEmployeeOps,
  fetchApprovedLeaveDays,
  fetchAttendanceRecords,
  isYmdDate,
  resolveEmployeeRecord,
} from '../_shared/employee-finance.js';
import { firstDayOfMonth, lastDayOfMonth, todayKey } from '../_shared/local-time.js';
import { loadCountedLessons, summarizeLessonsByDate } from '../_shared/pay-calculation.js';

const MAX_BODY_BYTES = 64 * 1024;
const RECORD_COLUMNS = 'id, employee_id, attendance_date, status, other_minutes, notes, source_type, created_by, updated_by, created_at, updated_at, metadata';
const SOURCE_TYPES = new Set(['manual', 'import']);

function normalizeWorkedMinutes(value) {
  if (value === undefined) {
    return { provided: false, valid: true, value: null };
  }
  if (value === null || value === '') {
    return { provided: true, valid: true, value: null };
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { provided: true, valid: false, value: null };
  }
  return { provided: true, valid: true, value: Math.round(parsed) };
}

function normalizeAttendanceStatus(value) {
  const normalized = normalizeString(value).toLowerCase();
  return ATTENDANCE_STATUSES.has(normalized) ? normalized : '';
}

export default async function (context, req) {
  const method = String(req.method || 'GET').toUpperCase();
  const env = readEnv(context);
  const adminConfig = readSupabaseAdminConfig(env);

  if (!adminConfig.supabaseUrl || !adminConfig.serviceRoleKey) {
    context.log?.error?.('employee-attendance missing Supabase admin credentials');
    return respondTrackedError(context, req, null, { status: 500, message: 'server_misconfigured' });
  }

  const authorization = resolveBearerAuthorization(req);
  if (!authorization?.token) {
    return respond(context, 401, { message: 'missing_bearer' });
  }

  const authClient = createSupabaseAdminClient(adminConfig);

  let authResult;
  try {
    authResult = await authClient.auth.getUser(authorization.token);
  } catch (error) {
    context.log?.error?.('employee-attendance failed to validate token', { message: error?.message });
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  if (authResult.error || !authResult.data?.user?.id) {
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  const userId = authResult.data.user.id;
  const supabase = createActorClient(adminConfig, { userId, requestId: context.invocationId });
  const body = method === 'GET'
    ? {}
    : parseJsonBodyWithLimit(req, MAX_BODY_BYTES, { mode: 'observe', context, endpoint: 'employee-attendance' });
  const orgId = resolveOrgId(req, body);

  if (!orgId) {
    return respond(context, 400, { message: 'invalid_org_id' });
  }

  let role;
  try {
    role = await ensureMembership(supabase, orgId, userId);
  } catch (membershipError) {
    context.log?.error?.('employee-attendance failed to verify membership', {
      message: membershipError?.message,
      orgId,
      userId,
    });
    return respondTrackedError(context, req, supabase, { status: 500, message: 'failed_to_verify_membership', error: membershipError, orgId, userId });
  }

  if (!role) {
    return respond(context, 403, { message: 'forbidden' });
  }



  const canManageAll = canManageEmployeeOps(role);

  if (method === 'GET') {
    const employeeId = normalizeString(req?.query?.employee_id);
    const startDate = normalizeString(req?.query?.start_date);
    const endDate = normalizeString(req?.query?.end_date);
    const defaultMonthDate = todayKey();
    const resolvedStart = isYmdDate(startDate) ? startDate : firstDayOfMonth(defaultMonthDate);
    const resolvedEnd = isYmdDate(endDate) ? endDate : lastDayOfMonth(resolvedStart);

    const employeeResult = await resolveEmployeeRecord(supabase, orgId, {
      employeeId,
      userId,
      canManageAll,
    });

    if (employeeResult.error) {
      if (employeeResult.error === 'missing_employee_id') return respond(context, 400, { message: 'missing_employee_id' });
      if (employeeResult.error === 'employee_not_found') return respond(context, 404, { message: 'employee_not_found' });
      if (employeeResult.error === 'forbidden') return respond(context, 403, { message: 'forbidden' });
      context.log?.error?.('employee-attendance failed to resolve employee', { employeeId, message: employeeResult.error.message });
      return respondTrackedError(context, req, supabase, { status: 500, message: 'failed_to_load_employee', error: employeeResult.error, orgId, userId });
    }

    const employee = employeeResult.employee;
    // Office hours come from the attendance records. Lesson time is not stored: it is read from
    // the calendar here, with the same rules the pay calculation uses.
    let records, leaveDays, lessons;
    try {
      [records, leaveDays, lessons] = await Promise.all([
        fetchAttendanceRecords(supabase, orgId, { employeeId: employee.id, startDate: resolvedStart, endDate: resolvedEnd }),
        fetchApprovedLeaveDays(supabase, orgId, { employeeId: employee.id, startDate: resolvedStart, endDate: resolvedEnd }),
        loadCountedLessons(supabase, orgId, { employeeId: employee.id, startDate: resolvedStart, endDate: resolvedEnd }),
      ]);
    } catch (loadError) {
      context.log?.error?.('employee-attendance failed to load the month', { employeeId: employee.id, message: loadError?.message });
      return respondTrackedError(context, req, supabase, { status: 500, message: 'failed_to_load_attendance', error: loadError, orgId, userId });
    }
    const lessonDays = Array.from(summarizeLessonsByDate(lessons).entries())
      .map(([date, day]) => ({
        date,
        lesson_minutes: day.lesson_minutes,
        lesson_count: day.lesson_count,
        unmarked_lesson_count: day.unmarked_lesson_count,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    return respond(context, 200, {
      employee_id: employee.id,
      start_date: resolvedStart,
      end_date: resolvedEnd,
      records,
      lesson_days: lessonDays,
      leave_days: leaveDays,
    });
  }

  if (!canManageAll) {
    return respond(context, 403, { message: 'forbidden' });
  }

  if (method === 'POST' || method === 'PUT') {
    const employeeId = normalizeString(body?.employee_id);
    const attendanceDate = normalizeString(body?.attendance_date);
    const status = normalizeAttendanceStatus(body?.status);
    const notes = normalizeString(body?.notes) || null;
    // The office enters work that is not a lesson. Lesson time is read from the calendar and paid
    // through the lesson, so it is never stored here.
    const otherMinutesResult = normalizeWorkedMinutes(body?.other_minutes);
    const requestedSourceType = normalizeString(body?.source_type).toLowerCase();

    if (!employeeId) {
      return respond(context, 400, { message: 'missing_employee_id' });
    }
    if (!isYmdDate(attendanceDate)) {
      return respond(context, 400, { message: 'invalid_attendance_date' });
    }
    if (!status) {
      return respond(context, 400, { message: 'invalid_status' });
    }
    if (!otherMinutesResult.valid) {
      return respond(context, 400, { message: 'invalid_other_minutes' });
    }

    // An employee of another organisation is not found here, before anything about them is read.
    const targetEmployee = await resolveEmployeeRecord(supabase, orgId, { employeeId, userId, canManageAll });
    if (targetEmployee.error === 'employee_not_found') {
      return respond(context, 404, { message: 'employee_not_found' });
    }
    if (targetEmployee.error) {
      context.log?.error?.('employee-attendance failed to resolve employee', { employeeId, message: targetEmployee.error?.message });
      return respondTrackedError(context, req, supabase, { status: 500, message: 'failed_to_load_employee', error: targetEmployee.error, orgId, userId });
    }

    const conflict = await assertNoLeaveForAttendance(supabase, orgId, {
      employeeId,
      date: attendanceDate,
      excludeEntryId: '',
    });

    if (conflict) {
      return respond(context, 409, conflict);
    }

    const payload = {
      employee_id: employeeId,
      attendance_date: attendanceDate,
      status,
      other_minutes: otherMinutesResult.value ?? 0,
      notes,
      source_type: SOURCE_TYPES.has(requestedSourceType) ? requestedSourceType : 'manual',
      updated_by: userId,
      updated_at: new Date().toISOString(),
    };

    if (method === 'POST') {
      payload.created_by = userId;
      payload.created_at = new Date().toISOString();
      const { data, error } = await withOrgScope(supabase, 'employee_attendance_records', orgId)
        .insert(payload)
        .select(RECORD_COLUMNS)
        .single();

      if (error) {
        if (error.code === '23505') {
          return respond(context, 409, { message: 'attendance_record_exists' });
        }
        context.log?.error?.('employee-attendance failed to create record', { message: error.message });
        return respondTrackedError(context, req, supabase, { status: 500, message: 'failed_to_create_attendance_record', error, orgId, userId });
      }

      return respond(context, 201, data);
    }

    const recordId = normalizeString(body?.id);
    let query = withOrgScope(supabase, 'employee_attendance_records', orgId)
      .update(payload)
      .eq('employee_id', employeeId)
      .eq('attendance_date', attendanceDate);

    if (recordId) {
      query = query.eq('id', recordId);
    }

    const { data, error } = await query
      .select(RECORD_COLUMNS)
      .maybeSingle();

    if (error) {
      context.log?.error?.('employee-attendance failed to update record', { message: error.message });
      return respondTrackedError(context, req, supabase, { status: 500, message: 'failed_to_update_attendance_record', error, orgId, userId });
    }
    if (!data) {
      return respond(context, 404, { message: 'attendance_record_not_found' });
    }

    return respond(context, 200, data);
  }

  if (method === 'DELETE') {
    const recordId = normalizeString(body?.id);
    const employeeId = normalizeString(body?.employee_id);
    const attendanceDate = normalizeString(body?.attendance_date);

    if (!recordId && !(employeeId && isYmdDate(attendanceDate))) {
      return respond(context, 400, { message: 'missing_delete_target' });
    }

    let query = withOrgScope(supabase, 'employee_attendance_records', orgId).delete();
    if (recordId) {
      query = query.eq('id', recordId);
    } else {
      query = query.eq('employee_id', employeeId).eq('attendance_date', attendanceDate);
    }

    const { data, error } = await query.select('id').maybeSingle();
    if (error) {
      context.log?.error?.('employee-attendance failed to delete record', { message: error.message });
      return respondTrackedError(context, req, supabase, { status: 500, message: 'failed_to_delete_attendance_record', error, orgId, userId });
    }
    if (!data) {
      return respond(context, 404, { message: 'attendance_record_not_found' });
    }

    return respond(context, 200, { id: data.id, deleted: true });
  }

  return respond(context, 405, { message: 'method_not_allowed' });
}
