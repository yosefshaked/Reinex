/* eslint-env node */
import { respondWithTracking, respondTrackedError } from '../_shared/error-events.js';
import { resolveBearerAuthorization } from '../_shared/http.js';
import { createSupabaseAdminClient, readSupabaseAdminConfig } from '../_shared/supabase-admin.js';
import {
  ensureMembership,
  isAdminRole,
  normalizeString,
  readEnv,
  respond,
  resolveOrgId,
  withOrgScope,
} from '../_shared/org-bff.js';
import { normalizeSessionFormConfigValue } from '../_shared/settings-utils.js';
import { ensureOrgPermissions } from '../_shared/permissions-utils.js';
import { parseJsonBodyWithLimit } from '../_shared/validation.js';
import { logAuditEvent, AUDIT_ACTIONS, AUDIT_CATEGORIES } from '../_shared/audit-log.js';
import {
  validateBillingConsumptionPolicyInput,
  validateHmoNonAttendanceBillingPolicyInput,
  validateInstructorEarningsPolicyInput,
  validateLeavePayPolicyInput,
} from '../_shared/employee-finance.js';
import {
  DATED_SETTING_KEYS,
  isDatedSettingKey,
  listSettingVersions,
  loadDatedSettingRows,
  resolveSettingOnDate,
  cancelDatedSettingVersion,
  saveDatedSettingVersions,
  validateSettingEffectiveDate,
} from '../_shared/dated-settings.js';
import { isDateKey, todayKey } from '../_shared/local-time.js';
import { validateLeaveEntitlementPolicyInput } from '../_shared/leave-entitlement.js';

const TYPED_SETTING_VALIDATORS = {
  leave_pay_policy: validateLeavePayPolicyInput,
  instructor_earnings_policy: validateInstructorEarningsPolicyInput,
  leave_entitlement_policy: validateLeaveEntitlementPolicyInput,
  billing_consumption_policy: validateBillingConsumptionPolicyInput,
  hmo_non_attendance_billing_policy: validateHmoNonAttendanceBillingPolicyInput,
};

/**
 * Settings whose value is checked before it is stored. Each entry is replaced by its normalized
 * value; the first invalid one is returned as { error } (the payload is then not written at all).
 */
function validateTypedSettings(entries) {
  for (const entry of entries) {
    const validate = TYPED_SETTING_VALIDATORS[entry.key];
    if (validate) {
      const result = validate(entry.settings_value);
      if (result.error) {
        return { error: result.error };
      }
      entry.settings_value = result.value;
    }
  }
  return {};
}

/**
 * Splits a write into plain settings ("Settings", one value) and dated ones ("SettingsHistory", a
 * version from a date; see dated-settings.js). A dated setting needs `effective_date`, given on the
 * entry ({ key: { value, effective_date, notes } }) or once for the whole body. Back-dating is
 * allowed: the pay of the days from that date is computed by the new version.
 */
function splitDatedEntries(entries, body) {
  const plain = [];
  const dated = [];
  for (const entry of entries) {
    if (!isDatedSettingKey(entry.key)) {
      // The date and note belong to dated settings only.
      const { effective_date: _date, notes: _notes, ...plainEntry } = entry;
      plain.push(plainEntry);
      continue;
    }
    const date = validateSettingEffectiveDate(entry.effective_date ?? body?.effective_date);
    if (date.error) {
      return { error: date.error, key: entry.key };
    }
    dated.push({
      key: entry.key,
      settings_value: entry.settings_value,
      effective_date: date.value,
      notes: entry.notes ?? body?.notes ?? null,
    });
  }
  return { plain, dated };
}

const SETTINGS_DIAGNOSTIC_CHECKS = new Set([
  'Table "Settings" exists',
  'RLS enabled on "Settings"',
  'Policy "Allow full access to authenticated users on Settings" on "Settings" exists',
]);

