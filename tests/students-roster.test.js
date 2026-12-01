import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildRosterRpcParams,
  buildScheduleMapFromRoster,
  loadStudentsRoster,
} from '../api/_shared/students-roster.js';
import { parseStudentSearchQuery } from '../api/_shared/student-search.js';
import { SETUP_SQL_SCRIPT } from '../database/setup-sql.js';

const ORG = '00000000-0000-4000-8000-000000000001';

test('roster params: defaults are the active roster, schedule order, every row', () => {
  assert.deepEqual(buildRosterRpcParams({ orgId: ORG, status: 'active' }), {
    p_org_id: ORG,
    p_status: 'active',
    p_tag_id: null,
    p_search_primary: null,
    p_search_terms: null,
    p_instructor_employee_id: null,
    p_day: null,
    p_sort: 'schedule',
    p_limit: null,
    p_offset: 0,
  });
});

test('roster params: paging is sent only when the request asks for it', () => {
  const paged = buildRosterRpcParams({ orgId: ORG, status: 'all', paginated: true, limit: 25, offset: 50, sort: 'name' });
  assert.equal(paged.p_limit, 25);
  assert.equal(paged.p_offset, 50);
  assert.equal(paged.p_status, 'all');
  assert.equal(paged.p_sort, 'name');
  const unpaged = buildRosterRpcParams({ orgId: ORG, status: 'all', paginated: false, limit: 25, offset: 50 });
  assert.equal(unpaged.p_limit, null);
  assert.equal(unpaged.p_offset, 0);
});

test('roster params: unknown status and sort fall back to the defaults', () => {
  const params = buildRosterRpcParams({ orgId: ORG, status: 'deleted', sort: 'random' });
  assert.equal(params.p_status, 'active');
  assert.equal(params.p_sort, 'schedule');
});

test('roster params: one search term sends only the primary term', () => {
  const params = buildRosterRpcParams({ orgId: ORG, status: 'active', search: parseStudentSearchQuery('  דנה ') });
  assert.equal(params.p_search_primary, 'דנה');
  assert.equal(params.p_search_terms, null);
});

test('roster params: several terms send the primary term and every term, lower case', () => {
  const params = buildRosterRpcParams({ orgId: ORG, status: 'active', search: parseStudentSearchQuery('Dana כהן') });
  assert.equal(params.p_search_primary, 'dana');
  assert.deepEqual(params.p_search_terms, ['dana', 'כהן']);
});

test('roster params: the primary term loses %, _ and commas, as the old ilike filter did', () => {
  const params = buildRosterRpcParams({ orgId: ORG, status: 'active', search: parseStudentSearchQuery('05_4%,') });
  assert.equal(params.p_search_primary, '054');
});

test('roster params: tag, instructor and day pass through', () => {
  const params = buildRosterRpcParams({
    orgId: ORG,
    status: 'active',
    tagId: '00000000-0000-4000-8000-0000000000aa',
    instructorEmployeeId: '00000000-0000-4000-8000-0000000000bb',
    day: 'tuesday',
  });
  assert.equal(params.p_tag_id, '00000000-0000-4000-8000-0000000000aa');
  assert.equal(params.p_instructor_employee_id, '00000000-0000-4000-8000-0000000000bb');
  assert.equal(params.p_day, 'tuesday');
});

test('roster load: calls list_students_roster and returns its total and rows', async () => {
  const calls = [];
  const client = {
    rpc(name, args) {
      calls.push({ name, args });
      return Promise.resolve({ data: { total: 42, rows: [{ student_id: 's1' }] }, error: null });
    },
  };
  const params = buildRosterRpcParams({ orgId: ORG, status: 'active' });
  const result = await loadStudentsRoster(client, params);
  assert.deepEqual(calls, [{ name: 'list_students_roster', args: params }]);
  assert.deepEqual(result, { total: 42, rows: [{ student_id: 's1' }], error: null });
});

test('roster load: an RPC error is returned, with no rows', async () => {
  const failure = { message: 'boom', code: 'XX000' };
  const client = { rpc: () => Promise.resolve({ data: null, error: failure }) };
  const result = await loadStudentsRoster(client, buildRosterRpcParams({ orgId: ORG, status: 'active' }));
  assert.deepEqual(result, { total: 0, rows: [], error: failure });
});

test('roster schedules: rows with templates become the map mergeStudentSchedules reads', () => {
  const templates = [
    { instructor_employee_id: 'e1', service_id: 'v1', day_of_week: 'monday', time_of_day: '09:00:00' },
    { instructor_employee_id: 'e2', service_id: 'v2', day_of_week: 'sunday', time_of_day: '16:30:00' },
  ];
  const map = buildScheduleMapFromRoster([
    {
      student_id: 's1',
      default_day_of_week: 'sunday',
      default_session_time: '16:30:00',
      instructor_employee_id: 'e2',
      service_id: 'v2',
      active_template_count: 2,
      templates,
    },
    { student_id: 's2', active_template_count: 0, templates: [] },
  ]);
  assert.deepEqual([...map.keys()], ['s1']);
  assert.deepEqual(map.get('s1'), {
    default_day_of_week: 'sunday',
    default_session_time: '16:30:00',
    instructor_employee_id: 'e2',
    service_id: 'v2',
    active_template_count: 2,
    has_multiple_templates: true,
    templates,
  });
});

