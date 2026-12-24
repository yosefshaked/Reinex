/* eslint-env node */
import { resolveBearerAuthorization } from '../_shared/http.js';
import { createSupabaseAdminClient, readSupabaseAdminConfig } from '../_shared/supabase-admin.js';
import { parseStudentSearchQuery } from '../_shared/student-search.js';
import {
  ensureMembership,
  isAdminOrOffice,
  normalizeString,
  parseRequestBody,
  readEnv,
  respond,
  resolveOrgId,
  withOrgScope,
} from '../_shared/org-bff.js';
import { resolveActorInstructorId } from '../_shared/calendar-editing.js';
import { selectInChunks } from '../_shared/query-chunks.js';
import { withEmbeddedStatusToday } from '../_shared/client-status.js';
import {
  buildRosterRpcParams,
  buildStudentSearchResults,
  loadStudentsRoster,
  readInstructorsCanViewInactiveStudents,
  resolveSearchRosterStatus,
} from '../_shared/students-roster.js';
import { attachErrorTracking, respondTracked, respondTrackedError } from '../_shared/error-events.js';

function respondStudentsSearchError(context, status, message, error, metadata = {}) {
  return respondTracked(context, status, { message }, undefined, {
    error,
    metadata,
  });
}

export default async function (context, req) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'GET') {
    return respond(context, 405, { message: 'method_not_allowed' }, { Allow: 'GET' });
  }

  const env = readEnv(context);
  const adminConfig = readSupabaseAdminConfig(env);

  if (!adminConfig.supabaseUrl || !adminConfig.serviceRoleKey) {
    context.log?.error?.('students-search missing Supabase admin credentials');
    return respondTrackedError(context, req, null, { status: 500, message: 'server_misconfigured' });
  }

  const authorization = resolveBearerAuthorization(req);
  if (!authorization?.token) {
    context.log?.warn?.('students-search missing bearer token');
    return respond(context, 401, { message: 'missing_bearer' });
  }

  const supabase = createSupabaseAdminClient(adminConfig, {
    global: { headers: { 'Cache-Control': 'no-store' } },
  });

  let authResult;
  try {
    authResult = await supabase.auth.getUser(authorization.token);
  } catch (error) {
    context.log?.error?.('students-search failed to validate token', { message: error?.message });
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  if (authResult.error || !authResult.data?.user?.id) {
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  const userId = authResult.data.user.id;
  const body = parseRequestBody(null);
  const orgId = resolveOrgId(req, body);

  if (!orgId) {
    return respond(context, 400, { message: 'invalid_org_id' });
  }

  attachErrorTracking(context, req, supabase, {
    orgId,
    userId,
    metadata: { endpoint: 'students-search' },
  });

  let role;
  try {
    role = await ensureMembership(supabase, orgId, userId);
  } catch (membershipError) {
    context.log?.error?.('students-search failed to verify membership', {
      message: membershipError?.message,
      orgId,
      userId,
    });
    return respondStudentsSearchError(context, 500, 'failed_to_verify_membership', membershipError, {
      action: 'verify_membership',
    });
  }

  if (!role) {
    context.log?.error?.('students-search failed to verify membership', {
      message: 'no_membership_role_found',
      orgId,
      userId,
    });
    return respond(context, 403, { message: 'forbidden' });
  }

  const query = normalizeString(req?.query?.query || req?.query?.q || '');
  if (!query || query.length < 2) {
    return respond(context, 200, []);
  }
  const searchSpec = parseStudentSearchQuery(query);

  // A search made only of characters the search ignores (%, _ and commas) matches nobody.
  if (!searchSpec.primaryTerm) {
    return respond(context, 200, []);
  }

  // Managers (admin, owner, office) search every student. An instructor searches the students of
  // their own active templates; the templates name the employee row, not the user.
  let instructorEmployeeId = null;
  if (!isAdminOrOffice(role)) {
    const { instructorId, error: instructorError } = await resolveActorInstructorId(supabase, orgId, userId);
    if (instructorError) {
      context.log?.error?.('students-search failed to resolve the signed-in instructor', {
        message: instructorError.message,
        orgId,
        userId,
      });
      return respondStudentsSearchError(context, 500, 'failed_to_search_students', instructorError, {
        action: 'resolve_signed_in_instructor',
      });
    }
    if (!instructorId) {
      return respond(context, 200, []);
    }
    instructorEmployeeId = instructorId;
  }

  // Inactive students: the same rule as the roster list. Managers find every student; an
  // instructor finds inactive students of their own templates only when the organisation allows it.
  let instructorsCanViewInactive = false;
  if (!isAdminOrOffice(role)) {
    const { value, error: settingsError } = await readInstructorsCanViewInactiveStudents(supabase, orgId);
    if (settingsError) {
      context.log?.warn?.('students-search failed to read inactive visibility setting', {
        message: settingsError?.message,
        orgId,
      });
    }
    instructorsCanViewInactive = value;
  }

  // The matches, by name, in Postgres (no id list in the request URL): at most 25 candidates, as before.
  const { rows: rosterRows, error: rosterError } = await loadStudentsRoster(supabase, buildRosterRpcParams({
    orgId,
    status: resolveSearchRosterStatus({ canManageRoster: isAdminOrOffice(role), instructorsCanViewInactive }),
    search: searchSpec,
    instructorEmployeeId,
    sort: 'name',
    paginated: true,
    limit: 25,
    offset: 0,
  }));

  if (rosterError) {
    context.log?.error?.('students-search failed to search the roster', { message: rosterError.message, orgId });
    return respondStudentsSearchError(context, 500, 'failed_to_search_students', rosterError, {
      action: 'search_students_roster',
      query_length: query.length,
    });
  }

  if (!rosterRows.length) {
    return respond(context, 200, []);
  }

  const { data: rosterData, error } = await selectInChunks(
    () => withOrgScope(supabase, 'students', orgId)
      .select(`
        id,
        client_profile_id,
        client_profile:client_profiles(
          id,
          first_name,
          middle_name,
          last_name,
          identity_number,
          phone,
          email,
          privacy_status
        )
      `),
    'id',
    rosterRows.map((row) => row.student_id),
  );

  if (error) {
    context.log?.error?.('students-search failed to query roster', { message: error.message, orgId });
    return respondStudentsSearchError(context, 500, 'failed_to_search_students', error, {
      action: 'load_search_roster',
      matching_student_count: rosterRows.length,
    });
  }

  // Masked (an anonymized profile's identity number, phone and email are hidden), in the roster's
  // order (by name, Hebrew collation); the first 8, as before. The search terms were already
  // applied in list_students_roster, on the masked text.
  let annotatedRows;
  try {
    annotatedRows = await withEmbeddedStatusToday(supabase, orgId, rosterData);
  } catch (statusError) {
    return respondStudentsSearchError(context, 500, 'failed_to_search_students', statusError, {
      action: 'load_search_status',
      matching_student_count: rosterRows.length,
    });
  }
  const results = buildStudentSearchResults(rosterRows, annotatedRows);
  return respond(context, 200, results.slice(0, 8));
}
