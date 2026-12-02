import { resolveBearerAuthorization } from '../_shared/http.js';
import { createSupabaseAdminClient, readSupabaseAdminConfig } from '../_shared/supabase-admin.js';
import { ensureMembership, readEnv, respond, withOrgScope } from '../_shared/org-bff.js';
import { validateIsraeliPhone, coerceOptionalString, coerceOptionalEmail } from '../_shared/student-validation.js';
import { attachErrorTracking, respondTracked, respondWithTracking } from '../_shared/error-events.js';

function respondGuardiansError(context, status, message, error, metadata = {}) {
  return respondTracked(context, status, { message }, undefined, {
    error,
    metadata,
  });
}

function normalizeStoredText(value) {
  if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'value')) {
    return typeof value.value === 'string' ? value.value : value.value ?? null;
  }
  if (typeof value === 'string') {
    return value;
  }
  return value ?? null;
}

/**
 * Guardians API - Manage legal guardians/parents
 * 
 * GET    /api/guardians          - List all guardians for organization
 * POST   /api/guardians          - Create new guardian
 * PUT    /api/guardians/:id      - Update guardian
 * DELETE /api/guardians/:id      - Delete guardian (requires no linked client profiles)
 */
export default async function handler(context, req) {
  // Read environment and get Supabase admin config
  const env = readEnv(context);
  const adminConfig = readSupabaseAdminConfig(env);

  if (!adminConfig.supabaseUrl || !adminConfig.serviceRoleKey) {
    context.log?.error?.('[guardians] Missing Supabase admin credentials');
    return respondWithTracking(context, req, null, 500, { error: 'server_misconfigured' });
  }

  // Extract auth token
  const authorization = resolveBearerAuthorization(req);
  if (!authorization?.token) {
    return respond(context, 401, { error: 'missing_auth' });
  }
  const token = authorization.token;

  // Create the Supabase admin (service-role) client, with cache control
  const supabase = createSupabaseAdminClient(adminConfig, {
    global: { headers: { 'Cache-Control': 'no-store' } }
  });

  // Verify user
  let authResult;
  try {
    authResult = await supabase.auth.getUser(token);
  } catch (authError) {
    context.log?.error?.('guardians auth.getUser failed', { message: authError.message });
    return respond(context, 401, { message: 'invalid_token' });
  }

  if (authResult.error || !authResult.data?.user?.id) {
    context.log.warn('[guardians] Invalid token');
    return respond(context, 401, { error: 'invalid_token' });
  }
  const userId = authResult.data.user.id;

  // Get org_id from query or body
  const orgId = req.query.org_id || req.body?.org_id;
  if (!orgId) {
    return respond(context, 400, { error: 'missing_org_id' });
  }

  attachErrorTracking(context, req, supabase, {
    orgId,
    userId,
    metadata: { endpoint: 'guardians' },
  });

  // Verify user is a member of the organization
  let role;
  try {
    role = await ensureMembership(supabase, orgId, userId);
  } catch (membershipError) {
    context.log?.error?.('guardians ensureMembership failed', {
      message: membershipError.message,
      userId,
      orgId
    });
    return respondGuardiansError(context, 500, 'failed_to_verify_membership', membershipError, {
      action: 'verify_membership',
    });
  }

  if (!role) {
    context.log.warn('[guardians] User not a member of organization', { userId, orgId });
    return respond(context, 403, { error: 'not_a_member' });
  }

  const method = req.method;
  const guardianId = context.bindingData?.id;

  try {
    if (method === 'GET') {
      return await handleGet(context, supabase, orgId);
    } else if (method === 'POST') {
      return await handlePost(context, req, supabase, orgId, userId);
    } else if (method === 'PUT' && guardianId) {
      return await handlePut(context, req, supabase, orgId, guardianId, userId);
    } else if (method === 'DELETE' && guardianId) {
      return await handleDelete(context, supabase, orgId, guardianId);
    } else {
      return respond(context, 405, { error: 'method_not_allowed' });
    }
  } catch (error) {
    context.log.error('[guardians] Handler error:', error);
    return respondGuardiansError(context, 500, 'internal_server_error', error, {
      action: 'handler',
      method,
      guardian_id: guardianId || null,
    });
  }
}

/**
 * GET /api/guardians - List all guardians
 */
