/* eslint-env node */
import { respondWithTracking, respondTrackedError } from '../_shared/error-events.js';
import { resolveBearerAuthorization } from '../_shared/http.js';
import { createSupabaseAdminClient, readSupabaseAdminConfig } from '../_shared/supabase-admin.js';
import { readEnv, respond as _respond } from '../_shared/org-bff.js';

function respond(context, status, body, extraHeaders = {}) {
  return _respond(context, status, body, { 'Cache-Control': 'no-store', ...extraHeaders });
}

function mapOrganizationRecord(record, membership) {
  if (!record || !membership) {
    return null;
  }

  // Strip sensitive credentials from storage profile for non-admin users
  let storageProfile = record.storage_profile ?? null;
  const userRole = membership?.role || 'member';
  const isAdmin = userRole === 'admin' || userRole === 'owner';
  
  if (storageProfile && !isAdmin && storageProfile.mode === 'byos' && storageProfile.byos) {
    // Non-admin: Remove sensitive credentials
    storageProfile = {
      ...storageProfile,
      byos: {
        provider: storageProfile.byos.provider,
        endpoint: storageProfile.byos.endpoint,
        bucket: storageProfile.byos.bucket,
        region: storageProfile.byos.region,
        validated_at: storageProfile.byos.validated_at,
        // Credentials intentionally omitted for non-admin users
      },
    };
    // Remove encrypted credentials marker if present
    delete storageProfile.byos._encrypted;
    delete storageProfile.byos._credentials;
  }

  return {
    id: record.id,
    name: record.name,
    slug: record.slug || null,
    policy_links: Array.isArray(record.policy_links) ? record.policy_links : [],
    legal_settings: record.legal_settings || {},
    verified_at: record.verified_at || null,
    created_at: record.created_at,
    updated_at: record.updated_at,
    membership: {
      id: membership.id,
      org_id: membership.org_id,
      role: membership.role || 'member',
      user_id: membership.user_id,
      created_at: membership.created_at,
    },
    permissions: record.permissions ?? {},
    storage_profile: storageProfile,
  };
}

function mapInviteRecord(record, organization) {
  if (!record) {
    return null;
  }

  const normalizedOrganization = organization
    ? {
        id: organization.id,
        name: organization.name,
      }
    : null;

  return {
    id: record.id,
    org_id: record.org_id || organization?.id || null,
    email: typeof record.email === 'string' ? record.email.toLowerCase() : null,
    token: record.token || null,
    status: record.status || 'pending',
    invited_by: record.invited_by || null,
    created_at: record.created_at,
    expires_at: record.expires_at || null,
    organization: normalizedOrganization,
  };
}