function isSchemaOrPolicyError(error) {
  if (!error) {
    return false;
  }
  const code = error.code || error.details;
  // 42P01: undefined_table, 42501: insufficient_privilege, 42703: undefined_column
  if (code === '42P01' || code === '42501' || code === '42703') {
    return true;
  }
  const message = String(error.message || error.details || '').toLowerCase();
  if (!message) {
    return false;
  }
  if (message.includes('relation') && message.includes('settings')) {
    return true;
  }
  if (message.includes('permission denied') && message.includes('settings')) {
    return true;
  }
  // Catch missing column metadata on Settings
  if (message.includes('column') && message.includes('metadata') && message.includes('settings')) {
    return true;
  }
  return false;
}

async function verifySettingsInfrastructure(context, client) {
  const { data, error } = await client
    .rpc('setup_assistant_diagnostics');

  if (error) {
    context.log?.error?.('settings diagnostics failed', { message: error.message });
    return {
      status: 424,
      body: {
        message: 'settings_schema_unverified',
        reason: 'diagnostics_failed',
        hint: 'Make sure the tenant setup SQL has been applied. If only the metadata column is missing, you can run the idempotent SQL in sql_hint.',
        sql_hint: 'ALTER TABLE public."Settings" ADD COLUMN IF NOT EXISTS metadata jsonb;'
      },
    };
  }

  const relevantChecks = Array.isArray(data)
    ? data.filter((entry) => entry && SETTINGS_DIAGNOSTIC_CHECKS.has(entry.check_name))
    : [];

  const failing = relevantChecks.filter((entry) => entry && entry.success === false);

  if (failing.length) {
    return {
      status: 424,
      body: {
        message: 'settings_schema_incomplete',
        diagnostics: failing.map((entry) => ({
          check: entry.check_name,
          details: entry.details,
        })),
        hint: 'Make sure the tenant setup SQL has been applied. If only the metadata column is missing, you can run the idempotent SQL in sql_hint.',
        sql_hint: 'ALTER TABLE public."Settings" ADD COLUMN IF NOT EXISTS metadata jsonb;'
      },
    };
  }

  return null;
}

async function mapSettingsError(context, client, error, fallbackMessage) {
  if (isSchemaOrPolicyError(error)) {
    const infrastructureError = await verifySettingsInfrastructure(context, client);
    if (infrastructureError) {
      return infrastructureError;
    }
  }

  return {
    status: 500,
    body: { message: fallbackMessage },
  };
}

function normalizeSettingsObject(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }

  const source = typeof raw.settings === 'object' && !Array.isArray(raw.settings) ? raw.settings : raw;
  const entries = Object.entries(source);
  const payload = [];

  for (const [key, value] of entries) {
    const normalizedKey = normalizeString(key);
    if (!normalizedKey) {
      continue;
    }
    // Support extended shape: { key: { value, metadata } }, and for a dated setting
    // { key: { value, effective_date, notes } }.
    if (value && typeof value === 'object' && !Array.isArray(value) && (Object.prototype.hasOwnProperty.call(value, 'value') || Object.prototype.hasOwnProperty.call(value, 'metadata'))) {
      const val = Object.prototype.hasOwnProperty.call(value, 'value') ? value.value : null;
      const meta = Object.prototype.hasOwnProperty.call(value, 'metadata') ? value.metadata : undefined;
      const entry = { key: normalizedKey, settings_value: val ?? null };
      if (meta !== undefined) {
        entry.metadata = meta;
      }
      if (Object.prototype.hasOwnProperty.call(value, 'effective_date')) {
        entry.effective_date = value.effective_date;
      }
      if (Object.prototype.hasOwnProperty.call(value, 'notes')) {
        entry.notes = value.notes;
      }
      payload.push(entry);
    } else {
      payload.push({ key: normalizedKey, settings_value: value ?? null });
    }
  }

  if (!payload.length) {
    return null;
  }

  return payload;
}

function normalizeKeyList(candidate) {
  const result = [];

  function pushValue(value) {
    if (typeof value !== 'string') {
      return;
    }
    const segments = value.split(',');
    for (const segment of segments) {
      const normalized = normalizeString(segment);
      if (normalized) {
        result.push(normalized);
      }
    }
  }

  if (Array.isArray(candidate)) {
    for (const value of candidate) {
      pushValue(typeof value === 'string' ? value : String(value ?? ''));
    }
  } else if (candidate !== null && candidate !== undefined) {
    pushValue(String(candidate));
  }

  return Array.from(new Set(result));
}

