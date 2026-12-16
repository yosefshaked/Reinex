// @ts-check
/* eslint-env node */
import { normalizeString, withOrgScope } from './org-bff.js';
import { coerceAgorot } from './currency.js';
import { localDateKey, todayKey } from './local-time.js';
import { authorizationOnDate, loadTrackPriceRows, trackPriceFields } from './hmo-track-prices.js';

// HMO providers, tracks and authorizations belong to one organisation; a read without one is a bug.
function requireHmoOrgId(orgId) {
  const normalized = normalizeString(orgId);
  if (!normalized) {
    throw new Error('hmo reads need the organisation id');
  }
  return normalized;
}

export const HMO_PAYMENT_MODES = new Set([
  'fully_paid_by_hmo',
  'partially_paid_by_hmo',
  'fully_paid_by_customer',
]);

export const HMO_POST_COVERAGE_POLICIES = new Set([
  'service_default',
  'explicit_customer_charge',
  'manual_block',
]);

export const HMO_AUTHORIZATION_STATUSES = new Set([
  'active',
  'cancelled',
  'completed',
  'expired',
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeAuthorizationStatus(value) {
  const normalized = normalizeString(value).toLowerCase();
  return HMO_AUTHORIZATION_STATUSES.has(normalized) ? normalized : 'active';
}

function normalizePostCoveragePolicy(value, fallback = 'manual_block') {
  const normalized = normalizeString(value).toLowerCase();
  return HMO_POST_COVERAGE_POLICIES.has(normalized) ? normalized : fallback;
}

function normalizeTrackRow(row) {
  return {
    ...row,
    service_id: normalizeString(row?.service_id) || '',
    payment_mode: normalizeString(row?.payment_mode) || 'partially_paid_by_hmo',
    default_post_coverage_policy: normalizePostCoveragePolicy(row?.default_post_coverage_policy, 'service_default'),
    default_workflow_notes: normalizeString(row?.default_workflow_notes) || '',
    is_active: row?.is_active !== false,
    metadata: isPlainObject(row?.metadata) ? row.metadata : {},
  };
}

async function selectHmoProviders(tenantClient, { orgId = '', ids = [], activeOnly = false } = {}) {
  let query = withOrgScope(tenantClient, 'hmo_providers', requireHmoOrgId(orgId))
    .select('id, name, is_active, requires_authorization_reference, metadata, created_at, updated_at')
    .order('name', { ascending: true });

  const normalizedIds = Array.from(new Set((ids || []).map((value) => normalizeString(value)).filter(Boolean)));
  if (activeOnly) {
    query = query.eq('is_active', true);
  }
  if (normalizedIds.length > 0) {
    query = query.in('id', normalizedIds);
  }

  const { data, error } = await query;
  if (error) {
    if (error.code === '42P01') {
      return [];
    }
    throw error;
  }

  return (data || []).map((row) => ({
    ...row,
    is_active: row?.is_active !== false,
    requires_authorization_reference: row?.requires_authorization_reference === true,
    metadata: isPlainObject(row?.metadata) ? row.metadata : {},
  }));
}

async function selectHmoTracks(tenantClient, { orgId = '', providerIds = [], trackIds = [], activeOnly = false } = {}) {
  let query = withOrgScope(tenantClient, 'hmo_provider_tracks', requireHmoOrgId(orgId))
    .select('id, provider_id, service_id, name, payment_mode, default_post_coverage_policy, default_workflow_notes, is_active, metadata, created_at, updated_at')
    .order('name', { ascending: true });

  const normalizedProviderIds = Array.from(new Set((providerIds || []).map((value) => normalizeString(value)).filter(Boolean)));
  const normalizedTrackIds = Array.from(new Set((trackIds || []).map((value) => normalizeString(value)).filter(Boolean)));
  if (activeOnly) {
    query = query.eq('is_active', true);
  }
  if (normalizedProviderIds.length > 0) {
    query = query.in('provider_id', normalizedProviderIds);
  }
  if (normalizedTrackIds.length > 0) {
    query = query.in('id', normalizedTrackIds);
  }

  const { data, error } = await query;
  if (error) {
    if (error.code === '42P01') {
      return [];
    }
    throw error;
  }

  const rows = (data || []).map(normalizeTrackRow);
  if (rows.length === 0) return rows;
  // The amounts are dated (hmo_track_price_history): the row carries today's amounts, the next
  // change and every version, so an authorization can be priced on any lesson date.
  const priceRows = await loadTrackPriceRows(tenantClient, requireHmoOrgId(orgId));
  return rows.map((row) => ({ ...row, ...trackPriceFields(priceRows, row.id) }));
}

export async function loadHmoProviderMap(tenantClient, providerIds = [], orgId = '') {
  const rows = await selectHmoProviders(tenantClient, { orgId, ids: providerIds });
  return new Map(rows.map((row) => [row.id, row]));
}

export async function loadHmoTrackMap(tenantClient, trackIds = [], orgId = '') {
  const rows = await selectHmoTracks(tenantClient, { orgId, trackIds });
  return new Map(rows.map((row) => [row.id, row]));
}

export async function loadHmoProviders(tenantClient, { orgId = '', activeOnly = false } = {}) {
  const providers = await selectHmoProviders(tenantClient, { orgId, activeOnly });
  const tracks = await selectHmoTracks(tenantClient, {
    orgId,
    providerIds: providers.map((row) => row.id),
    activeOnly,
  });

  const tracksByProvider = new Map();
  for (const track of tracks) {
    if (!tracksByProvider.has(track.provider_id)) {
      tracksByProvider.set(track.provider_id, []);
    }
    tracksByProvider.get(track.provider_id).push(track);
  }

  return providers.map((provider) => ({
    ...provider,
    tracks: tracksByProvider.get(provider.id) || [],
  }));
}

export async function loadHmoAuthorizations(tenantClient, {
  orgId = '',
  authorizationIds = [],
  studentId = '',
  serviceId = '',
  activeOnly = false,
} = {}) {
  const normalizedOrgId = normalizeString(orgId);
  let query = withOrgScope(tenantClient, 'hmo_authorizations', requireHmoOrgId(normalizedOrgId))
    .select(`
      id,
      student_id,
      service_id,
      provider_id,
      provider_track_id,
      authorization_reference,
      authorized_lessons,
      valid_from,
      expires_at,
      reminder_date,
      covered_customer_charge_amount,
      covered_insurer_claim_amount,
      post_coverage_policy,
      post_coverage_customer_charge_amount,
      status,
      notes,
      metadata,
      created_at,
      updated_at
    `)
    .order('created_at', { ascending: false });


  const ids = Array.from(new Set((authorizationIds || []).map((value) => normalizeString(value)).filter(Boolean)));
  if (ids.length > 0) {
    query = query.in('id', ids);
  }
  if (normalizeString(studentId)) {
    query = query.eq('student_id', studentId);
  }
  if (normalizeString(serviceId)) {
    query = query.eq('service_id', serviceId);
  }
  if (activeOnly) {
    query = query.eq('status', 'active');
  }

  const { data, error } = await query;
  if (error) {
    if (error.code === '42P01') {
      return [];
    }
    throw error;
  }

  const authorizations = data || [];
  if (authorizations.length === 0) {
    return [];
  }

  const providerMap = await loadHmoProviderMap(tenantClient, authorizations.map((row) => row.provider_id), normalizedOrgId);
  const trackMap = await loadHmoTrackMap(tenantClient, authorizations.map((row) => row.provider_track_id), normalizedOrgId);

  return authorizations.map((row) => {
    const providerTrack = trackMap.get(row.provider_track_id) || null;
    return {
      ...normalizeAuthorizationRow(row, {
        trackPostCoveragePolicy: providerTrack?.default_post_coverage_policy,
        trackPriceVersions: providerTrack?.price_versions,
      }),
      provider: providerMap.get(row.provider_id) || null,
      provider_track: providerTrack,
    };
  });
}

/**
 * One authorization row as billing reads it: whole lessons, agorot amounts (an empty amount stays
 * null: it follows the track), the post-coverage policy (the track's when the row has none) and the
 * track's price versions, which authorizationOnDate reads for a lesson date. Pure; the live charges
 * (billing-facts.js) call it on the rows of billing_charge_facts.
 */
export function normalizeAuthorizationRow(row, { trackPostCoveragePolicy = null, trackPriceVersions = [] } = {}) {
  return {
    ...row,
    authorized_lessons: Math.max(0, Math.round(Number(row.authorized_lessons) || 0)),
    covered_customer_charge_amount: row?.covered_customer_charge_amount == null
      ? null
      : coerceAgorot(row.covered_customer_charge_amount),
    covered_insurer_claim_amount: row?.covered_insurer_claim_amount == null
      ? null
      : coerceAgorot(row.covered_insurer_claim_amount),
    post_coverage_policy: normalizePostCoveragePolicy(
      row?.post_coverage_policy,
      normalizePostCoveragePolicy(trackPostCoveragePolicy, 'service_default'),
    ),
    post_coverage_customer_charge_amount: row?.post_coverage_customer_charge_amount == null
      ? null
      : coerceAgorot(row.post_coverage_customer_charge_amount),
    status: normalizeAuthorizationStatus(row.status),
    // An empty amount follows the track: authorizationOnDate reads these versions for a lesson date.
    track_price_versions: Array.isArray(trackPriceVersions) ? trackPriceVersions : [],
    metadata: isPlainObject(row?.metadata) ? row.metadata : {},
  };
}

export function isAuthorizationDateCovered(row, lessonDate = '') {
  const targetDate = localDateKey(lessonDate);
  if (!targetDate) {
    return true;
  }
  const validFrom = localDateKey(row?.valid_from);
  const expiresAt = localDateKey(row?.expires_at);
  if (validFrom && validFrom > targetDate) {
    return false;
  }
  if (expiresAt && expiresAt < targetDate) {
    return false;
  }
  return true;
}

async function countAuthorizationCoveredLessons(tenantClient, {
  orgId = '',
  authorizationId = '',
  excludedLessonParticipantId = '',
} = {}) {
  const normalizedOrgId = normalizeString(orgId);
  const normalizedAuthorizationId = normalizeString(authorizationId);
  if (!normalizedOrgId || !normalizedAuthorizationId) {
    return 0;
  }

  const { data, error } = await tenantClient
    .from('ledger_transactions')
    .select('id, lesson_participant_id, source_type, reverses_transaction_id')
    .eq('org_id', normalizedOrgId)
    .eq('hmo_authorization_id', normalizedAuthorizationId)
    .in('source_type', ['lesson_charge', 'reversal']);

  if (error) {
    throw error;
  }

  const rows = Array.isArray(data) ? data : [];
  const reversedIds = new Set(rows
    .filter((row) => normalizeString(row?.source_type) === 'reversal' && row?.reverses_transaction_id)
    .map((row) => row.reverses_transaction_id));

  const coveredLessonParticipantIds = new Set();
  for (const row of rows) {
    if (normalizeString(row?.source_type) !== 'lesson_charge') continue;
    if (reversedIds.has(row.id)) continue;
    const lessonParticipantId = normalizeString(row?.lesson_participant_id);
    if (!lessonParticipantId) continue;
    if (excludedLessonParticipantId && lessonParticipantId === excludedLessonParticipantId) continue;
    coveredLessonParticipantIds.add(lessonParticipantId);
  }

  return coveredLessonParticipantIds.size;
}

export async function resolveLessonCoverageDecision(tenantClient, {
  orgId = '',
  studentId = '',
  serviceId = '',
  lessonDate = '',
  lessonParticipantId = '',
  usageOffsetsByAuthorizationId = null,
} = {}) {
  const normalizedOrgId = normalizeString(orgId);
  const normalizedStudentId = normalizeString(studentId);
  const normalizedServiceId = normalizeString(serviceId);
  const normalizedLessonParticipantId = normalizeString(lessonParticipantId);
  if (!normalizedStudentId || !normalizedServiceId) {
    return {
      status: 'standard_uncovered',
      reason: 'missing_student_or_service',
      authorization_id: null,
      matched_authorization_count: 0,
      remaining_authorized_lessons: null,
      covered_customer_charge_amount: null,
      covered_insurer_claim_amount: null,
      post_coverage_policy: null,
      post_coverage_customer_charge_amount: null,
      authorization: null,
    };
  }

  const authorizations = await loadHmoAuthorizations(tenantClient, {
    orgId: normalizedOrgId,
    studentId: normalizedStudentId,
    serviceId: normalizedServiceId,
    activeOnly: false,
  });
  const matchingRows = authorizations.filter((row) => (
    normalizeString(row?.student_id) === normalizedStudentId
    && normalizeString(row?.service_id) === normalizedServiceId
  ));
  const activeRows = matchingRows.filter((row) => row.status === 'active');
  const activeInRangeRows = activeRows
    .filter((row) => isAuthorizationDateCovered(row, lessonDate))
    .sort((left, right) => String(right.created_at || '').localeCompare(String(left.created_at || '')));

  if (activeInRangeRows.length === 0) {
    const reason = matchingRows.length === 0
      ? 'no_authorization_found'
      : (activeRows.length === 0 ? 'no_active_authorization' : 'no_active_authorization_for_date');
    return {
      status: 'standard_uncovered',
      reason,
      authorization_id: null,
      matched_authorization_count: 0,
      remaining_authorized_lessons: null,
      covered_customer_charge_amount: null,
      covered_insurer_claim_amount: null,
      post_coverage_policy: null,
      post_coverage_customer_charge_amount: null,
      authorization: null,
    };
  }

  if (activeInRangeRows.length > 1) {
    return {
      status: 'blocked',
      reason: 'authorization_conflict',
      authorization_id: null,
      matched_authorization_count: activeInRangeRows.length,
      remaining_authorized_lessons: null,
      covered_customer_charge_amount: null,
      covered_insurer_claim_amount: null,
      post_coverage_policy: null,
      post_coverage_customer_charge_amount: null,
      authorization: null,
    };
  }

  // The amounts in force on the lesson's date: the authorization's own, otherwise its track's.
  const authorization = authorizationOnDate(activeInRangeRows[0], localDateKey(lessonDate) || todayKey());
  const hasCoveredPricing = authorization?.covered_customer_charge_amount != null
    && authorization?.covered_insurer_claim_amount != null;
  if (!hasCoveredPricing) {
    return {
      status: 'blocked',
      reason: 'missing_authorization_pricing',
      authorization_id: authorization.id,
      matched_authorization_count: 1,
      remaining_authorized_lessons: null,
      covered_customer_charge_amount: authorization?.covered_customer_charge_amount ?? null,
      covered_insurer_claim_amount: authorization?.covered_insurer_claim_amount ?? null,
      post_coverage_policy: authorization?.post_coverage_policy || null,
      post_coverage_customer_charge_amount: authorization?.post_coverage_customer_charge_amount ?? null,
      authorization,
    };
  }

  const coveredUsageCount = await countAuthorizationCoveredLessons(tenantClient, {
    orgId: normalizedOrgId,
    authorizationId: authorization.id,
    excludedLessonParticipantId: normalizedLessonParticipantId,
  });
  const usageOffset = usageOffsetsByAuthorizationId instanceof Map
    ? Number(usageOffsetsByAuthorizationId.get(authorization.id) || 0)
    : 0;
  const effectiveCoveredUsageCount = coveredUsageCount + Math.max(0, usageOffset);
  const remainingAuthorizedLessons = Math.max(
    0,
    Math.max(0, Number(authorization?.authorized_lessons || 0)) - effectiveCoveredUsageCount,
  );

  if (remainingAuthorizedLessons <= 0) {
    const postCoveragePolicy = normalizePostCoveragePolicy(authorization?.post_coverage_policy, '');
    const requiresExplicitPostCoverageAmount = postCoveragePolicy === 'explicit_customer_charge';
    // The authorization's own amount, otherwise the track's amount on the lesson date (never the
    // track's amount today: a past lesson keeps the amount of its own date).
    const explicitPostCoverageAmount = authorization?.post_coverage_customer_charge_amount ?? null;
    if (!postCoveragePolicy || (requiresExplicitPostCoverageAmount && explicitPostCoverageAmount == null)) {
      return {
        status: 'blocked',
        reason: 'missing_post_coverage_policy',
        authorization_id: authorization.id,
        matched_authorization_count: 1,
        remaining_authorized_lessons: 0,
        covered_customer_charge_amount: authorization.covered_customer_charge_amount,
        covered_insurer_claim_amount: authorization.covered_insurer_claim_amount,
        post_coverage_policy: postCoveragePolicy || null,
        post_coverage_customer_charge_amount: explicitPostCoverageAmount,
        authorization,
      };
    }

    return {
      status: 'post_coverage',
      reason: 'authorization_exhausted',
      authorization_id: authorization.id,
      matched_authorization_count: 1,
      remaining_authorized_lessons: 0,
      covered_customer_charge_amount: authorization.covered_customer_charge_amount,
      covered_insurer_claim_amount: authorization.covered_insurer_claim_amount,
      post_coverage_policy: postCoveragePolicy,
      post_coverage_customer_charge_amount: explicitPostCoverageAmount,
      authorization,
    };
  }

  return {
    status: 'covered',
    reason: 'authorization_applies',
    authorization_id: authorization.id,
    matched_authorization_count: 1,
    remaining_authorized_lessons: remainingAuthorizedLessons,
    covered_customer_charge_amount: authorization.covered_customer_charge_amount,
    covered_insurer_claim_amount: authorization.covered_insurer_claim_amount,
    post_coverage_policy: authorization.post_coverage_policy || null,
    post_coverage_customer_charge_amount: authorization.post_coverage_customer_charge_amount,
    authorization,
  };
}

export async function resolveActiveAuthorizationForStudentService(tenantClient, options = {}) {
  const decision = await resolveLessonCoverageDecision(tenantClient, options);
  return decision?.status === 'covered' ? decision.authorization || null : null;
}
