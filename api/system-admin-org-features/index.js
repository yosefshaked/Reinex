/* eslint-env node */
/**
 * The org's features in the system admin console (Organizations → Features tab).
 *
 *   GET  ?org_id=<uuid>                      the catalog rows with the org's values.
 *   POST { org_id, key, value }              sets one feature; answers with the rows after it.
 *
 * The rows and the explanations come from api/_shared/org-features.js; a write goes through
 * setOrgPermission, which writes the audit row.
 */
import { resolveBearerAuthorization } from '../_shared/http.js';
import { createSupabaseAdminClient, readSupabaseAdminConfig } from '../_shared/supabase-admin.js';
import { ensureSystemAdmin, isValidOrgId, normalizeString, parseRequestBody, readEnv, respond } from '../_shared/org-bff.js';
import { respondTrackedError, respondWithTracking } from '../_shared/error-events.js';
import { buildOrgFeatureRows, setOrgPermission, validateOrgFeatureValue } from '../_shared/org-features.js';

async function loadRows(supabase, orgId) {
  const [orgResult, registryResult] = await Promise.all([
    supabase.from('organizations').select('id, permissions').eq('id', orgId).maybeSingle(),
    supabase.from('permission_registry').select('permission_key, default_value'),
  ]);
  if (orgResult.error) throw orgResult.error;
  if (registryResult.error) throw registryResult.error;
  if (!orgResult.data) return null;
  const defaults = Object.fromEntries((registryResult.data ?? []).map((row) => [row.permission_key, row.default_value]));
  return buildOrgFeatureRows(orgResult.data.permissions, defaults);
}

export default async function systemAdminOrgFeatures(context, req) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST') {
    return respond(context, 405, { message: 'method_not_allowed' });
  }

  const adminConfig = readSupabaseAdminConfig(readEnv(context));
  if (!adminConfig.supabaseUrl || !adminConfig.serviceRoleKey) {
    return respondTrackedError(context, req, null, { status: 500, message: 'server_misconfigured' });
  }
  const authorization = resolveBearerAuthorization(req);
  if (!authorization?.token) {
    return respond(context, 401, { message: 'missing_bearer_token' });
  }
  const supabase = createSupabaseAdminClient(adminConfig);

  let admin;
  try {
    admin = await ensureSystemAdmin(req, supabase, authorization, { context });
  } catch (error) {
    return respondWithTracking(context, req, supabase, error?.statusCode || 403, { message: error?.message || 'forbidden' }, { error });
  }

  const body = method === 'POST' ? parseRequestBody(req) : {};
  const orgId = normalizeString(method === 'POST' ? body?.org_id : req.query?.org_id);
  if (!isValidOrgId(orgId)) {
    return respond(context, 400, { message: 'org_id_required' });
  }

  try {
    if (method === 'POST') {
      const key = normalizeString(body?.key);
      const checked = validateOrgFeatureValue(key, body?.value);
      if (!checked.ok) {
        return respond(context, 400, { message: checked.code });
      }
      const written = await setOrgPermission(supabase, {
        orgId, key, value: checked.value, admin, source: 'system-admin-org-features',
      });
      if (!written) {
        return respond(context, 404, { message: 'org_not_found' });
      }
    }

    const features = await loadRows(supabase, orgId);
    if (!features) {
      return respond(context, 404, { message: 'org_not_found' });
    }
    return respond(context, 200, { features });
  } catch (error) {
    if (error?.code === 'permission_write_conflict') {
      return respond(context, 409, { message: 'permission_write_conflict' });
    }
    context.log?.error?.('system-admin-org-features failed', { message: error?.message, orgId });
    return respondTrackedError(context, req, supabase, {
      status: 500,
      message: method === 'POST' ? 'failed_to_save_feature' : 'failed_to_load_features',
      error,
      orgId,
    });
  }
}
