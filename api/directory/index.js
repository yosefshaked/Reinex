/* eslint-env node */
import { resolveBearerAuthorization } from '../_shared/http.js';
import { readEnv, respond as _respond } from '../_shared/org-bff.js';
import { createSupabaseAdminClient, readSupabaseAdminConfig } from '../_shared/supabase-admin.js';
import { getAuthUsersByIds } from '../_shared/auth-users.js';
import { buildAccountDisplayName } from '../_shared/account-profile.js';
import { attachErrorTracking, respondTracked, respondTrackedError } from '../_shared/error-events.js';

function resolveAdminConfig(context) {
  return readSupabaseAdminConfig(readEnv(context));
}

function getAdminClient(context) {
  const config = resolveAdminConfig(context);
  if (!config.supabaseUrl || !config.serviceRoleKey) {
    return { client: null, error: new Error('missing_admin_credentials') };
  }
  return { client: createSupabaseAdminClient(config), error: null };
}

function respond(context, status, body, extraHeaders = {}) {
  return _respond(context, status, body, { 'Cache-Control': 'no-store', ...extraHeaders });
}

async function respondTrackedDirectoryError(context, status, message, error, metadata = {}) {
  return respondTracked(context, status, { message }, undefined, {
    error,
    metadata,
    orgId: metadata.orgId || null,
    userId: metadata.userId || metadata.actorUserId || null,
  });
}

function normalizeUuid(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidPattern.test(trimmed)) {
    return null;
  }
  return trimmed.toLowerCase();
}

async function getAuthenticatedUser(context, req, supabase) {
  const authorization = resolveBearerAuthorization(req);
  if (!authorization?.token) {
    respond(context, 401, { message: 'missing_bearer' });
    return null;
  }
  let authResult;
  try {
    authResult = await supabase.auth.getUser(authorization.token);
  } catch (error) {
    context.log?.warn?.('directory failed to validate bearer token', { message: error?.message });
    respond(context, 401, { message: 'invalid_or_expired_token' });
    return null;
  }
  if (authResult.error || !authResult.data?.user?.id) {
    respond(context, 401, { message: 'invalid_or_expired_token' });
    return null;
  }
  const user = authResult.data.user;
  return {
    id: user.id,
    email: typeof user.email === 'string' ? user.email.toLowerCase() : null,
  };
}

async function requireOrgMembership(context, supabase, orgId, userId) {
  const membershipResult = await supabase
    .from('org_memberships')
    .select('id, role')
    .eq('org_id', orgId)
    .eq('user_id', userId)
    .maybeSingle();

  if (membershipResult.error) {
    context.log?.error?.('directory failed to verify membership', {
      orgId,
      userId,
      message: membershipResult.error.message,
    });
    await respondTrackedDirectoryError(context, 500, 'failed_to_verify_membership', membershipResult.error, {
      action: 'verify_membership',
      orgId,
      userId,
      table: 'org_memberships',
      operation: 'select',
    });
    return null;
  }

  if (!membershipResult.data) {
    respond(context, 403, { message: 'forbidden' });
    return null;
  }

  return membershipResult.data;
}

function logSupabaseQueryFailure(context, req, userId, stage, error) {
  const payload = {
    message: `Directory: Supabase query failed while ${stage}.`,
    context: {
      invocationId: context.invocationId,
      method: req?.method,
      url: req?.url,
      query: req?.query,
    },
    user: userId ? { id: userId } : undefined,
    error: {
      message: error?.message,
      code: error?.code,
      details: error?.details,
      hint: error?.hint,
    },
  };

  if (typeof context.log?.error === 'function') {
    context.log.error(payload);
  } else if (typeof context.log === 'function') {
    context.log(payload);
  } else {
    console.error(payload);
  }
}

