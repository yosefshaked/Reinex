// The students roster: filter, sort and page in Postgres (public.list_students_roster), so the API
// never builds an org-wide id list in a request URL. The function and its rules are in
// database/setup-sql.js ("Students roster"); docs/project-rules/40-students-and-clients.md describes
// the endpoint.

import { withOrgScope } from './org-bff.js';
import { maskIfAnonymized } from './client-profiles.js';

export const ROSTER_STATUSES = Object.freeze(['active', 'inactive', 'all']);
export const ROSTER_SORTS = Object.freeze(['schedule', 'name']);

/**
 * The RPC parameters for one roster request.
 *
 * @param {object} options
 * @param {string} options.orgId
 * @param {'active'|'inactive'|'all'} options.status
 * @param {string|null} [options.tagId] the first tag of the request (a uuid)
 * @param {{ hasQuery: boolean, primaryTerm: string, searchTerms: string[], requiresRefinement: boolean }} [options.search]
 *   the result of parseStudentSearchQuery
 * @param {string|null} [options.instructorEmployeeId]
 * @param {string|null} [options.day] a day token from normalizeDayToken
 * @param {'schedule'|'name'} [options.sort]
 * @param {boolean} [options.paginated] false returns every row
 * @param {number} [options.limit]
 * @param {number} [options.offset]
 */
export function buildRosterRpcParams({
  orgId,
  status,
  tagId = null,
  search = null,
  instructorEmployeeId = null,
  day = null,
  sort = 'schedule',
  paginated = false,
  limit = 25,
  offset = 0,
}) {
  const hasSearch = Boolean(search?.hasQuery && search?.primaryTerm);
  return {
    p_org_id: orgId,
    p_status: ROSTER_STATUSES.includes(status) ? status : 'active',
    p_tag_id: tagId || null,
    p_search_primary: hasSearch ? search.primaryTerm : null,
    p_search_terms: hasSearch && search.requiresRefinement ? search.searchTerms : null,
    p_instructor_employee_id: instructorEmployeeId || null,
    p_day: day || null,
    p_sort: ROSTER_SORTS.includes(sort) ? sort : 'schedule',
    p_limit: paginated ? limit : null,
    p_offset: paginated ? offset : 0,
  };
}

/**
 * Calls public.list_students_roster. Returns `{ total, rows, error }`; `rows` are in roster order.
 */
export async function loadStudentsRoster(client, params) {
  const { data, error } = await client.rpc('list_students_roster', params);
  if (error) {
    return { total: 0, rows: [], error };
  }
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const total = Number.isFinite(Number(data?.total)) ? Number(data.total) : rows.length;
  return { total, rows, error: null };
}

/**
 * The primary schedule of each roster row, in the shape mergeStudentSchedules expects
 * (api/students-list). A row with no active template is left out, as before.
 */
export function buildScheduleMapFromRoster(rows) {
  const schedules = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const count = Number(row?.active_template_count) || 0;
    if (!row?.student_id || count === 0) continue;
    schedules.set(row.student_id, {
      default_day_of_week: row.default_day_of_week ?? null,
      default_session_time: row.default_session_time ?? null,
      instructor_employee_id: row.instructor_employee_id || null,
      service_id: row.service_id || null,
      active_template_count: count,
      has_multiple_templates: count > 1,
      templates: Array.isArray(row.templates) ? row.templates : [],
    });
  }
  return schedules;
}

/**
 * The organisation setting "instructors may see inactive students"
 * (Settings.instructors_can_view_inactive_students). Off unless it is stored as true; a read error
 * counts as off. The roster list and the student search read it the same way.
 *
 * @returns {Promise<{ value: boolean, error: any }>}
 */
export async function readInstructorsCanViewInactiveStudents(client, orgId) {
  try {
    const { data, error } = await withOrgScope(client, 'Settings', orgId)
      .select('settings_value')
      .eq('key', 'instructors_can_view_inactive_students')
      .maybeSingle();
    if (error) return { value: false, error };
    return { value: data?.settings_value === true, error: null };
  } catch (error) {
    return { value: false, error };
  }
}

/**
 * Which students the search may find, by status: managers every student; an instructor every
 * student of their own templates when the organisation lets instructors see inactive students,
 * otherwise active students only (the same rule as the roster list).
 */
export function resolveSearchRosterStatus({ canManageRoster, instructorsCanViewInactive }) {
  if (canManageRoster) return 'all';
  return instructorsCanViewInactive ? 'all' : 'active';
}

/**
 * The students-search response rows, in roster order, with an anonymized profile masked
 * (maskIfAnonymized) both in the top-level fields and in the nested client_profile.
 *
 * @param {Array<{ student_id: string }>} rosterRows - from list_students_roster, in order
 * @param {Array<object>} studentRows - students with their embedded client_profile
 */
export function buildStudentSearchResults(rosterRows, studentRows) {
  const byId = new Map((Array.isArray(studentRows) ? studentRows : []).map((row) => [row.id, row]));
  return (Array.isArray(rosterRows) ? rosterRows : [])
    .map((rosterRow) => byId.get(rosterRow.student_id))
    .filter(Boolean)
    .map((row) => {
      const profile = row.client_profile ? maskIfAnonymized(row.client_profile) : null;
      return {
        id: row.id,
        client_profile_id: row.client_profile_id,
        first_name: profile?.first_name || '',
        middle_name: profile?.middle_name || null,
        last_name: profile?.last_name || '',
        identity_number: profile?.identity_number || null,
        phone: profile?.phone || null,
        email: profile?.email || null,
        is_active: profile?.is_active !== false,
        client_profile: profile || null,
      };
    });
}