function collectKeysFromBody(body) {
  if (!body || typeof body !== 'object') {
    return [];
  }

  if (Array.isArray(body.keys)) {
    return normalizeKeyList(body.keys);
  }

  if (body.key !== undefined && body.key !== null) {
    return normalizeKeyList(body.key);
  }

  return [];
}

function collectKeysFromQuery(query) {
  if (!query || typeof query !== 'object') {
    return [];
  }

  const bucket = [];
  if (Object.prototype.hasOwnProperty.call(query, 'key')) {
    bucket.push(query.key);
  }
  if (Object.prototype.hasOwnProperty.call(query, 'keys')) {
    bucket.push(query.keys);
  }

  if (!bucket.length) {
    return [];
  }

  return normalizeKeyList(bucket.length === 1 ? bucket[0] : bucket);
}


function extractSessionFormVersion(value) {
  if (value === null || value === undefined) {
    return 0;
  }

  let payload = value;
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed) {
      return 0;
    }
    try {
      payload = JSON.parse(trimmed);
    } catch {
      return 0;
    }
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 0;
  }

  let candidate = null;
  if (payload.current && typeof payload.current === 'object') {
    candidate = payload.current.version;
  } else if (Object.prototype.hasOwnProperty.call(payload, 'version')) {
    candidate = payload.version;
  }

  if (candidate === null || candidate === undefined) {
    return 0;
  }

  const numeric = typeof candidate === 'number'
    ? candidate
    : Number.parseInt(String(candidate).trim(), 10);

  if (Number.isInteger(numeric) && numeric >= 0) {
    return numeric;
  }

  return 0;
}

async function applySessionFormVersioning(client, orgId, entries, existingSettings = null) {
  const targetIndex = entries.findIndex((entry) => entry.key === 'session_form_config');
  if (targetIndex === -1) {
    return { entries };
  }

  const normalized = normalizeSessionFormConfigValue(entries[targetIndex].settings_value);
  if (normalized.error) {
    return { error: normalized.error };
  }

  let existingData = null;
  if (existingSettings && existingSettings.has('session_form_config')) {
    existingData = existingSettings.get('session_form_config');
  } else {
    const { data, error } = await withOrgScope(client, 'Settings', orgId)
      .select('settings_value')
      .eq('key', 'session_form_config')
      .maybeSingle();

    if (error) {
      return { error: 'failed_to_load_session_form_config', supabaseError: error };
    }

    existingData = data?.settings_value || null;
  }

  const currentVersion = extractSessionFormVersion(existingData);
  const nextVersion = currentVersion + 1;

  const history = [];
  if (existingData && typeof existingData === 'object') {
    if (existingData.current && existingData.current.version && existingData.current.questions) {
      history.push({
        version: existingData.current.version,
        questions: existingData.current.questions,
        saved_at: new Date().toISOString(),
      });
    } else if (existingData.version && existingData.questions) {
      history.push({
        version: existingData.version,
        questions: existingData.questions,
        saved_at: new Date().toISOString(),
      });
    }
    
    if (Array.isArray(existingData.history)) {
      history.push(...existingData.history);
    }
  }

  entries[targetIndex].settings_value = {
    current: {
      version: nextVersion,
      questions: normalized.questions,
      saved_at: new Date().toISOString(),
    },
    history: history,
  };

  return { entries, version: nextVersion };
}