test('the roster function is SECURITY INVOKER, pinned to public, and uses the Hebrew collation', () => {
  const start = SETUP_SQL_SCRIPT.indexOf('CREATE OR REPLACE FUNCTION public.list_students_roster(');
  assert.ok(start > 0);
  const header = SETUP_SQL_SCRIPT.slice(start, SETUP_SQL_SCRIPT.indexOf('AS $function$', start));
  assert.match(header, /SECURITY INVOKER/);
  assert.match(header, /SET search_path = public/);
  const body = SETUP_SQL_SCRIPT.slice(start, SETUP_SQL_SCRIPT.indexOf('$function$;', start));
  assert.match(body, /COLLATE "he-x-icu"/);
  assert.match(body, /cp\.privacy_status = 'anonymized'/);
});

// ------------------------------------------------------------------ students-search

import {
  buildStudentSearchResults,
  readInstructorsCanViewInactiveStudents,
  resolveSearchRosterStatus,
} from '../api/_shared/students-roster.js';
import { createMockSupabaseClient } from './support/mock-supabase-client.js';

test('search status: managers find every student; an instructor follows the organisation setting', () => {
  assert.equal(resolveSearchRosterStatus({ canManageRoster: true, instructorsCanViewInactive: false }), 'all');
  assert.equal(resolveSearchRosterStatus({ canManageRoster: true, instructorsCanViewInactive: true }), 'all');
  assert.equal(resolveSearchRosterStatus({ canManageRoster: false, instructorsCanViewInactive: false }), 'active');
  assert.equal(resolveSearchRosterStatus({ canManageRoster: false, instructorsCanViewInactive: true }), 'all');
});

test('the inactive setting is on only when stored as true', async () => {
  const read = (rows) => readInstructorsCanViewInactiveStudents(createMockSupabaseClient({ Settings: rows }), ORG);
  const row = (value) => [{ org_id: ORG, key: 'instructors_can_view_inactive_students', settings_value: value }];
  assert.deepEqual(await read(row(true)), { value: true, error: null });
  assert.deepEqual(await read(row(false)), { value: false, error: null });
  assert.deepEqual(await read(row('true')), { value: false, error: null });
  assert.deepEqual(await read([]), { value: false, error: null });
  const otherOrg = [{ org_id: '00000000-0000-4000-8000-000000000002', key: 'instructors_can_view_inactive_students', settings_value: true }];
  assert.deepEqual(await read(otherOrg), { value: false, error: null });
});

test('search results: an anonymized profile is masked at the top level and in client_profile, in roster order', () => {
  const anonymized = {
    id: 's-anon',
    client_profile_id: 'cp-anon',
    client_profile: {
      id: 'cp-anon', first_name: 'נועה', middle_name: null, last_name: 'לוי',
      identity_number: '123456789', phone: '0501234567', email: 'old@example.test',
      is_active: true, privacy_status: 'anonymized',
    },
  };
  const regular = {
    id: 's-reg',
    client_profile_id: 'cp-reg',
    client_profile: {
      id: 'cp-reg', first_name: 'אבי', middle_name: null, last_name: 'כהן',
      identity_number: '987654321', phone: '0529999999', email: 'avi@example.test',
      is_active: false, privacy_status: 'active',
    },
  };
  const results = buildStudentSearchResults(
    [{ student_id: 's-anon' }, { student_id: 's-missing' }, { student_id: 's-reg' }],
    [regular, anonymized],
  );
  assert.deepEqual(results.map((row) => row.id), ['s-anon', 's-reg']);
  const [masked, plain] = results;
  for (const field of ['identity_number', 'phone', 'email']) {
    assert.equal(masked[field], null, `top level ${field}`);
    assert.equal(masked.client_profile[field], null, `client_profile.${field}`);
  }
  assert.equal(masked.first_name, 'נועה');
  assert.equal(masked.client_profile.last_name, 'לוי');
  assert.equal(plain.identity_number, '987654321');
  assert.equal(plain.client_profile.email, 'avi@example.test');
  assert.equal(plain.is_active, false);
});

test('the roster function never matches an anonymized profile by identity number, phone or email', () => {
  const start = SETUP_SQL_SCRIPT.indexOf('CREATE OR REPLACE FUNCTION public.list_students_roster(');
  const body = SETUP_SQL_SCRIPT.slice(start, SETUP_SQL_SCRIPT.indexOf('$function$;', start));
  const primary = body.slice(body.indexOf("COALESCE(p_search_primary, '') = ''"), body.indexOf('COALESCE(cardinality(p_search_terms), 0) = 0'));
  assert.match(primary, /cp\.privacy_status IS DISTINCT FROM 'anonymized'\s+AND \(\s+strpos\(lower\(COALESCE\(cp\.identity_number/);
  assert.doesNotMatch(primary.split("IS DISTINCT FROM 'anonymized'")[0], /identity_number|cp\.phone|cp\.email/);
});
