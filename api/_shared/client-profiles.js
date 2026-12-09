/* eslint-env node */
import { randomUUID } from 'node:crypto';
import { UUID_PATTERN, normalizeString, withOrgScope } from './org-bff.js';
import {
  coerceEmail,
  coerceIdentityNumber,
  coerceNotificationMethod,
  coerceOptionalDate,
  coerceTags,
  validateIsraeliPhone,
} from './student-validation.js';
import { setClientProfileStatus, takeStatusFromPayload } from './client-status.js';
import { todayKey } from './local-time.js';

function nowIso() {
  return new Date().toISOString();
}

export function splitContactName(value) {
  const normalized = normalizeString(value);
  if (!normalized) return { firstName: '', lastName: '' };
  const parts = normalized.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) return { firstName: parts[0] || normalized, lastName: '' };
  return { firstName: parts.shift() || normalized, lastName: parts.join(' ') };
}

function normalizeProfilePayload(payload = {}) {
  const rawOrgId = normalizeString(payload.org_id ?? payload.orgId);
  const orgId = rawOrgId && UUID_PATTERN.test(rawOrgId) ? rawOrgId : '';
  const firstName = normalizeString(payload.first_name ?? payload.firstName ?? payload.student_first_name ?? payload.studentFirstName);
  const middleName = normalizeString(payload.middle_name ?? payload.middleName);
  const lastName = normalizeString(payload.last_name ?? payload.lastName ?? payload.student_last_name ?? payload.studentLastName);
  const identityResult = coerceIdentityNumber(payload.identity_number ?? payload.identityNumber);
  const phoneResult = validateIsraeliPhone(payload.phone);
  const emailResult = coerceEmail(payload.email);
  const dateOfBirthResult = coerceOptionalDate(payload.date_of_birth ?? payload.dateOfBirth);
  const notificationMethodResult = coerceNotificationMethod(payload.default_notification_method ?? payload.defaultNotificationMethod ?? payload.delivery_method ?? payload.deliveryMethod);
  const tagsResult = coerceTags(payload.tags);
  const metadataResult = typeof payload.metadata === 'object' && payload.metadata !== null && !Array.isArray(payload.metadata)
    ? { value: payload.metadata, valid: true }
    : payload.metadata == null
      ? { value: null, valid: true }
      : { value: null, valid: false };
  const onboardingStatus = normalizeString(payload.onboarding_status ?? payload.onboardingStatus) || 'not_started';
  const isActive = typeof payload.is_active === 'boolean'
    ? payload.is_active
    : typeof payload.isActive === 'boolean'
      ? payload.isActive
      : true;

  return {
    valid: Boolean(
      firstName
      && lastName
      && identityResult.valid
      && phoneResult.valid
      && emailResult.valid
      && dateOfBirthResult.valid
      && notificationMethodResult.valid
      && tagsResult.valid
      && metadataResult.valid
      && (!rawOrgId || Boolean(orgId))
    ),
    payload: {
      org_id: orgId || null,
      first_name: firstName,
      middle_name: middleName || null,
      last_name: lastName,
      identity_number: identityResult.value,
      phone: phoneResult.value,
      email: emailResult.value,
      date_of_birth: dateOfBirthResult.value,
      default_notification_method: notificationMethodResult.value || 'whatsapp',
      tags: tagsResult.value,
      onboarding_status: onboardingStatus,
      is_active: isActive,
      metadata: metadataResult.value,
    },
  };
}

export async function findClientProfileByIdentityNumber(tenantClient, identityNumber, { excludeId, orgId } = {}) {
  const normalizedOrgId = normalizeString(orgId);
  const normalized = coerceIdentityNumber(identityNumber);
  if (!normalized.valid || !normalized.value) {
    return { data: null, error: null };
  }

  // The same person (same identity number) can be a client of several organisations, each with its
  // own profile: the lookup is always inside one organisation.
  if (!normalizedOrgId || !UUID_PATTERN.test(normalizedOrgId)) {
    return { data: null, error: new Error('findClientProfileByIdentityNumber needs the organisation id') };
  }

  let query = withOrgScope(tenantClient, 'client_profiles', normalizedOrgId)
    .select('*')
    .eq('identity_number', normalized.value)
    .limit(1);

  if (excludeId) {
    query = query.neq('id', excludeId);
  }

  const { data, error } = await query.maybeSingle();
  return { data, error };
}

