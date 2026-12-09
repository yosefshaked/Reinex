// @ts-check
/* eslint-env node */
/**
 * A client's status by date (stage 7 of docs/plans/finance/student-billing-live.md, decision 12).
 *
 * The status lives in `client_settings_history` under the key `status`: a version from an effective
 * date, "active" or "inactive". With no version the client is active. A temporary suspension is an
 * "inactive" version followed by a later "active" one, so nothing has to run on either date.
 * `client_status_today` (a view) gives "active today" to SQL readers; this module gives it to the API.
 *
 * A status is changed only through `set_client_profile_status` (database/setup-sql.js), which also
 * removes the client from unmarked, undocumented lessons in the suspended range in one transaction.
 */
import { normalizeDateKey, todayKey } from './local-time.js';
import { normalizeString, withOrgScope } from './org-bff.js';
import { selectInChunks } from './query-chunks.js';

export const CLIENT_STATUS_KEY = 'status';
export const CLIENT_STATUSES = Object.freeze(['active', 'inactive']);

/** The "since the beginning" date of an opening version, as in dated-settings.js. */
const SINCE_THE_BEGINNING = '2000-01-01';
const PAGE_SIZE = 1000;
const STATUS_COLUMNS = 'client_profile_id, setting_key, effective_date, settings_value, notes, created_at';

function normalizeStatusValue(value) {
  const normalized = normalizeString(value).toLowerCase();
  return CLIENT_STATUSES.includes(normalized) ? normalized : '';
}

/** The status versions of one client, oldest first. */
function versionsOf(rows, clientProfileId = '') {
  const wanted = normalizeString(clientProfileId);
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => normalizeString(row?.setting_key) === CLIENT_STATUS_KEY)
    .filter((row) => !wanted || normalizeString(row?.client_profile_id) === wanted)
    .map((row) => ({
      effective_date: normalizeDateKey(row?.effective_date),
      status: normalizeStatusValue(row?.settings_value),
    }))
    .filter((row) => row.effective_date && row.status)
    .sort((left, right) => left.effective_date.localeCompare(right.effective_date));
}

/**
 * "active" or "inactive" on a local date. `rows` may hold several clients; pass the client to
 * pick one, or rows of a single client without it.
 */
export function clientStatusOnDate(rows, dateKey, clientProfileId = '') {
  const date = normalizeDateKey(dateKey);
  let status = 'active';
  for (const version of versionsOf(rows, clientProfileId)) {
    if (version.effective_date > date) break;
    status = version.status;
  }
  return status;
}

/**
 * How a client shows on `todayKey`: `active`; `suspended` with the date the next "active" version
 * starts; or `inactive` with no return date.
 */
export function describeClientStatus(rows, todayKey, clientProfileId = '') {
  const today = normalizeDateKey(todayKey);
  if (clientStatusOnDate(rows, today, clientProfileId) === 'active') {
    return { state: 'active', returns_on: null };
  }
  const comingBack = versionsOf(rows, clientProfileId)
    .find((version) => version.effective_date > today && version.status === 'active');
  return comingBack
    ? { state: 'suspended', returns_on: comingBack.effective_date }
    : { state: 'inactive', returns_on: null };
}

/** The students whose client is active on the date; lesson generation creates lessons only for them. */
export function filterStudentsActiveOnDate(students, rows, dateKey) {
  return (Array.isArray(students) ? students : []).filter((student) => (
    clientStatusOnDate(rows, dateKey, student?.client_profile_id) === 'active'
  ));
}

/**
 * The first status version of a profile that was inactive in the old `client_profiles.is_active`
 * column: "inactive" since the beginning, with no invented suspension date. Null for an active one.
 */
export function buildOpeningStatusRow(profile) {
  if (!profile?.id || profile.is_active !== false) return null;
  return {
    org_id: profile.org_id,
    client_profile_id: profile.id,
    setting_key: CLIENT_STATUS_KEY,
    effective_date: SINCE_THE_BEGINNING,
    settings_value: 'inactive',
    notes: 'הועבר מהעמודה client_profiles.is_active',
  };
}

/**
 * Every status version of an organisation, a page at a time. The org has a few rows per client at
 * most, so this reads them all instead of sending a list of client ids in the request URL.
 */