export default async function userContext(context, req) {
  const env = readEnv(context);
  const adminConfig = readSupabaseAdminConfig(env);
  const { supabaseUrl, serviceRoleKey } = adminConfig;

  if (!supabaseUrl || !serviceRoleKey) {
    context.log?.error?.('user-context missing Supabase admin credentials');
    return respondTrackedError(context, req, null, { status: 500, message: 'server_misconfigured', headers: { 'Cache-Control': 'no-store' } });
  }

  if (String(req.method || 'GET').toUpperCase() !== 'GET') {
    return respond(context, 405, { message: 'method_not_allowed' });
  }

  const authorization = resolveBearerAuthorization(req);
  if (!authorization?.token) {
    context.log?.warn?.('user-context missing bearer token');
    return respond(context, 401, { message: 'missing_bearer' });
  }

  const supabase = createSupabaseAdminClient(adminConfig);

  let authResult;
  try {
    authResult = await supabase.auth.getUser(authorization.token);
  } catch (error) {
    context.log?.error?.('user-context getUser failed', { message: error?.message });
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  if (authResult.error || !authResult.data?.user?.id) {
    context.log?.warn?.('user-context token could not be resolved');
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  const userId = authResult.data.user.id;
  const userEmail = typeof authResult.data.user.email === 'string'
    ? authResult.data.user.email.toLowerCase()
    : null;

  let profileResponse;
  try {
    profileResponse = await supabase
      .from('profiles')
      .select('can_create_organizations, max_owned_organizations, is_system_admin')
      .eq('id', userId)
      .maybeSingle();
  } catch (error) {
    context.log?.error?.('user-context profile query failed', { message: error?.message, userId });
    return respondTrackedError(context, req, supabase, { status: 500, message: 'failed_to_load_profile', error, userId, headers: { 'Cache-Control': 'no-store' } });
  }

  if (profileResponse.error) {
    const status = profileResponse.error.status || 500;
    context.log?.error?.('user-context profile query error', { status, userId });
    return respondWithTracking(context, req, supabase, status, { message: 'failed_to_load_profile' }, { error: profileResponse.error, userId, headers: { 'Cache-Control': 'no-store' } });
  }

  const profile = profileResponse.data || {};
  const canCreateOrganizations = Boolean(profile.is_system_admin || profile.can_create_organizations);
  const maxOwnedOrganizations = Number.isInteger(profile.max_owned_organizations)
    ? profile.max_owned_organizations
    : null;

  let membershipsResponse;
  let invitesResponse;
  try {
    membershipsResponse = await supabase
      .from('org_memberships')
      .select('id, org_id, user_id, role, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: true });

    if (userEmail) {
      invitesResponse = await supabase
        .from('org_invitations')
        .select('id, org_id, email, token, status, invited_by, created_at, expires_at')
        .eq('email', userEmail)
        .in('status', ['pending', 'sent'])
        .order('created_at', { ascending: true });
    } else {
      invitesResponse = { data: [], error: null };
    }
  } catch (error) {
    context.log?.error?.('user-context primary queries failed', { message: error?.message, userId });
    return respondTrackedError(context, req, supabase, { status: 500, message: 'failed_to_load_memberships', error, userId, headers: { 'Cache-Control': 'no-store' } });
  }

  if (membershipsResponse.error) {
    const status = membershipsResponse.error.status || 500;
    context.log?.error?.('user-context memberships query error', { status, userId });
    return respondWithTracking(context, req, supabase, status, { message: 'failed_to_load_memberships' }, { error: membershipsResponse.error, userId, headers: { 'Cache-Control': 'no-store' } });
  }

  if (invitesResponse.error) {
    const status = invitesResponse.error.status || 500;
    context.log?.error?.('user-context invites query error', { status, userId });
    return respondWithTracking(context, req, supabase, status, { message: 'failed_to_load_invitations' }, { error: invitesResponse.error, userId, headers: { 'Cache-Control': 'no-store' } });
  }

  const memberships = Array.isArray(membershipsResponse.data) ? membershipsResponse.data : [];
  const invites = Array.isArray(invitesResponse.data) ? invitesResponse.data : [];

  const orgIds = new Set();
  for (const membership of memberships) {
    if (membership?.org_id) {
      orgIds.add(membership.org_id);
    }
  }
  for (const invite of invites) {
    if (invite?.org_id) {
      orgIds.add(invite.org_id);
    }
  }

  let organizationsResponse = { data: [], error: null };

  if (orgIds.size > 0) {
    const idsArray = Array.from(orgIds);
    try {
      organizationsResponse = await supabase
        .from('organizations')
        .select(
          'id, name, slug, policy_links, legal_settings, verified_at, created_at, updated_at, permissions, storage_profile',
        )
        .in('id', idsArray);
    } catch (error) {
      context.log?.error?.('user-context enrichment queries failed', { message: error?.message, userId });
      return respondTrackedError(context, req, supabase, { status: 500, message: 'failed_to_load_organizations', error, userId, headers: { 'Cache-Control': 'no-store' } });
    }

    if (organizationsResponse.error) {
      const status = organizationsResponse.error.status || 500;
      context.log?.error?.('user-context organizations query error', { status, userId });
      return respondWithTracking(context, req, supabase, status, { message: 'failed_to_load_organizations' }, { error: organizationsResponse.error, userId, headers: { 'Cache-Control': 'no-store' } });
    }
  }

  const organizationsData = Array.isArray(organizationsResponse.data) ? organizationsResponse.data : [];

  const organizationMap = new Map(organizationsData.map((org) => [org.id, org]));

  const normalizedOrganizations = memberships
    .map((membership) => {
      const organization = organizationMap.get(membership.org_id);
      return mapOrganizationRecord(organization, membership);
    })
    .filter(Boolean);

  const normalizedInvites = invites
    .map((invite) => {
      const organization = organizationMap.get(invite.org_id);
      return mapInviteRecord(invite, organization);
    })
    .filter(Boolean);

  context.log?.info?.('user-context loaded memberships', {
    userId,
    membershipCount: normalizedOrganizations.length,
    inviteCount: normalizedInvites.length,
  });

  return respond(context, 200, {
    organizations: normalizedOrganizations,
    incomingInvites: normalizedInvites,
    canCreateOrganizations,
    maxOwnedOrganizations,
  });
}