async function handleGet(context, client, orgId) {
  const { data, error } = await withOrgScope(client, 'guardians', orgId)
    .select('*')
    .order('last_name', { ascending: true })
    .order('first_name', { ascending: true });

  if (error) {
    context.log.error('[guardians/GET] Query error:', error);
    return respondGuardiansError(context, 500, 'database_error', error, {
      action: 'list_guardians',
    });
  }

  // Destructure out the internal encryption bucket column so it is never
  // returned to callers, regardless of whether the guardian has been anonymized.
  // eslint-disable-next-line no-unused-vars
  const guardians = (data || []).map(({ pii_encrypted_data: _bucket, ...guardian }) => ({
    ...guardian,
    first_name: normalizeStoredText(guardian.first_name),
    middle_name: normalizeStoredText(guardian.middle_name),
    last_name: normalizeStoredText(guardian.last_name),
    phone: normalizeStoredText(guardian.phone),
    email: normalizeStoredText(guardian.email),
  }));
  if (!guardians.length) {
    return respond(context, 200, { guardians: [] });
  }

  const guardianIds = guardians.map(guardian => guardian.id);
  const { data: links, error: linksError } = await withOrgScope(client, 'client_guardians', orgId)
    .select('guardian_id, client_profile_id, relationship, is_primary, client_profile:client_profiles(id, first_name, middle_name, last_name)')
    .in('guardian_id', guardianIds);

  if (linksError) {
    context.log.error('[guardians/GET] client_guardians query error:', linksError);
    return respondGuardiansError(context, 500, 'database_error', linksError, {
      action: 'load_guardian_links',
      guardian_ids: guardianIds,
    });
  }

  const linkedProfileIds = Array.from(new Set((links || []).map((link) => link?.client_profile_id).filter(Boolean)));
  const { data: students, error: studentsError } = linkedProfileIds.length > 0
    ? await withOrgScope(client, 'students', orgId)
      .select('id, client_profile_id')
      .in('client_profile_id', linkedProfileIds)
    : { data: [], error: null };

  if (studentsError) {
    context.log.error('[guardians/GET] students query error:', studentsError);
    return respondGuardiansError(context, 500, 'database_error', studentsError, {
      action: 'load_linked_students',
      client_profile_ids: linkedProfileIds,
    });
  }

  const studentIdByClientProfile = new Map((students || []).map((student) => [student.client_profile_id, student.id]));

  const linksByGuardian = new Map();
  (links || []).forEach(link => {
    if (!linksByGuardian.has(link.guardian_id)) {
      linksByGuardian.set(link.guardian_id, []);
    }
    const profile = link.client_profile;
    const profileName = profile
      ? `${profile.first_name || ''} ${profile.middle_name || ''} ${profile.last_name || ''}`.trim()
      : null;

    linksByGuardian.get(link.guardian_id).push({
      client_profile_id: profile?.id || null,
      student_id: profile?.id ? (studentIdByClientProfile.get(profile.id) || null) : null,
      student_name: profileName,
      relationship: link.relationship || null,
      is_primary: Boolean(link.is_primary),
    });
  });

  const enriched = guardians.map(guardian => ({
    ...guardian,
    linked_students: linksByGuardian.get(guardian.id) || [],
  }));

  return respond(context, 200, { guardians: enriched });
}

/**
 * POST /api/guardians - Create new guardian
 */
async function handlePost(context, req, client, orgId, userId) {
  const body = req.body || {};

  // Required fields
  const firstNameResult = coerceOptionalString(body.first_name);
  const phoneResult = coerceOptionalString(body.phone);

  if (!firstNameResult.valid || !firstNameResult.value) {
    return respond(context, 400, { error: 'missing_required_fields', message: 'first_name_is_required' });
  }

  if (!phoneResult.valid || !phoneResult.value) {
    return respond(context, 400, { error: 'missing_phone', message: 'phone_number_is_required_for_guardians' });
  }

  // Validate phone
  if (!validateIsraeliPhone(phoneResult.value)) {
    return respond(context, 400, { error: 'invalid_phone', message: 'invalid_israeli_phone_number' });
  }

  // Optional fields
  const middleNameResult = coerceOptionalString(body.middle_name);
  if (!middleNameResult.valid) {
    return respond(context, 400, { error: 'invalid_middle_name' });
  }

  const lastNameResult = coerceOptionalString(body.last_name);
  if (!lastNameResult.valid) {
    return respond(context, 400, { error: 'invalid_last_name' });
  }

  const emailResult = coerceOptionalEmail(body.email);
  if (!emailResult.valid) {
    return respond(context, 400, { error: 'invalid_email' });
  }

  const payload = {
    first_name: firstNameResult.value,
    middle_name: middleNameResult.value,
    last_name: lastNameResult.value,
    phone: phoneResult.value,
    email: emailResult.value,
    metadata: {
      created_by: userId,
      created_at: new Date().toISOString(),
    },
  };

  const { data, error } = await withOrgScope(client, 'guardians', orgId)
    .insert(payload)
    .select()
    .single();

  if (error) {
    context.log.error('[guardians/POST] Insert error:', error);
    return respondGuardiansError(context, 500, 'database_error', error, {
      action: 'create_guardian',
    });
  }

  context.log.info('[guardians/POST] Guardian created:', data.id);
  return respond(context, 201, { guardian: data });
}