export async function findClientProfileById(tenantClient, orgId, clientProfileId) {
  if (!UUID_PATTERN.test(String(clientProfileId || '')) || !normalizeString(orgId)) {
    return { data: null, error: null };
  }
  const { data, error } = await withOrgScope(tenantClient, 'client_profiles', orgId)
    .select('*')
    .eq('id', clientProfileId)
    .maybeSingle();
  return { data, error };
}

export async function createOrReuseClientProfile(tenantClient, payload = {}) {
  const normalized = normalizeProfilePayload(payload);
  if (!normalized.valid) {
    throw new Error('invalid_client_profile_payload');
  }

  const orgId = normalizeString(normalized.payload.org_id);

  const identityNumber = normalized.payload.identity_number;
  if (identityNumber) {
    const { data: existingProfile, error } = await findClientProfileByIdentityNumber(tenantClient, identityNumber, { orgId });
    if (error) throw new Error(`failed_to_lookup_client_profile:${error.message}`);

    if (existingProfile) {
      const safeUpdates = {};
      if (!normalizeString(existingProfile.phone) && normalized.payload.phone) safeUpdates.phone = normalized.payload.phone;
      if (!normalizeString(existingProfile.email) && normalized.payload.email) safeUpdates.email = normalized.payload.email;
      if (!Array.isArray(existingProfile.tags) && normalized.payload.tags) safeUpdates.tags = normalized.payload.tags;
      if (!normalizeString(existingProfile.onboarding_status) && normalized.payload.onboarding_status) {
        safeUpdates.onboarding_status = normalized.payload.onboarding_status;
      }
      if (Object.keys(safeUpdates).length) {
        safeUpdates.updated_at = nowIso();
        let updateQuery = tenantClient
          .from('client_profiles')
          .update(safeUpdates)
          .eq('id', existingProfile.id);
        if (orgId && UUID_PATTERN.test(orgId)) {
          updateQuery = updateQuery.eq('org_id', orgId);
        }
        const { data: updatedProfile, error: updateError } = await updateQuery.select('*').single();
        if (updateError || !updatedProfile?.id) {
          throw new Error(`failed_to_update_client_profile:${updateError?.message || 'unknown_error'}`);
        }
        return {
          clientProfileId: updatedProfile.id,
          action: 'updated_existing',
          beforeState: existingProfile,
          afterState: updatedProfile,
        };
      }

      return {
        clientProfileId: existingProfile.id,
        action: 'reused_existing',
        beforeState: existingProfile,
        afterState: existingProfile,
      };
    }
  }

  // The status is dated (client_settings_history), not a column: a profile created inactive gets
  // an "inactive" version from today.
  const { columns, isActive } = takeStatusFromPayload(normalized.payload);
  const { data, error } = await tenantClient
    .from('client_profiles')
    .insert({
      ...columns,
      org_id: orgId || undefined,
      created_at: nowIso(),
      updated_at: nowIso(),
    })
    .select('*')
    .single();

  if (error || !data?.id) {
    throw new Error(`failed_to_create_client_profile:${error?.message || 'unknown_error'}`);
  }

  if (isActive === false) {
    await setClientProfileStatus(tenantClient, {
      orgId: data.org_id,
      clientProfileId: data.id,
      status: 'inactive',
      effectiveDate: todayKey(),
      actorUserId: payload.actor_user_id || payload.actorUserId || null,
    });
  }

  return {
    clientProfileId: data.id,
    action: 'created',
    beforeState: null,
    afterState: data,
  };
}

