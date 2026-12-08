/* eslint-env node */
import { respondWithTracking, respondTrackedError } from '../_shared/error-events.js';
import { resolveBearerAuthorization } from '../_shared/http.js';
import { createSupabaseAdminClient, readSupabaseAdminConfig } from '../_shared/supabase-admin.js';
import { readEnv, respond } from '../_shared/org-bff.js';

function normalizeMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value;
}

export default async function (context, req) {
  const env = readEnv(context);
  const adminConfig = readSupabaseAdminConfig(env);
  const { supabaseUrl, serviceRoleKey } = adminConfig;

  if (!supabaseUrl || !serviceRoleKey) {
    context.log?.error?.('users-me missing Supabase admin credentials');
    return respondTrackedError(context, req, null, { status: 500, message: 'server_misconfigured' });
  }

  const authorization = resolveBearerAuthorization(req);
  const hasBearer = Boolean(authorization?.token);

  if (!hasBearer) {
    context.log?.warn?.('users-me missing bearer token');
    return respond(context, 401, { message: 'missing_bearer' });
  }

  const supabase = createSupabaseAdminClient(adminConfig);

  let authResult;
  try {
    authResult = await supabase.auth.getUser(authorization.token);
  } catch (error) {
    context.log?.error?.('users-me getUser threw', { message: error?.message });
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  if (authResult.error || !authResult.data?.user?.id) {
    context.log?.warn?.('users-me failed to resolve user from token', {
      hasBearer,
      status: 401,
    });
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  const userId = authResult.data.user.id;

  let adminResult;
  try {
    adminResult = await supabase.auth.admin.getUserById(userId);
  } catch (error) {
    context.log?.error?.('users-me admin lookup failed', {
      userId,
      message: error?.message,
    });
    return respondTrackedError(context, req, supabase, { status: 500, message: 'failed_to_load_user', error, userId });
  }

  if (adminResult.error) {
    const status = adminResult.error?.status ?? 500;
    context.log?.warn?.('users-me admin lookup error', {
      userId,
      status,
    });
    if (status === 404) {
      return respond(context, 404, { message: 'user_not_found' });
    }
    return respondWithTracking(context, req, supabase, status, { message: 'failed_to_load_user' }, { error: adminResult.error, userId });
  }

  const user = adminResult.data?.user;
  if (!user?.id) {
    context.log?.warn?.('users-me admin lookup returned no user', { userId });
    return respond(context, 404, { message: 'user_not_found' });
  }

  const metadata = normalizeMetadata(user.raw_user_meta_data) ?? normalizeMetadata(user.user_metadata);

  context.log?.info?.('users-me resolved user', { userId });
  return respond(context, 200, {
    id: user.id,
    email: user.email ?? null,
    raw_user_meta_data: metadata,
  });
}