/**
 * PUT /api/guardians/:id - Update guardian
 */
async function handlePut(context, req, client, orgId, guardianId, userId) {
  const body = req.body || {};
  const updates = {};

  // Allow updating name, phone, email
  if (body.first_name !== undefined) {
    const firstNameResult = coerceOptionalString(body.first_name);
    if (!firstNameResult.valid || !firstNameResult.value) {
      return respond(context, 400, { error: 'invalid_first_name' });
    }
    updates.first_name = firstNameResult.value;
  }

  if (body.middle_name !== undefined) {
    const middleNameResult = coerceOptionalString(body.middle_name);
    if (!middleNameResult.valid) {
      return respond(context, 400, { error: 'invalid_middle_name' });
    }
    updates.middle_name = middleNameResult.value;
  }

  if (body.last_name !== undefined) {
    const lastNameResult = coerceOptionalString(body.last_name);
    if (!lastNameResult.valid) {
      return respond(context, 400, { error: 'invalid_last_name' });
    }
    updates.last_name = lastNameResult.value;
  }

  if (body.phone !== undefined) {
    const phoneResult = coerceOptionalString(body.phone);
    if (!phoneResult.valid || !phoneResult.value) {
      return respond(context, 400, { error: 'phone_required', message: 'phone_number_cannot_be_empty' });
    }
    if (!validateIsraeliPhone(phoneResult.value)) {
      return respond(context, 400, { error: 'invalid_phone' });
    }
    updates.phone = phoneResult.value;
  }

  if (body.email !== undefined) {
    const emailResult = coerceOptionalEmail(body.email);
    if (!emailResult.valid) {
      return respond(context, 400, { error: 'invalid_email' });
    }
    updates.email = emailResult.value;
  }

  if (Object.keys(updates).length === 0) {
    return respond(context, 400, { error: 'no_updates' });
  }

  // Fetch existing metadata to preserve created_by/created_at
  const { data: existing, error: fetchError } = await withOrgScope(client, 'guardians', orgId)
    .select('metadata')
    .eq('id', guardianId)
    .maybeSingle();

  if (fetchError) {
    context.log.error('[guardians/PUT] Fetch existing error:', fetchError);
    return respondGuardiansError(context, 500, 'database_error', fetchError, {
      action: 'fetch_guardian_for_update',
      guardian_id: guardianId,
    });
  }
  if (!existing) {
    return respond(context, 404, { error: 'guardian_not_found' });
  }

  // Merge metadata to preserve original fields (e.g. created_by, created_at)
  const existingMeta = existing.metadata && typeof existing.metadata === 'object' ? existing.metadata : {};
  updates.metadata = {
    ...existingMeta,
    updated_by: userId,
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await withOrgScope(client, 'guardians', orgId)
    .update(updates)
    .eq('id', guardianId)
    .select()
    .single();

  if (error) {
    context.log.error('[guardians/PUT] Update error:', error);
    return respondGuardiansError(context, 500, 'database_error', error, {
      action: 'update_guardian',
      guardian_id: guardianId,
      updated_fields: Object.keys(updates).filter((key) => key !== 'metadata'),
    });
  }

  if (!data) {
    return respond(context, 404, { error: 'guardian_not_found' });
  }

  context.log.info('[guardians/PUT] Guardian updated:', guardianId);
  return respond(context, 200, { guardian: data });
}

/**
 * DELETE /api/guardians/:id - Delete guardian
 */
async function handleDelete(context, client, orgId, guardianId) {
  // Check if guardian has linked client profiles
  const { data: links, error: checkError } = await withOrgScope(client, 'client_guardians', orgId)
    .select('id')
    .eq('guardian_id', guardianId)
    .limit(1);

  if (checkError) {
    context.log.error('[guardians/DELETE] Check error:', checkError);
    return respondGuardiansError(context, 500, 'database_error', checkError, {
      action: 'check_guardian_links_before_delete',
      guardian_id: guardianId,
    });
  }

  if (links && links.length > 0) {
    return respond(context, 400, { 
      error: 'guardian_has_clients', 
      message: 'cannot_delete_guardian_with_linked_clients_remove_guardian_links_first' 
    });
  }

  // Hard delete
  const { data, error } = await withOrgScope(client, 'guardians', orgId)
    .delete()
    .eq('id', guardianId)
    .select()
    .single();

  if (error) {
    context.log.error('[guardians/DELETE] Delete error:', error);
    return respondGuardiansError(context, 500, 'database_error', error, {
      action: 'delete_guardian',
      guardian_id: guardianId,
    });
  }

  if (!data) {
    return respond(context, 404, { error: 'guardian_not_found' });
  }

  context.log.info('[guardians/DELETE] Guardian deleted:', guardianId);
  return respond(context, 200, { success: true });
}
