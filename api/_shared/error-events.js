/* eslint-env node */
import { utcDateKey } from './local-time.js';
import { randomBytes } from 'node:crypto';
import { respond } from './org-bff.js';

const RETENTION_DAYS = 90;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
let lastCleanupAt = 0;

function normalizeStatus(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 500;
  return Math.min(599, Math.max(400, Math.floor(parsed)));
}

function normalizeString(value, fallback = '') {
  const text = typeof value === 'string' ? value.trim() : '';
  return text || fallback;
}

export function generateSupportCode(now = new Date()) {
  const stamp = utcDateKey(now).replace(/-/g, '');
  return `ERR-${stamp}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

function readHeader(req, name) {
  const headers = req?.headers || {};
  const target = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) return headers[key];
  }
  return null;
}

function routeFromRequest(req) {
  const rawUrl = String(req?.url || req?.originalUrl || '');
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl, 'https://reinex.local');
    return parsed.pathname.replace(/^\/api\/?/, '') || parsed.pathname;
  } catch {
    return rawUrl.split('?')[0].replace(/^\/api\/?/, '');
  }
}

function sanitizeRequestContext(req) {
  return {
    path: routeFromRequest(req) || null,
    method: String(req?.method || '').toUpperCase() || null,
    user_agent: readHeader(req, 'user-agent') || null,
    forwarded_for: readHeader(req, 'x-forwarded-for') || null,
    request_id: readHeader(req, 'x-ms-client-request-id') || readHeader(req, 'x-request-id') || null,
  };
}

function serializeError(error) {
  if (!error) return {};
  if (error instanceof Error) {
    return {
      name: error.name || 'Error',
      message: error.message || '',
      stack: error.stack || null,
      code: error.code || null,
      details: error.details || null,
      hint: error.hint || null,
    };
  }
  if (typeof error === 'object') {
    return {
      name: error.name || null,
      message: error.message || null,
      stack: error.stack || null,
      code: error.code || null,
      details: error.details || null,
      hint: error.hint || null,
      raw: error,
    };
  }
  return { message: String(error) };
}

function severityForStatus(status) {
  if (status >= 500) return 'error';
  if (status === 401 || status === 403) return 'warning';
  return 'info';
}

async function cleanupExpiredErrorEvents(context, supabase, now = new Date()) {
  const current = now.getTime();
  if (current - lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  lastCleanupAt = current;

  try {
    await supabase
      .from('error_events')
      .delete()
      .lt('expires_at', now.toISOString());
  } catch (error) {
    context?.log?.warn?.('error-events cleanup failed', { message: error?.message });
  }
}

/**
 * Writes the failure that tracking could not save to the operational log: the original error and
 * why tracking failed. It never tries to track again, so a tracking failure cannot recurse.
 */
function logTrackingFailure(context, trackingError, { status, publicMessage, route, method, error }) {
  const log = context?.log;
  const write = typeof log?.error === 'function' ? log.error : log?.warn;
  write?.call(log, 'error-events: tracking failed', {
    trackingError,
    status,
    publicMessage,
    route: route || null,
    method: method || null,
    originalError: serializeError(error),
  });
}

/**
 * Saves a failure to error_events and returns its support code, or null when nothing was saved
 * (no client, or the insert failed). A caller shows a support code to the user only when one is
 * returned, so every code the user sees points to a record that the support search can find.
 */
export async function trackErrorEvent(context, req, supabase, options = {}) {
  const status = normalizeStatus(options.status);
  const now = options.now instanceof Date ? options.now : new Date();
  const supportCode = options.supportCode || generateSupportCode(now);
  const route = normalizeString(options.route, routeFromRequest(req));
  const method = normalizeString(options.method, String(req?.method || '').toUpperCase());
  const publicMessage = normalizeString(options.message, 'internal_error');
  const expiresAt = new Date(now.getTime() + RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

  const logged = { status, publicMessage, route, method, error: options.error };
  if (!supabase?.from) {
    logTrackingFailure(context, 'no_tracking_client', logged);
    return null;
  }

  try {
    await cleanupExpiredErrorEvents(context, supabase, now);
    const { error } = await supabase.from('error_events').insert({
      support_code: supportCode,
      status,
      public_message: publicMessage,
      route: route || null,
      method: method || null,
      org_id: options.orgId || null,
      actor_user_id: options.userId || null,
      severity: options.severity || severityForStatus(status),
      request_context: {
        ...sanitizeRequestContext(req),
        ...(options.requestContext && typeof options.requestContext === 'object' ? options.requestContext : {}),
      },
      internal_error: serializeError(options.error),
      metadata: options.metadata && typeof options.metadata === 'object' ? options.metadata : {},
      created_at: now.toISOString(),
      expires_at: expiresAt,
    });
    if (error) throw error;
  } catch (trackingError) {
    logTrackingFailure(context, String(trackingError?.message || trackingError || 'insert_failed'), logged);
    return null;
  }

  return supportCode;
}

async function sendTrackedError(context, req, supabase, options, publicBody) {
  const status = normalizeStatus(options.status);
  const message = normalizeString(options.message, 'internal_error');
  const errorId = await trackErrorEvent(context, req, supabase, {
    ...options,
    status,
    message,
  });
  const body = publicBody ?? { message };
  if (errorId) body.error_id = errorId;
  return respond(context, status, body, options.headers);
}

export function respondTrackedError(context, req, supabase, options = {}) {
  return sendTrackedError(context, req, supabase, options);
}

// Keep the normal response contract for mixed-status results. Only an actual server
// failure gets a support event. Never forward arbitrary exception text or details.
export function respondWithTracking(context, req, client, status, body, options = {}) {
  if (!(status >= 500 && status <= 599)) return respond(context, status, body, options.headers);
  const code = body?.error || body?.message;
  const message = typeof code === 'string' && /^[a-z][a-z0-9_]{0,99}$/i.test(code)
    ? code : 'internal_error';
  const publicBody = body?.error ? { error: message } : { message };
  if (body?.success === false) publicBody.success = false;
  if (body?.checked_at) publicBody.checked_at = body.checked_at;
  return sendTrackedError(context, req, client, {
    ...options, status, message,
    error: options.error ?? body?.detail ?? body?.message ?? message,
  }, publicBody);
}

export function attachErrorTracking(context, req, supabase, options = {}) {
  if (!context || !supabase?.from) return;
  context.__errorTracking = {
    ...(context.__errorTracking || {}),
    req: req || null,
    supabase,
    orgId: options.orgId || context.__errorTracking?.orgId || null,
    userId: options.userId || context.__errorTracking?.userId || null,
    metadata: {
      ...(context.__errorTracking?.metadata || {}),
      ...(options.metadata && typeof options.metadata === 'object' ? options.metadata : {}),
    },
  };
}

export async function respondTracked(context, status, body, extraHeaders, options = {}) {
  const tracking = context?.__errorTracking || null;
  if (!tracking?.supabase?.from) {
    // attachErrorTracking did not run in this request: answer without a support code, and keep
    // the original error in the operational log instead of losing it.
    logTrackingFailure(context, 'tracking_not_attached', {
      status,
      publicMessage: body?.message || body?.error || null,
      error: options.error,
    });
    return respond(context, status, { message: body?.message || body?.error || 'internal_error' }, extraHeaders);
  }

  const responseBody = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  return respondTrackedError(context, tracking.req, tracking.supabase, {
    ...options,
    status,
    message: responseBody.message || responseBody.error || 'internal_error',
    orgId: options.orgId || tracking.orgId || null,
    userId: options.userId || tracking.userId || null,
    error: options.error || null,
    headers: extraHeaders,
    metadata: {
      ...(tracking.metadata && typeof tracking.metadata === 'object' ? tracking.metadata : {}),
      ...(options.metadata && typeof options.metadata === 'object' ? options.metadata : {}),
      response_body: responseBody,
    },
  });
}
