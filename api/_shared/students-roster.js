// The students roster: filter, sort and page in Postgres (public.list_students_roster), so the API
// never builds an org-wide id list in a request URL. The function and its rules are in
// database/setup-sql.js ("Students roster"); docs/project-rules/40-students-and-clients.md describes
// the endpoint.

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
