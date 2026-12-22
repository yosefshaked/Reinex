// @ts-check
/* eslint-env node */
import { normalizeString, withOrgScope } from './org-bff.js';
import { selectInChunks } from './query-chunks.js';
import { coerceAgorot } from './currency.js';
import { localDateKey } from './local-time.js';
import { loadTrackPriceRows, trackPriceFields } from './hmo-track-prices.js';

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
  studentIds = [],
  serviceId = '',
  activeOnly = false,
} = {}) {
  const normalizedOrgId = normalizeString(orgId);
  const buildQuery = () => {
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
      `);
    if (normalizeString(studentId)) query = query.eq('student_id', studentId);
    if (normalizeString(serviceId)) query = query.eq('service_id', serviceId);
    if (activeOnly) query = query.eq('status', 'active');
    return query;
  };
  const uniqueIds = (values) => Array.from(new Set((values || []).map((value) => normalizeString(value)).filter(Boolean)));
  const ids = uniqueIds(authorizationIds);
  const students = uniqueIds(studentIds);
  let result;
  if (ids.length > 0) result = await selectInChunks(buildQuery, 'id', ids);
  else if (students.length > 0) result = await selectInChunks(buildQuery, 'student_id', students);
  else result = await buildQuery();
  const { error } = result;
  // Newest first, also across chunks.
  const data = [...(result.data || [])].sort((left, right) => String(right.created_at || '').localeCompare(String(left.created_at || '')));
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

