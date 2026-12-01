/* eslint-env node */
/**
 * system-admin-store — generic CRUD store for admin-console modules.
 *
 * Replaces per-browser localStorage for Incidents, Knowledge Base,
 * Future Ideas, and Compliance Requests so all system admins share
 * the same data regardless of browser or machine.
 *
 * GET    ?module=<name>                           → list all records
 * POST   { module, record_id, data }              → upsert by record_id
 * DELETE ?module=<name>&record_id=<id>            → delete one record
 *
 * Returns 501 if the admin_data table doesn't exist yet (setup-sql.js
 * not yet re-run), so the frontend can gracefully fall back to localStorage.
 */
import { resolveBearerAuthorization } from '../_shared/http.js';
import { createSupabaseAdminClient, readSupabaseAdminConfig } from '../_shared/supabase-admin.js';
import { ensureSystemAdmin, normalizeString, readEnv, respond, parseRequestBody } from '../_shared/org-bff.js';
import { respondTrackedError, respondWithTracking } from '../_shared/error-events.js';

const ALLOWED_MODULES = new Set(['incidents', 'knowledge_base', 'future_ideas', 'compliance', 'announcements']);

function isTableMissingError(error) {
  if (!error) return false;
  const msg = String(error.message || error.details || '').toLowerCase();
  return (
    msg.includes('relation') && msg.includes('does not exist') ||
    msg.includes('admin_data') ||
    String(error.code || '') === '42P01'
  );
}

async function respondTrackedStoreError(context, req, supabase, status, message, error, metadata = {}) {
  return respondTrackedError(context, req, supabase, {
    status,
    message,
    error,
    userId: metadata.userId || null,
    metadata: {
      endpoint: 'system-admin-store',
      ...metadata,
    },
  });
}

// ---------------------------------------------------------------------------
// GET — list all records for a module
// ---------------------------------------------------------------------------
async function handleGet(context, req, supabase, admin) {
  const module = normalizeString(req?.query?.module);
  if (!module || !ALLOWED_MODULES.has(module)) {
    return respond(context, 400, { message: 'invalid_module' });
  }

  const { data, error } = await supabase
    .from('admin_data')
    .select('id, record_id, data, created_by, created_at, updated_at')
    .eq('module', module)
    .order('created_at', { ascending: false });

  if (error) {
    if (isTableMissingError(error)) {
      return respondTrackedStoreError(context, req, supabase, 501, 'table_not_found', error, {
        action: 'list_admin_data',
        userId: admin?.userId || null,
        module,
        table: 'admin_data',
        operation: 'select',
      });
    }
    context.log?.error?.('system-admin-store GET: query failed', { message: error.message, module });
    return respondTrackedStoreError(context, req, supabase, 500, 'query_failed', error, {
      action: 'list_admin_data',
      userId: admin?.userId || null,
      module,
      table: 'admin_data',
      operation: 'select',
    });
  }

  // Return the `data` JSONB blob directly — it contains the full record as
  // stored by the frontend (identical shape to the old localStorage records).
  const records = (data || []).map((row) => ({
    ...(row.data || {}),
    id: row.record_id, // ensure id field matches the record_id
    _meta: { db_id: row.id, created_by: row.created_by, created_at: row.created_at, updated_at: row.updated_at },
  }));

  return respond(context, 200, {
    module,
    records,
    count: records.length,
    requested_at: new Date().toISOString(),
  });
}

// ---------------------------------------------------------------------------
// POST — upsert a record (insert or replace by module + record_id)
// ---------------------------------------------------------------------------
async function handlePost(context, req, supabase, admin) {
  const body = await parseRequestBody(req);

  const module = normalizeString(body?.module);
  if (!module || !ALLOWED_MODULES.has(module)) {
    return respond(context, 400, { message: 'invalid_module' });
  }

  const recordId = normalizeString(body?.record_id);
  if (!recordId) {
    return respond(context, 400, { message: 'record_id_required' });
  }

  const data = body?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return respond(context, 400, { message: 'data_must_be_object' });
  }

  const { data: result, error } = await supabase
    .from('admin_data')
    .upsert(
      {
        module,
        record_id: recordId,
        data,
        created_by: admin.userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'module,record_id', ignoreDuplicates: false },
    )
    .select('id, record_id, created_at, updated_at')
    .single();

  if (error) {
    if (isTableMissingError(error)) {
      return respondTrackedStoreError(context, req, supabase, 501, 'table_not_found', error, {
        action: 'upsert_admin_data',
        userId: admin.userId,
        module,
        recordId,
        table: 'admin_data',
        operation: 'upsert',
      });
    }
    context.log?.error?.('system-admin-store POST: upsert failed', { message: error.message, module, recordId });
    return respondTrackedStoreError(context, req, supabase, 500, 'upsert_failed', error, {
      action: 'upsert_admin_data',
      userId: admin.userId,
      module,
      recordId,
      table: 'admin_data',
      operation: 'upsert',
    });
  }

  return respond(context, 200, {
    record: { db_id: result.id, record_id: result.record_id, created_at: result.created_at, updated_at: result.updated_at },
  });
}

// ---------------------------------------------------------------------------
// DELETE — remove a record
// ---------------------------------------------------------------------------
async function handleDelete(context, req, supabase, admin) {
  const module = normalizeString(req?.query?.module);
  if (!module || !ALLOWED_MODULES.has(module)) {
    return respond(context, 400, { message: 'invalid_module' });
  }

  const recordId = normalizeString(req?.query?.record_id);
  if (!recordId) {
    return respond(context, 400, { message: 'record_id_required' });
  }

  const { error } = await supabase
    .from('admin_data')
    .delete()
    .eq('module', module)
    .eq('record_id', recordId);

  if (error) {
    if (isTableMissingError(error)) {
      return respondTrackedStoreError(context, req, supabase, 501, 'table_not_found', error, {
        action: 'delete_admin_data',
        userId: admin?.userId || null,
        module,
        recordId,
        table: 'admin_data',
        operation: 'delete',
      });
    }
    context.log?.error?.('system-admin-store DELETE: failed', { message: error.message, module, recordId });
    return respondTrackedStoreError(context, req, supabase, 500, 'delete_failed', error, {
      action: 'delete_admin_data',
      userId: admin?.userId || null,
      module,
      recordId,
      table: 'admin_data',
      operation: 'delete',
    });
  }

  return respond(context, 200, { deleted: true, record_id: recordId });
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
export default async function systemAdminStore(context, req) {
  const method = String(req.method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'DELETE'].includes(method)) {
    return respond(context, 405, { message: 'method_not_allowed' });
  }

  const env = readEnv(context);
  const adminConfig = readSupabaseAdminConfig(env);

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

  try {
    if (method === 'GET') return await handleGet(context, req, supabase, admin);
    if (method === 'POST') return await handlePost(context, req, supabase, admin);
    return await handleDelete(context, req, supabase, admin);
  } catch (error) {
    context.log?.error?.('system-admin-store: unexpected error', { message: error?.message });
    return respondTrackedStoreError(context, req, supabase, 500, 'internal_error', error, {
      action: 'unhandled_endpoint_failure',
      userId: admin?.userId || null,
      method,
    });
  }
}