export async function createOrReuseGuardian(tenantClient, { orgId, contactName, phone, email }) {
  if (!UUID_PATTERN.test(String(orgId || ''))) {
    throw new Error('invalid_org_id');
  }

  const normalizedContactName = normalizeString(contactName);
  if (!normalizedContactName) return null;

  const { firstName, lastName } = splitContactName(normalizedContactName);
  const normalizedPhone = validateIsraeliPhone(phone);
  const normalizedEmail = coerceEmail(email);

  let existingGuardian = null;

  if (normalizedPhone.valid && normalizedPhone.value) {
    const { data, error } = await withOrgScope(tenantClient, 'guardians', orgId)
      .select('id, first_name, last_name, phone, email')
      .eq('phone', normalizedPhone.value)
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`failed_to_lookup_guardian:${error.message}`);
    existingGuardian = data || null;
  }

  if (!existingGuardian && normalizedEmail.valid && normalizedEmail.value) {
    const { data, error } = await withOrgScope(tenantClient, 'guardians', orgId)
      .select('id, first_name, last_name, phone, email')
      .eq('email', normalizedEmail.value)
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`failed_to_lookup_guardian:${error.message}`);
    existingGuardian = data || null;
  }

  if (existingGuardian?.id) {
    const updates = {};
    if (!normalizeString(existingGuardian.phone) && normalizedPhone.value) updates.phone = normalizedPhone.value;
    if (!normalizeString(existingGuardian.email) && normalizedEmail.value) updates.email = normalizedEmail.value;

    if (Object.keys(updates).length) {
      const { data: updatedGuardian, error } = await withOrgScope(tenantClient, 'guardians', orgId)
        .update(updates)
        .eq('id', existingGuardian.id)
        .select('id, first_name, last_name, phone, email')
        .single();
      if (error || !updatedGuardian?.id) throw new Error(`failed_to_update_guardian:${error?.message || 'unknown_error'}`);
      return {
        guardianId: updatedGuardian.id,
        action: 'updated_existing',
        beforeState: existingGuardian,
        afterState: updatedGuardian,
      };
    }

    return {
      guardianId: existingGuardian.id,
      action: 'reused_existing',
      beforeState: existingGuardian,
      afterState: existingGuardian,
    };
  }

  const { data, error } = await withOrgScope(tenantClient, 'guardians', orgId)
    .insert({
      first_name: firstName || normalizedContactName,
      last_name: lastName || null,
      phone: normalizedPhone.value || null,
      email: normalizedEmail.value || null,
    })
    .select('id, first_name, last_name, phone, email')
    .single();

  if (error || !data?.id) {
    throw new Error(`failed_to_create_guardian:${error?.message || 'unknown_error'}`);
  }

  return {
    guardianId: data.id,
    action: 'created',
    beforeState: null,
    afterState: data,
  };
}

/**
 * Like createOrReuseGuardian but accepts pre-split first_name / last_name
 * instead of a full contactName string. Looks up by phone before inserting,
 * so calling it multiple times with the same phone (e.g. in a bulk-create loop)
 * is safe — only one guardian record is ever created.
 */
export async function createOrReuseGuardianByParts(tenantClient, { orgId, firstName, lastName, phone, email }) {
  if (!UUID_PATTERN.test(String(orgId || ''))) {
    throw new Error('invalid_org_id');
  }

  const normalizedPhone = validateIsraeliPhone(phone);
  const normalizedEmail = coerceEmail(email);

  // Look up by phone first, then fall back to email
  let existingId = null;

  if (normalizedPhone.valid && normalizedPhone.value) {
    const { data, error } = await withOrgScope(tenantClient, 'guardians', orgId)
      .select('id')
      .eq('phone', normalizedPhone.value)
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`failed_to_lookup_guardian:${error.message}`);
    if (data?.id) existingId = data.id;
  }

  if (!existingId && normalizedEmail.valid && normalizedEmail.value) {
    const { data, error } = await withOrgScope(tenantClient, 'guardians', orgId)
      .select('id')
      .eq('email', normalizedEmail.value)
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`failed_to_lookup_guardian:${error.message}`);
    if (data?.id) existingId = data.id;
  }

  if (existingId) {
    return { guardianId: existingId, action: 'reused_existing' };
  }

  const { data, error } = await withOrgScope(tenantClient, 'guardians', orgId)
    .insert({
      first_name: firstName,
      last_name: lastName || null,
      phone: normalizedPhone.value || null,
      email: normalizedEmail.value || null,
    })
    .select('id')
    .single();

  if (error || !data?.id) {
    throw new Error(`failed_to_create_guardian:${error?.message || 'unknown_error'}`);
  }

  return { guardianId: data.id, action: 'created' };
}