export default async function (context, req) {
  context.log?.info?.('settings API invoked');

  const authorization = resolveBearerAuthorization(req);
  if (!authorization?.token) {
    context.log?.warn?.('settings missing bearer token');
    return respond(context, 401, { message: 'missing_bearer' });
  }

  const env = readEnv(context);
  const adminConfig = readSupabaseAdminConfig(env);

  if (!adminConfig.supabaseUrl || !adminConfig.serviceRoleKey) {
    context.log?.error?.('settings missing Supabase admin credentials');
    return respondTrackedError(context, req, null, { status: 500, message: 'server_misconfigured' });
  }

  const supabase = createSupabaseAdminClient(adminConfig);

  let authResult;
  try {
    authResult = await supabase.auth.getUser(authorization.token);
  } catch (error) {
    context.log?.error?.('settings failed to validate token', { message: error?.message });
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  if (authResult.error || !authResult.data?.user?.id) {
    context.log?.warn?.('settings token did not resolve to user');
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  const userId = authResult.data.user.id;
  const method = String(req.method || 'GET').toUpperCase();
  const body = method === 'GET' ? {} : parseJsonBodyWithLimit(req, 256 * 1024, { mode: 'observe', context, endpoint: 'settings' });
  const orgId = resolveOrgId(req, body);

  if (!orgId) {
    return respond(context, 400, { message: 'invalid_org_id' });
  }

  let role;
  try {
    role = await ensureMembership(supabase, orgId, userId);
  } catch (membershipError) {
    context.log?.error?.('settings failed to verify membership', {
      message: membershipError?.message,
      orgId,
      userId,
    });
    return respondTrackedError(context, req, supabase, { status: 500, message: 'failed_to_verify_membership', error: membershipError, orgId, userId });
  }

  if (!role) {
    return respond(context, 403, { message: 'forbidden' });
  }

  if ((method === 'POST' || method === 'PATCH' || method === 'PUT' || method === 'DELETE') && !isAdminRole(role)) {
    return respond(context, 403, { message: 'forbidden' });
  }

  const query = req?.query ?? {};

  if (method === 'GET') {
    // Ensure org permissions exist and backfill any missing keys from the registry
    try {
      await ensureOrgPermissions(supabase, orgId);
    } catch (e) {
      context.log?.warn?.('settings GET: ensureOrgPermissions failed (non-fatal)', { message: e?.message });
    }

    const requestedKeys = collectKeysFromQuery(query);
    const includeMeta = query.include_metadata === '1' || query.include_metadata === 'true';
    const includeVersions = query.include_versions === '1' || query.include_versions === 'true';
    // A dated setting is returned as it stands on `as_of` (default: today in the org's zone).
    const asOf = normalizeString(query.as_of) || todayKey();
    if (!isDateKey(asOf)) {
      return respond(context, 400, { message: 'invalid_as_of_date' });
    }
    const plainKeys = requestedKeys.filter((key) => !isDatedSettingKey(key));
    const datedKeys = requestedKeys.length ? requestedKeys.filter(isDatedSettingKey) : [...DATED_SETTING_KEYS];

    let data = [];
    if (!requestedKeys.length || plainKeys.length) {
      let builder = withOrgScope(supabase, 'Settings', orgId)
        .select(includeMeta ? 'key, settings_value, metadata' : 'key, settings_value');

      if (requestedKeys.length) {
        builder = builder.in('key', plainKeys);
      }

      const { data: plainRows, error } = await builder;

      if (error) {
        context.log?.error?.('settings fetch failed', { message: error.message });
        const mapped = await mapSettingsError(context, supabase, error, 'failed_to_fetch_settings');
        return respondWithTracking(context, req, supabase, mapped.status, mapped.body, { error, orgId, userId });
      }
      data = plainRows || [];
    }

    const settingsMap = {};
    for (const entry of data) {
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      const key = normalizeString(entry.key);
      if (!key || isDatedSettingKey(key)) {
        continue;
      }
      settingsMap[key] = includeMeta
        ? { value: entry.settings_value ?? null, metadata: entry.metadata ?? null }
        : (entry.settings_value ?? null);
    }

    let datedRows = [];
    if (datedKeys.length) {
      try {
        datedRows = await loadDatedSettingRows(supabase, orgId, datedKeys);
      } catch (datedError) {
        context.log?.error?.('settings fetch of dated settings failed', { message: datedError?.message });
        const mapped = await mapSettingsError(context, supabase, datedError, 'failed_to_fetch_settings');
        return respondWithTracking(context, req, supabase, mapped.status, mapped.body, { error: datedError, orgId, userId });
      }
    }
    for (const key of datedKeys) {
      const version = resolveSettingOnDate(datedRows, key, asOf);
      if (!version) {
        continue;
      }
      settingsMap[key] = includeMeta
        ? { value: version.settings_value ?? null, metadata: null, effective_date: version.effective_date }
        : (version.settings_value ?? null);
    }

    if (requestedKeys.length) {
      for (const key of requestedKeys) {
        if (!Object.prototype.hasOwnProperty.call(settingsMap, key)) {
          settingsMap[key] = null;
        }
      }
    }

    if (!includeVersions) {
      return respond(context, 200, { settings: settingsMap });
    }
    // Every version of each dated key asked for, newest first: the history a settings screen shows.
    const versions = {};
    for (const key of datedKeys) {
      versions[key] = listSettingVersions(datedRows, key).map((version) => ({
        effective_date: version.effective_date,
        settings_value: version.settings_value,
        notes: version.notes,
        created_at: version.created_at,
      }));
    }
    return respond(context, 200, { settings: settingsMap, as_of: asOf, versions });
  }

  if (method === 'POST') {
    let payload = normalizeSettingsObject(body);
    if (!payload) {
      return respond(context, 400, { message: 'invalid_settings_payload' });
    }

    const typedValidation = validateTypedSettings(payload);
    if (typedValidation.error) {
      return respond(context, 400, { message: typedValidation.error });
    }

    const split = splitDatedEntries(payload, body);
    if (split.error) {
      return respond(context, 400, { message: split.error, key: split.key });
    }
    const datedVersions = split.dated;
    payload = split.plain;

    const sessionFormResult = await applySessionFormVersioning(supabase, orgId, payload);
    if (sessionFormResult.error) {
      if (sessionFormResult.error === 'failed_to_load_session_form_config' && sessionFormResult.supabaseError) {
        const mapped = await mapSettingsError(
          context,
          supabase,
          sessionFormResult.supabaseError,
          'failed_to_load_session_form_config',
        );
        return respondWithTracking(context, req, supabase, mapped.status, mapped.body, { error: sessionFormResult.error, orgId, userId });
      }
      if (sessionFormResult.error !== 'invalid_session_form_config') {
        context.log?.error?.('settings failed to prepare session form config', {
          reason: sessionFormResult.error,
        });
      }
      const status = sessionFormResult.error === 'invalid_session_form_config' ? 400 : 500;
      const message = sessionFormResult.error === 'invalid_session_form_config'
        ? 'invalid session form config'
        : 'failed_to_load_session_form_config';
      return respondWithTracking(context, req, supabase, status, { message }, { error: sessionFormResult.error, orgId, userId });
    }

    payload = sessionFormResult.entries;

    // If metadata provided for session_form_config, enforce cap and merge existing metadata
    try {
      const target = payload.find((p) => p.key === 'session_form_config' && Object.prototype.hasOwnProperty.call(p, 'metadata'));
      if (target) {
        // Read org permissions (organizations.permissions)
        const permissions = await ensureOrgPermissions(supabase, orgId);
        const enabled = permissions && (permissions.session_form_preanswers_enabled === true || permissions.session_form_preanswers_enabled === 'true');
        const capRaw = permissions && permissions.session_form_preanswers_cap;
        const cap = Number.parseInt(String(capRaw ?? '50'), 10);
        const effectiveCap = Number.isFinite(cap) && cap > 0 ? cap : 50;

        const incoming = target.metadata && typeof target.metadata === 'object' ? target.metadata : {};
        const incomingMap = incoming.preconfigured_answers && typeof incoming.preconfigured_answers === 'object' ? incoming.preconfigured_answers : {};

        // Fetch existing metadata to merge
        const { data: existingRow } = await withOrgScope(supabase, 'Settings', orgId)
          .select('metadata')
          .eq('key', 'session_form_config')
          .maybeSingle();
        const existingMeta = existingRow?.metadata && typeof existingRow.metadata === 'object' ? existingRow.metadata : {};

        const merged = { ...existingMeta };
        if (enabled) {
          const normalizedMap = {};
          for (const [qid, list] of Object.entries(incomingMap)) {
            if (!qid || !Array.isArray(list)) continue;
            const unique = [];
            const seen = new Set();
            for (const raw of list) {
              if (typeof raw !== 'string') continue;
              const t = raw.trim();
              if (!t) continue;
              if (seen.has(t)) continue;
              seen.add(t);
              unique.push(t);
              if (unique.length >= effectiveCap) break;
            }
            normalizedMap[qid] = unique;
          }
          merged.preconfigured_answers = normalizedMap;
        } else {
          // Feature disabled: preserve existing metadata; do not write incoming preanswers
        }

        target.metadata = merged;
      }
    } catch (metaError) {
      context.log?.error?.('settings metadata processing failed', { message: metaError?.message });
      // continue without blocking the update
    }

    const { error } = payload.length
      ? await withOrgScope(supabase, 'Settings', orgId)
        .upsert(payload, { onConflict: 'org_id,key' })
      : { error: null };

    if (error) {
      context.log?.error?.('settings upsert failed', { message: error.message });
      const mapped = await mapSettingsError(context, supabase, error, 'failed_to_update_settings');
      return respondWithTracking(context, req, supabase, mapped.status, mapped.body, { error, orgId, userId });
    }

    const { error: datedError } = await saveDatedSettingVersions(supabase, orgId, datedVersions, userId);
    if (datedError) {
      context.log?.error?.('settings dated version upsert failed', { message: datedError.message });
      const mapped = await mapSettingsError(context, supabase, datedError, 'failed_to_update_settings');
      return respondWithTracking(context, req, supabase, mapped.status, mapped.body, { error: datedError, orgId, userId });
    }

    // Audit log
    await logAuditEvent(supabase, {
      orgId,
      userId,
      userEmail: authResult.data.user.email,
      userRole: role,
      actionType: AUDIT_ACTIONS.SETTINGS_UPDATED,
      actionCategory: AUDIT_CATEGORIES.SETTINGS,
      resourceType: 'settings',
      resourceId: orgId,
      details: {
        operation: 'upsert',
        keys: [...payload.map(entry => entry.key), ...datedVersions.map((entry) => entry.key)],
        count: payload.length + datedVersions.length,
        ...(datedVersions.length
          ? { effective_dates: Object.fromEntries(datedVersions.map((entry) => [entry.key, entry.effective_date])) }
          : {}),
      },
    });

    return respond(context, 201, { updated: true, count: payload.length + datedVersions.length });
  }

  if (method === 'PUT' || method === 'PATCH') {
    let payload = normalizeSettingsObject(body);
    if (!payload) {
      return respond(context, 400, { message: 'invalid_settings_payload' });
    }

    const typedValidation = validateTypedSettings(payload);
    if (typedValidation.error) {
      return respond(context, 400, { message: typedValidation.error });
    }

    const split = splitDatedEntries(payload, body);
    if (split.error) {
      return respond(context, 400, { message: split.error, key: split.key });
    }
    const datedVersions = split.dated;
    payload = split.plain;

    // Only a plain setting must already exist to be updated; a dated one always gets a new version.
    const keys = payload.map((entry) => entry.key);
    const { data: existing, error: existingError } = keys.length
      ? await withOrgScope(supabase, 'Settings', orgId)
        .select('key, settings_value')
        .in('key', keys)
      : { data: [], error: null };

    if (existingError) {
      context.log?.error?.('settings lookup failed before update', { message: existingError.message });
      const mapped = await mapSettingsError(context, supabase, existingError, 'failed_to_update_settings');
      return respondWithTracking(context, req, supabase, mapped.status, mapped.body, { error: existingError, orgId, userId });
    }

    const existingMap = new Map();
    for (const row of existing || []) {
      if (!row || typeof row !== 'object') {
        continue;
      }
      const key = normalizeString(row.key);
      if (!key) {
        continue;
      }
      existingMap.set(key, row.settings_value ?? null);
    }

    const existingKeys = new Set(existingMap.keys());
    const missingKeys = keys.filter((key) => !existingKeys.has(key));

    if (missingKeys.length) {
      return respond(context, 404, { message: 'settings_not_found', keys: missingKeys });
    }

    const sessionFormResult = await applySessionFormVersioning(supabase, orgId, payload, existingMap);
    if (sessionFormResult.error) {
      if (sessionFormResult.error === 'failed_to_load_session_form_config' && sessionFormResult.supabaseError) {
        const mapped = await mapSettingsError(
          context,
          supabase,
          sessionFormResult.supabaseError,
          'failed_to_load_session_form_config',
        );
        return respondWithTracking(context, req, supabase, mapped.status, mapped.body, { error: sessionFormResult.error, orgId, userId });
      }
      if (sessionFormResult.error !== 'invalid_session_form_config') {
        context.log?.error?.('settings failed to prepare session form config', {
          reason: sessionFormResult.error,
        });
      }
      const status = sessionFormResult.error === 'invalid_session_form_config' ? 400 : 500;
      const message = sessionFormResult.error === 'invalid_session_form_config'
        ? 'invalid session form config'
        : 'failed_to_load_session_form_config';
      return respondWithTracking(context, req, supabase, status, { message }, { error: sessionFormResult.error, orgId, userId });
    }

    payload = sessionFormResult.entries;

    // If metadata provided for session_form_config, enforce cap and merge existing metadata
    try {
      const target = payload.find((p) => p.key === 'session_form_config' && Object.prototype.hasOwnProperty.call(p, 'metadata'));
      if (target) {
        const permissions = await ensureOrgPermissions(supabase, orgId);
        const enabled = permissions && (permissions.session_form_preanswers_enabled === true || permissions.session_form_preanswers_enabled === 'true');
        const capRaw = permissions && permissions.session_form_preanswers_cap;
        const cap = Number.parseInt(String(capRaw ?? '50'), 10);
        const effectiveCap = Number.isFinite(cap) && cap > 0 ? cap : 50;

        const incoming = target.metadata && typeof target.metadata === 'object' ? target.metadata : {};
        const incomingMap = incoming.preconfigured_answers && typeof incoming.preconfigured_answers === 'object' ? incoming.preconfigured_answers : {};

        const { data: existingRow } = await withOrgScope(supabase, 'Settings', orgId)
          .select('metadata')
          .eq('key', 'session_form_config')
          .maybeSingle();
        const existingMeta = existingRow?.metadata && typeof existingRow.metadata === 'object' ? existingRow.metadata : {};

        const merged = { ...existingMeta };
        if (enabled) {
          const normalizedMap = {};
          for (const [qid, list] of Object.entries(incomingMap)) {
            if (!qid || !Array.isArray(list)) continue;
            const unique = [];
            const seen = new Set();
            for (const raw of list) {
              if (typeof raw !== 'string') continue;
              const t = raw.trim();
              if (!t) continue;
              if (seen.has(t)) continue;
              seen.add(t);
              unique.push(t);
              if (unique.length >= effectiveCap) break;
            }
            normalizedMap[qid] = unique;
          }
          merged.preconfigured_answers = normalizedMap;
        }
        target.metadata = merged;
      }
    } catch (metaError) {
      context.log?.error?.('settings metadata processing failed', { message: metaError?.message });
    }

    const { error } = payload.length
      ? await withOrgScope(supabase, 'Settings', orgId)
        .upsert(payload, { onConflict: 'org_id,key' })
      : { error: null };

    if (error) {
      context.log?.error?.('settings update failed', { message: error.message });
      const mapped = await mapSettingsError(context, supabase, error, 'failed_to_update_settings');
      return respondWithTracking(context, req, supabase, mapped.status, mapped.body, { error, orgId, userId });
    }

    const { error: datedError } = await saveDatedSettingVersions(supabase, orgId, datedVersions, userId);
    if (datedError) {
      context.log?.error?.('settings dated version update failed', { message: datedError.message });
      const mapped = await mapSettingsError(context, supabase, datedError, 'failed_to_update_settings');
      return respondWithTracking(context, req, supabase, mapped.status, mapped.body, { error: datedError, orgId, userId });
    }

    // Audit log
    await logAuditEvent(supabase, {
      orgId,
      userId,
      userEmail: authResult.data.user.email,
      userRole: role,
      actionType: AUDIT_ACTIONS.SETTINGS_UPDATED,
      actionCategory: AUDIT_CATEGORIES.SETTINGS,
      resourceType: 'settings',
      resourceId: orgId,
      details: {
        operation: 'update',
        keys: [...payload.map(entry => entry.key), ...datedVersions.map((entry) => entry.key)],
        count: payload.length + datedVersions.length,
        ...(datedVersions.length
          ? { effective_dates: Object.fromEntries(datedVersions.map((entry) => [entry.key, entry.effective_date])) }
          : {}),
      },
    });

    return respond(context, 200, { updated: true, count: payload.length + datedVersions.length });
  }

  if (method === 'DELETE' && (body?.effective_date !== undefined || query.effective_date !== undefined)) {
    // Cancel one future version of a dated setting: { key, effective_date }. Past and current
    // versions are refused (checkCancelableVersion).
    const cancelKey = normalizeString(body?.key ?? query.key);
    const cancelDate = body?.effective_date ?? query.effective_date;
    const cancelled = await cancelDatedSettingVersion(supabase, orgId, { key: cancelKey, effectiveDate: cancelDate, today: todayKey() });
    if (cancelled.error) {
      if (cancelled.cause) context.log?.error?.('settings cancel version failed', { message: cancelled.cause.message });
      return respondWithTracking(context, req, supabase, cancelled.status || 400, { message: cancelled.error }, { error: cancelled.error, orgId, userId });
    }
    await logAuditEvent(supabase, {
      orgId,
      userId,
      userEmail: authResult.data.user.email,
      userRole: role,
      actionType: AUDIT_ACTIONS.SETTINGS_UPDATED,
      actionCategory: AUDIT_CATEGORIES.SETTINGS,
      resourceType: 'settings',
      resourceId: orgId,
      details: { operation: 'cancel_version', key: cancelled.key, effective_date: cancelled.effectiveDate },
    });
    return respond(context, 200, { cancelled: true, key: cancelled.key, effective_date: cancelled.effectiveDate });
  }

  if (method === 'DELETE') {
    const keysFromBody = collectKeysFromBody(body);
    const keysFromQuery = collectKeysFromQuery(query);
    const keys = Array.from(new Set([...keysFromBody, ...keysFromQuery]));

    if (!keys.length) {
      return respond(context, 400, { message: 'missing_settings_keys' });
    }

    // A dated setting keeps its versions: past months were computed by them.
    const datedKeysToDelete = keys.filter(isDatedSettingKey);
    if (datedKeysToDelete.length) {
      return respond(context, 400, { message: 'dated_setting_cannot_be_deleted', keys: datedKeysToDelete });
    }

    const { data, error } = await withOrgScope(supabase, 'Settings', orgId)
      .delete()
      .in('key', keys)
      .select('key');

    if (error) {
      context.log?.error?.('settings delete failed', { message: error.message });
      const mapped = await mapSettingsError(context, supabase, error, 'failed_to_delete_settings');
      return respondWithTracking(context, req, supabase, mapped.status, mapped.body, { error, orgId, userId });
    }

    if (!data || !data.length) {
      return respond(context, 404, { message: 'settings_not_found' });
    }

    // Audit log
    const deletedKeys = data.map((entry) => entry.key);
    await logAuditEvent(supabase, {
      orgId,
      userId,
      userEmail: authResult.data.user.email,
      userRole: role,
      actionType: AUDIT_ACTIONS.SETTINGS_UPDATED,
      actionCategory: AUDIT_CATEGORIES.SETTINGS,
      resourceType: 'settings',
      resourceId: orgId,
      details: {
        operation: 'delete',
        keys: deletedKeys,
        count: deletedKeys.length,
      },
    });

    return respond(context, 200, { deleted: deletedKeys });
  }

  return respond(context, 405, { message: 'method_not_allowed' }, { Allow: 'GET,POST,PUT,PATCH,DELETE' });
}

