/* eslint-env node */
/**
 * "Who changed" for history_log (owner decision 2026-12-22).
 *
 * The API reaches the database with the service role, so the database cannot tell which user is
 * behind a request. record_history (database/setup-sql.js, "public.history_log") reads the actor
 * from the x-reinex-actor header, which it accepts only from the service role, and fails a tracked
 * change that has no actor. Every request that may change a tracked table (lessons, participants,
 * HMO authorizations, client settings) writes through a client from createActorClient, created
 * after the user is authenticated. The request id groups the rows one action wrote.
 *
 *   const supabase = createActorClient(adminConfig, { userId, requestId: context.invocationId });
 *   const supabase = createActorClient(adminConfig, { system: 'restore', requestId });
 */
import { createSupabaseAdminClient, readSupabaseAdminConfig } from './supabase-admin.js';

export const HISTORY_ACTOR_HEADER = 'x-reinex-actor';
export const HISTORY_REQUEST_HEADER = 'x-reinex-request-id';

/**
 * history_log is append-only (protect_log_rows). An org purge and a restore replace an org's data,
 * so their clients send this header ('org_purge' or 'restore') to delete the org's history rows.
 */
export const HISTORY_LOG_DELETE_HEADER = 'x-reinex-log-delete';

export function historyLogDeleteOptions(purpose) {
  if (purpose !== 'org_purge' && purpose !== 'restore') {
    throw new Error(`history_log delete purpose must be org_purge or restore, got ${purpose}`);
  }
  return { global: { headers: { [HISTORY_LOG_DELETE_HEADER]: purpose } } };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYSTEM_CODE_PATTERN = /^[a-z0-9_.:-]{1,80}$/;

/**
 * The headers that tell record_history who made the change. Exactly one of userId (a user id) or
 * system (a code such as 'restore') is required; anything else throws, so a missing actor fails in
 * the API before it reaches the database.
 */
export function historyActorHeaders({ userId = null, system = null, requestId = null } = {}) {
  const user = typeof userId === 'string' ? userId.trim() : '';
  const code = typeof system === 'string' ? system.trim() : '';
  if (Boolean(user) === Boolean(code)) {
    throw new Error('history_actor_required: pass exactly one of userId or system');
  }
  if (user && !UUID_PATTERN.test(user)) throw new Error('history_actor_invalid_user');
  if (code && !SYSTEM_CODE_PATTERN.test(code)) throw new Error('history_actor_invalid_system');
  const headers = { [HISTORY_ACTOR_HEADER]: user ? `user:${user}` : `system:${code}` };
  const request = typeof requestId === 'string' ? requestId.trim().slice(0, 120) : '';
  if (request) headers[HISTORY_REQUEST_HEADER] = request;
  return headers;
}

/**
 * A service-role client whose every request carries the actor and the request id. `source` is a
 * Supabase admin config ({ supabaseUrl, serviceRoleKey }) or the environment it is read from.
 */
export function createActorClient(source, actor, options = {}) {
  const config = source?.supabaseUrl && source?.serviceRoleKey ? source : readSupabaseAdminConfig(source);
  const { global: globalOptions = {}, ...rest } = options;
  return createSupabaseAdminClient(config, {
    ...rest,
    global: {
      ...globalOptions,
      headers: { ...(globalOptions.headers ?? {}), ...historyActorHeaders(actor) },
    },
  });
}