export async function upsertClientGuardianLink(tenantClient, { orgId, clientProfileId, guardianId, relationship }) {
  if (!UUID_PATTERN.test(String(orgId || '')) || !UUID_PATTERN.test(String(clientProfileId || '')) || !UUID_PATTERN.test(String(guardianId || ''))) return;
  const { error } = await tenantClient
    .from('client_guardians')
    .upsert({
      org_id: orgId,
      client_profile_id: clientProfileId,
      guardian_id: guardianId,
      relationship,
      is_primary: true,
    }, { onConflict: 'org_id,client_profile_id,guardian_id' });

  if (error) throw new Error(`failed_to_link_guardian:${error.message}`);
}

export async function fetchPrimaryGuardianForClientProfile(tenantClient, orgId, clientProfileId) {
  if (!UUID_PATTERN.test(String(clientProfileId || '')) || !normalizeString(orgId)) return { guardian: null, error: null };

  const { data, error } = await withOrgScope(tenantClient, 'client_guardians', orgId)
    .select('guardian_id, relationship, is_primary')
    .eq('client_profile_id', clientProfileId)
    .order('is_primary', { ascending: false })
    .limit(1);

  if (error) return { guardian: null, error };
  if (!data || !data.length) return { guardian: null, error: null };

  const link = data[0];
  const { data: guardianRow, error: guardianError } = await withOrgScope(tenantClient, 'guardians', orgId)
    .select('id, first_name, middle_name, last_name, phone, email')
    .eq('id', link.guardian_id)
    .maybeSingle();

  if (guardianError) return { guardian: null, error: guardianError };
  if (!guardianRow) return { guardian: null, error: null };

  return {
    guardian: {
      id: guardianRow.id,
      first_name: guardianRow.first_name,
      middle_name: guardianRow.middle_name || null,
      last_name: guardianRow.last_name,
      phone: guardianRow.phone || null,
      email: guardianRow.email || null,
      relationship: link.relationship,
      is_primary: link.is_primary ?? true,
    },
    error: null,
  };
}

export async function resolveClientProfileDestination(tenantClient, orgId, clientProfileId, deliveryMethod) {
  const { data: clientProfile, error } = await findClientProfileById(tenantClient, orgId, clientProfileId);
  if (error) throw error;
  if (!clientProfile) return '';

  const { guardian } = await fetchPrimaryGuardianForClientProfile(tenantClient, orgId, clientProfileId);
  if (String(deliveryMethod || '').trim().toLowerCase() === 'email') {
    return normalizeString(clientProfile.email) || normalizeString(guardian?.email) || '';
  }

  return normalizeString(clientProfile.phone) || normalizeString(guardian?.phone) || '';
}