export async function loadClientStatusRows(client, orgId) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await withOrgScope(client, 'client_settings_history', orgId)
      .select(STATUS_COLUMNS)
      .eq('setting_key', CLIENT_STATUS_KEY)
      .order('effective_date', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

/** The status versions of one client. */
export async function loadClientStatusRowsForProfile(client, orgId, clientProfileId) {
  const { data, error } = await withOrgScope(client, 'client_settings_history', orgId)
    .select(STATUS_COLUMNS)
    .eq('setting_key', CLIENT_STATUS_KEY)
    .eq('client_profile_id', clientProfileId)
    .order('effective_date', { ascending: true });
  if (error) throw error;
  return data || [];
}

/**
 * Checks a status change. Returns { value } or { error }.
 * A return date belongs only to a suspension and must come after its start.
 */
export function validateStatusChange({ status, effectiveDate, returnDate = null }) {
  const normalizedStatus = normalizeStatusValue(status);
  if (!normalizedStatus) return { error: 'invalid_status' };
  const effective = normalizeDateKey(effectiveDate);
  if (!effective) return { error: 'invalid_effective_date' };
  const back = returnDate ? normalizeDateKey(returnDate) : null;
  if (returnDate && !back) return { error: 'invalid_return_date' };
  if (back && normalizedStatus !== 'inactive') return { error: 'return_date_only_for_suspension' };
  if (back && back <= effective) return { error: 'return_date_before_effective_date' };
  return { value: { status: normalizedStatus, effectiveDate: effective, returnDate: back } };
}

/**
 * Changes a client's status from a date, through the atomic RPC. A suspension ("inactive") also
 * removes the client from unmarked, undocumented lessons from that date (until the return date, if
 * any) and deletes a lesson left with no participants; a documented or marked lesson is never
 * touched. Returning ("active") adds the client back to the already generated lessons of their
 * templates from that date. Returns the RPC's summary or throws.
 */
export async function setClientProfileStatus(client, {
  orgId,
  clientProfileId,
  status,
  effectiveDate,
  returnDate = null,
  notes = null,
  actorUserId = null,
}) {
  const checked = validateStatusChange({ status, effectiveDate, returnDate });
  if (checked.error) {
    const error = new Error(checked.error);
    // @ts-ignore a validation error the caller answers with 400
    error.code = 'invalid_status_change';
    throw error;
  }
  const { data, error } = await client.rpc('set_client_profile_status', {
    p_org_id: orgId,
    p_client_profile_id: clientProfileId,
    p_status: checked.value.status,
    p_effective_date: checked.value.effectiveDate,
    p_return_date: checked.value.returnDate,
    p_notes: normalizeString(notes) || null,
    p_actor_user_id: actorUserId || null,
  });
  if (error) throw error;
  return data;
}

const VIEW_COLUMNS = 'client_profile_id, is_active, status_since, next_status, next_status_on';

/**
 * The status today of the given profiles, from the client_status_today view: a Map from profile
 * id to { is_active, status_since, next_status, next_status_on }. A profile missing from the map
 * has no row (it does not exist in this org). The ids are a page or a handful, read in chunks.
 */
export async function loadStatusTodayByProfile(client, orgId, clientProfileIds) {
  const ids = Array.from(new Set((clientProfileIds || []).map((id) => normalizeString(id)).filter(Boolean)));
  const byProfile = new Map();
  if (ids.length === 0) return byProfile;
  const { data, error } = await selectInChunks(
    () => withOrgScope(client, 'client_status_today', orgId).select(VIEW_COLUMNS),
    'client_profile_id',
    ids,
  );
  if (error) throw error;
  for (const row of data || []) {
    byProfile.set(row.client_profile_id, {
      is_active: row.is_active !== false,
      status_since: row.status_since || null,
      next_status: row.next_status || null,
      next_status_on: row.next_status_on || null,
    });
  }
  return byProfile;
}

/** Whether one client is active today. */
export async function isClientActiveToday(client, orgId, clientProfileId) {
  const byProfile = await loadStatusTodayByProfile(client, orgId, [clientProfileId]);
  return byProfile.get(normalizeString(clientProfileId))?.is_active !== false;
}

/**
 * Rows that carry a client profile id, each with `is_active` (today) set from the view. API
 * responses keep the `is_active` field the screens read; only its source changed.
 */
export async function withStatusToday(client, orgId, rows, { idKey = 'id' } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const byProfile = await loadStatusTodayByProfile(client, orgId, list.map((row) => row?.[idKey]));
  return list.map((row) => (row ? { ...row, ...statusFields(byProfile.get(row[idKey])) } : row));
}

/**
 * The same for rows that embed their profile (`client_profile:client_profiles(...)`): the embedded
 * profile gets the status fields. Rows without an embedded profile are returned as they are.
 */
export async function withEmbeddedStatusToday(client, orgId, rows, { profileKey = 'client_profile' } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const byProfile = await loadStatusTodayByProfile(client, orgId, list.map((row) => row?.[profileKey]?.id));
  return list.map((row) => {
    const profile = row?.[profileKey];
    if (!profile?.id) return row;
    return { ...row, [profileKey]: { ...profile, ...statusFields(byProfile.get(profile.id)) } };
  });
}

/**
 * The status fields an API row carries: `is_active` today, and the next scheduled change (for a
 * suspension with a return date: next 'active' on that date), so a screen can say "until".
 */
function statusFields(today) {
  return {
    is_active: today?.is_active !== false,
    status_next: today?.next_status || null,
    status_next_on: today?.next_status_on || null,
  };
}

/**
 * Splits a client_profiles write payload: the columns to write, and the requested status
 * (true, false, or undefined when the payload did not ask). The status is not a column any more.
 */
export function takeStatusFromPayload(payload) {
  if (!payload || typeof payload !== 'object') return { columns: payload, isActive: undefined };
  const { is_active: isActive, ...columns } = payload;
  return { columns, isActive: typeof isActive === 'boolean' ? isActive : undefined };
}

/**
 * Makes a client's status today what was asked, through the RPC, only when it differs. A change
 * here (an edit form, an import, a waiting-list match) is from today; a suspension with its own
 * dates goes through setClientProfileStatus directly. Returns the RPC summary or null.
 */
export async function applyStatusToday(client, { orgId, clientProfileId, isActive, actorUserId = null, notes = null }) {
  if (typeof isActive !== 'boolean' || !clientProfileId) return null;
  const activeNow = await isClientActiveToday(client, orgId, clientProfileId);
  if (activeNow === isActive) return null;
  return setClientProfileStatus(client, {
    orgId,
    clientProfileId,
    status: isActive ? 'active' : 'inactive',
    effectiveDate: todayKey(),
    notes,
    actorUserId,
  });
}
