import { authenticatedFetch } from '@/lib/api-client.js';

function normalizeOrgId(orgId) {
  if (typeof orgId !== 'string') {
    return '';
  }
  return orgId.trim();
}

function ensureSession(session) {
  if (!session) {
    throw new Error('נדרשת התחברות כדי לגשת להגדרות.');
  }
  return session;
}

function ensureSettingsObject(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('יש לספק אובייקט הגדרות תקין.');
  }
  return settings;
}

async function requestSettings(method, { session, orgId, body, signal } = {}) {
  const validatedSession = ensureSession(session);
  const normalizedOrgId = normalizeOrgId(orgId);

  if (!normalizedOrgId) {
    throw new Error('יש לבחור ארגון פעיל לפני ביצוע הפעולה.');
  }

  const hasBody = typeof body !== 'undefined';
  const payload = hasBody && body && typeof body === 'object' && !(body instanceof FormData)
    ? { ...body, org_id: normalizedOrgId }
    : body;

  const options = {
    session: validatedSession,
    method,
    signal,
  };

  if (typeof payload !== 'undefined') {
    options.body = payload;
  }

  const search = method === 'GET' ? `?org_id=${encodeURIComponent(normalizedOrgId)}` : '';
  return authenticatedFetch(`settings${search}`, options);
}

export async function fetchSettings({ session, orgId, signal } = {}) {
  const response = await requestSettings('GET', { session, orgId, signal });
  const map = response?.settings && typeof response.settings === 'object'
    ? response.settings
    : {};
  return map;
}

export async function fetchSettingsValue({ session, orgId, signal, key } = {}) {
  if (!key) {
    throw new Error('נדרש מפתח הגדרה לקריאה.');
  }
  const settings = await fetchSettings({ session, orgId, signal });
  if (Object.prototype.hasOwnProperty.call(settings, key)) {
    return { exists: true, value: settings[key] };
  }
  return { exists: false, value: null };
}

export async function fetchSettingsValueWithMeta({ session, orgId, signal, key } = {}) {
  if (!key) {
    throw new Error('נדרש מפתח הגדרה לקריאה.');
  }

  const validatedSession = ensureSession(session);
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) {
    throw new Error('יש לבחור ארגון פעיל לפני ביצוע הפעולה.');
  }

  const options = { session: validatedSession, method: 'GET', signal };
  const search = `?org_id=${encodeURIComponent(normalizedOrgId)}&keys=${encodeURIComponent(key)}&include_metadata=1`;
  const response = await authenticatedFetch(`settings${search}`, options);
  const entry = response?.settings?.[key];
  if (!entry) {
    return { exists: false, value: null, metadata: null };
  }
  if (entry && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'value')) {
    return { exists: true, value: entry.value, metadata: entry.metadata ?? null };
  }
  // Fallback if server didn't include metadata
  return { exists: true, value: entry, metadata: null };
}

export async function upsertSettings({ session, orgId, settings, signal } = {}) {
  const payload = ensureSettingsObject(settings);
  return requestSettings('POST', {
    session,
    orgId,
    signal,
    body: { settings: payload },
  });
}

export async function upsertSetting({ session, orgId, key, value, signal } = {}) {
  const normalizedKey = typeof key === 'string' ? key.trim() : '';
  if (!normalizedKey) {
    throw new Error('נדרש מפתח הגדרה תקף לעדכון.');
  }
  return upsertSettings({
    session,
    orgId,
    signal,
    settings: { [normalizedKey]: value },
  });
}

/**
 * A dated setting (one whose value is read as of a date, like a rate; api/_shared/dated-settings.js):
 * the value in force today and every version, newest first ({ effective_date, settings_value, notes }).
 */
export async function fetchDatedSetting({ session, orgId, key, signal } = {}) {
  if (!key) {
    throw new Error('נדרש מפתח הגדרה לקריאה.');
  }
  const validatedSession = ensureSession(session);
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) {
    throw new Error('יש לבחור ארגון פעיל לפני ביצוע הפעולה.');
  }
  const search = `?org_id=${encodeURIComponent(normalizedOrgId)}&keys=${encodeURIComponent(key)}&include_versions=1`;
  const response = await authenticatedFetch(`settings${search}`, { session: validatedSession, method: 'GET', signal });
  const versions = Array.isArray(response?.versions?.[key]) ? response.versions[key] : [];
  return { value: response?.settings?.[key] ?? null, versions };
}

/**
 * Several dated settings in one request: { [key]: { value, versions } }, each as fetchDatedSetting
 * returns it.
 */
export async function fetchDatedSettings({ session, orgId, keys, signal } = {}) {
  const list = (Array.isArray(keys) ? keys : []).filter(Boolean);
  if (!list.length) {
    throw new Error('נדרש מפתח הגדרה לקריאה.');
  }
  const validatedSession = ensureSession(session);
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) {
    throw new Error('יש לבחור ארגון פעיל לפני ביצוע הפעולה.');
  }
  const search = `?org_id=${encodeURIComponent(normalizedOrgId)}&keys=${encodeURIComponent(list.join(','))}&include_versions=1`;
  const response = await authenticatedFetch(`settings${search}`, { session: validatedSession, method: 'GET', signal });
  return Object.fromEntries(list.map((key) => [key, {
    value: response?.settings?.[key] ?? null,
    versions: Array.isArray(response?.versions?.[key]) ? response.versions[key] : [],
  }]));
}

/**
 * Saves new versions of several dated settings in one request, all in force from `effectiveDate`:
 * `versions` is [{ key, value }].
 */
export async function saveDatedSettings({ session, orgId, versions, effectiveDate, notes = null, signal } = {}) {
  const list = Array.isArray(versions) ? versions.filter((entry) => entry?.key) : [];
  if (!list.length) {
    throw new Error('אין שינוי לשמירה.');
  }
  if (!effectiveDate) {
    throw new Error('יש לבחור מאיזה תאריך ההגדרה בתוקף.');
  }
  const settings = Object.fromEntries(list.map(({ key, value }) => [key, { value, effective_date: effectiveDate, notes }]));
  return upsertSettings({ session, orgId, signal, settings });
}

/**
 * Cancels a version of a dated setting that has not started yet. The server refuses a version that is
 * in force or in the past.
 */
export async function cancelDatedSettingVersion({ session, orgId, key, effectiveDate, signal } = {}) {
  const validatedSession = ensureSession(session);
  const normalizedOrgId = normalizeOrgId(orgId);
  if (!normalizedOrgId) {
    throw new Error('יש לבחור ארגון פעיל לפני ביצוע הפעולה.');
  }
  return authenticatedFetch('settings', {
    session: validatedSession,
    method: 'DELETE',
    body: { org_id: normalizedOrgId, key, effective_date: effectiveDate },
    signal,
  });
}

/** Saves a new version of a dated setting, in force from `effectiveDate` ('YYYY-MM-DD'). */
export async function saveDatedSetting({ session, orgId, key, value, effectiveDate, notes = null, signal } = {}) {
  const normalizedKey = typeof key === 'string' ? key.trim() : '';
  if (!normalizedKey) {
    throw new Error('נדרש מפתח הגדרה תקף לעדכון.');
  }
  if (!effectiveDate) {
    throw new Error('יש לבחור מאיזה תאריך ההגדרה בתוקף.');
  }
  return upsertSettings({
    session,
    orgId,
    signal,
    settings: { [normalizedKey]: { value, effective_date: effectiveDate, notes } },
  });
}