async function fetchOrgMembers(context, req, supabase, orgId, userId) {
  try {
    const membershipsResult = await supabase
      .from('org_memberships')
      .select('id, org_id, user_id, role, created_at')
      .eq('org_id', orgId)
      .order('created_at', { ascending: true });

    if (membershipsResult.error) {
      logSupabaseQueryFailure(context, req, userId, 'fetching membership rows', membershipsResult.error);
      await respondTrackedDirectoryError(context, 500, 'failed_to_load_members', membershipsResult.error, {
        action: 'fetch_membership_rows',
        orgId,
        userId,
        table: 'org_memberships',
        operation: 'select',
      });
      return null;
    }

    const memberships = Array.isArray(membershipsResult.data) ? membershipsResult.data : [];
    const userIds = Array.from(
      new Set(
        memberships
          .map((membership) => membership.user_id)
          .filter((value) => typeof value === 'string' && value.trim().length > 0),
      ),
    );

    let profiles = [];
    let authUsersById = new Map();
    if (userIds.length > 0) {
      const profilesResult = await supabase
        .from('profiles')
        .select('id, first_name, last_name, phone')
        .in('id', userIds);

      if (profilesResult.error) {
        logSupabaseQueryFailure(context, req, userId, 'fetching member profiles', profilesResult.error);
        await respondTrackedDirectoryError(context, 500, 'failed_to_load_members', profilesResult.error, {
          action: 'fetch_member_profiles',
          orgId,
          userId,
          memberCount: userIds.length,
          table: 'profiles',
          operation: 'select',
        });
        return null;
      }

      profiles = Array.isArray(profilesResult.data) ? profilesResult.data : [];

      try {
        authUsersById = await getAuthUsersByIds(supabase, userIds);
      } catch (error) {
        logSupabaseQueryFailure(context, req, userId, 'fetching member auth users', error);
        await respondTrackedDirectoryError(context, 500, 'failed_to_load_members', error, {
          action: 'fetch_member_auth_users',
          orgId,
          userId,
          memberCount: userIds.length,
          provider: 'supabase_auth_admin',
        });
        return null;
      }
    }

    const profileMap = new Map(profiles.map((profile) => [profile.id, profile]));

    return memberships.map((membership) => ({
      ...membership,
      profile: (() => {
        const profile = profileMap.get(membership.user_id) ?? null;
        const authUser = authUsersById.get(membership.user_id) ?? null;
        if (!profile && !authUser) {
          return null;
        }
        return {
          id: membership.user_id,
          first_name: profile?.first_name || null,
          last_name: profile?.last_name || null,
          full_name: buildAccountDisplayName({
            profile,
            authUser,
            email: authUser?.email,
          }) || null,
          email: typeof authUser?.email === 'string' ? authUser.email.toLowerCase() : null,
          phone: profile?.phone || null,
        };
      })(),
    }));
  } catch (error) {
    logSupabaseQueryFailure(context, req, userId, 'fetching members', error);
    await respondTrackedDirectoryError(context, 500, 'failed_to_load_members', error, {
      action: 'fetch_org_members',
      orgId,
      userId,
    });
    return null;
  }
}

async function fetchPendingInvitations(context, req, supabase, orgId, userId) {
  try {
    const result = await supabase
      .from('org_invitations')
      .select(
        'id, org_id, email, status, invited_by, created_at, expires_at, organization:organizations(id, name)',
      )
      .eq('org_id', orgId)
      .in('status', ['pending', 'sent'])
      .order('created_at', { ascending: true });

    if (result.error) {
      logSupabaseQueryFailure(context, req, userId, 'fetching invitations', result.error);
      await respondTrackedDirectoryError(context, 500, 'failed_to_load_invitations', result.error, {
        action: 'fetch_pending_invitations',
        orgId,
        userId,
        table: 'org_invitations',
        operation: 'select',
      });
      return null;
    }

    return Array.isArray(result.data) ? result.data : [];
  } catch (error) {
    logSupabaseQueryFailure(context, req, userId, 'fetching invitations', error);
    await respondTrackedDirectoryError(context, 500, 'failed_to_load_invitations', error, {
      action: 'fetch_pending_invitations',
      orgId,
      userId,
    });
    return null;
  }
}

export default async function directory(context, req) {
  const { client: supabase, error } = getAdminClient(context);
  if (error || !supabase) {
    context.log?.error?.('directory missing admin credentials', { message: error?.message });
    return respondTrackedError(context, req, supabase, { status: 500, message: 'missing_admin_credentials', error, headers: { 'Cache-Control': 'no-store' } });
  }

  const authUser = await getAuthenticatedUser(context, req, supabase);
  if (!authUser) {
    return;
  }

  const orgId = normalizeUuid(req.query?.orgId ?? req.query?.org_id);
  if (!orgId) {
    respond(context, 400, { message: 'missing_orgid' });
    return;
  }

  attachErrorTracking(context, req, supabase, {
    orgId,
    userId: authUser.id,
    metadata: { endpoint: 'directory' },
  });

  const membership = await requireOrgMembership(context, supabase, orgId, authUser.id);
  if (!membership) {
    return;
  }

  const members = await fetchOrgMembers(context, req, supabase, orgId, authUser.id);
  if (!members) {
    return;
  }

  const invitations = await fetchPendingInvitations(context, req, supabase, orgId, authUser.id);
  if (!invitations) {
    return;
  }

  respond(context, 200, {
    members,
    invitations,
  });
}