export async function ensureStudentForClientProfile(tenantClient, orgId, clientProfileId, {
  medicalProvider = null,
  notesInternal = null,
  specialRate = null,
  medicalFlags = null,
  metadata = null,
} = {}) {
  if (!UUID_PATTERN.test(String(clientProfileId || ''))) {
    return { student: null, created: false, error: 'invalid_client_profile_id' };
  }
  const scopedOrgId = normalizeString(orgId);
  if (!UUID_PATTERN.test(scopedOrgId)) {
    throw new Error('ensureStudentForClientProfile needs the organisation id');
  }

  const { data: existingStudent, error: existingStudentError } = await withOrgScope(tenantClient, 'students', scopedOrgId)
    .select('*')
    .eq('client_profile_id', clientProfileId)
    .limit(1)
    .maybeSingle();

  if (existingStudentError) {
    throw existingStudentError;
  }
  if (existingStudent) {
    return { student: existingStudent, created: false, error: null };
  }

  const { data: profile, error: profileError } = await withOrgScope(tenantClient, 'client_profiles', scopedOrgId)
    .select('*')
    .eq('id', clientProfileId)
    .maybeSingle();

  if (profileError) {
    throw profileError;
  }
  if (!profile) {
    return { student: null, created: false, error: 'client_profile_not_found' };
  }
  if (!UUID_PATTERN.test(String(profile.org_id || ''))) {
    throw new Error('client_profile_missing_org_id');
  }

  const createdAt = nowIso();
  const { data: createdStudent, error: createError } = await withOrgScope(tenantClient, 'students', scopedOrgId)
    .insert({
      client_profile_id: clientProfileId,
      medical_provider: medicalProvider,
      notes_internal: notesInternal,
      special_rate: specialRate,
      medical_flags: medicalFlags,
      metadata: metadata,
      created_at: createdAt,
      updated_at: createdAt,
    })
    .select('*')
    .single();

  if (createError || !createdStudent?.id) {
    throw createError || new Error('failed_to_create_student');
  }

  // Link the profile's earlier rows to the new student, in this organisation only: a profile id
  // read in this org does not replace the org filter (docs/project-rules/30, "Org isolation").
  // Partial failure and retry are not handled here yet; they are tracked in issue #63
  // (https://github.com/yosefshaked/Reinex/issues/63), planned in docs/plans/students/atomic-student-operations.md.
  await Promise.all([
    withOrgScope(tenantClient, 'form_submissions', scopedOrgId).update({ student_id: createdStudent.id }).eq('client_profile_id', clientProfileId).is('student_id', null),
    withOrgScope(tenantClient, 'otp_challenges', scopedOrgId).update({ student_id: createdStudent.id }).eq('client_profile_id', clientProfileId).is('student_id', null),
    withOrgScope(tenantClient, 'waiting_list_entries', scopedOrgId).update({ student_id: createdStudent.id }).eq('client_profile_id', clientProfileId).is('student_id', null),
    withOrgScope(tenantClient, 'lesson_participants', scopedOrgId).update({ student_id: createdStudent.id }).eq('client_profile_id', clientProfileId).is('student_id', null),
  ]);

  const { data: refreshedStudent } = await withOrgScope(tenantClient, 'students', scopedOrgId)
    .select('*')
    .eq('id', createdStudent.id)
    .maybeSingle();

  return { student: refreshedStudent || createdStudent, created: true, error: null };
}

export function buildClientProfileDisplayName(row) {
  return [row?.first_name, row?.middle_name, row?.last_name].filter(Boolean).join(' ').trim() || 'ללא שם';
}

export function buildClientProfileMetadataPatch(metadata = {}, patch = {}) {
  const base = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
  return {
    ...base,
    ...patch,
  };
}

export function buildClientProfileReference(row = {}) {
  return {
    id: row.id || randomUUID(),
    client_profile_id: row.id || null,
    first_name: row.first_name || '',
    middle_name: row.middle_name || null,
    last_name: row.last_name || '',
    full_name: buildClientProfileDisplayName(row),
    identity_number: row.identity_number || null,
    phone: row.phone || null,
    email: row.email || null,
    date_of_birth: row.date_of_birth || null,
    default_notification_method: row.default_notification_method || 'whatsapp',
    tags: Array.isArray(row.tags) ? row.tags : [],
    onboarding_status: row.onboarding_status || 'not_started',
    is_active: row.is_active !== false,
    metadata: row.metadata || null,
  };
}

// ── Privacy masking ───────────────────────────────────────────────────────────

// Frozen null-payload for anonymized client_profile rows.
// Allocated once at module load; spread-reused on every masked row call.
const ANONYMIZED_PROFILE_NULLS = Object.freeze({
  identity_number: null,
  phone: null,
  email: null,
  date_of_birth: null,
  metadata: null,
});

/**
 * Mask sensitive fields for a client_profile row before it is returned to callers.
 *
 * Always strips the internal `pii_encrypted_data` bucket column.
 * Nulls encrypted fields (identity_number, phone, email, date_of_birth, metadata)
 * when privacy_status === 'anonymized'.
 *
 * Optimised for tight roster loops:
 *  - When the row is not anonymized AND the bucket column is absent (explicit SELECT),
 *    the original object reference is returned with zero allocation.
 *  - The null-payload object is frozen and reused, never recreated per call.
 */
export function maskIfAnonymized(profileRow) {
  if (!profileRow) return profileRow;
  const hasBucket = Object.prototype.hasOwnProperty.call(profileRow, 'pii_encrypted_data');
  if (profileRow.privacy_status === 'anonymized') {
    const { pii_encrypted_data: _bucket, ...safe } = profileRow;
    return { ...safe, ...ANONYMIZED_PROFILE_NULLS };
  }
  if (hasBucket) {
    const { pii_encrypted_data: _bucket, ...safe } = profileRow;
    return safe;
  }
  return profileRow;
}
