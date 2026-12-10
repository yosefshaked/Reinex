// @ts-check
/* eslint-env node */
/**
 * The HMO track amounts by date (stage 7, owner decision 2026-12-10). A track's amounts are a list
 * of versions in `hmo_track_price_history`, each in force from its `effective_date` until the next
 * one, in agorot: the student's copay, the claim from the fund and the student's amount after the
 * quota (used by the `explicit_customer_charge` post-coverage policy).
 *
 * An authorization follows its track: an amount left empty (NULL) on the authorization is the
 * track's amount on the lesson's date, and an amount set on the authorization is its own and wins,
 * as the personal price wins over the service price. `authorizationOnDate` returns the
 * authorization with the amounts in force on a date; `resolveLessonCoverageDecision` (hmo.js) and
 * the charge engine (billing-calculation.js) read amounts only through it.
 *
 * API rows of a track keep the fields the screens read (`default_customer_charge_amount`,
 * `default_insurer_claim_amount`, `default_post_coverage_customer_charge_amount`) as the amounts
 * today, plus the next scheduled change and the version list.
 *
 * Write: only `saveTrackPriceVersion` (api/settings-medical-providers). migrations/0013 moved the
 * old track columns into a first version from 2000-01-01.
 */
import { isDateKey, normalizeDateKey, todayKey } from './local-time.js';
import { normalizeString, withOrgScope } from './org-bff.js';
import { coerceAgorot } from './currency.js';

const PAGE_SIZE = 1000;
const PRICE_COLUMNS = 'id, track_id, effective_date, customer_charge_amount, insurer_claim_amount, post_coverage_customer_charge_amount, notes, created_by, created_at';

/** The first version carried over from before track price history (as for the service price). */
export const TRACK_PRICE_SINCE_THE_BEGINNING = '2000-01-01';

const nullableAgorot = (value) => (value === null || value === undefined ? null : coerceAgorot(value));

/** Every track price version of the organisation, oldest first. An org has few tracks, so no id list. */
export async function loadTrackPriceRows(client, orgId) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await withOrgScope(client, 'hmo_track_price_history', orgId)
      .select(PRICE_COLUMNS)
      .order('effective_date', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

/** The versions of one track, newest first. */
export function listTrackPriceVersions(rows, trackId) {
  const id = normalizeString(trackId);
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => normalizeString(row?.track_id) === id && isDateKey(normalizeDateKey(row?.effective_date)))
    .map((row) => ({
      effective_date: normalizeDateKey(row.effective_date),
      customer_charge_amount: coerceAgorot(row.customer_charge_amount),
      insurer_claim_amount: coerceAgorot(row.insurer_claim_amount),
      post_coverage_customer_charge_amount: nullableAgorot(row.post_coverage_customer_charge_amount),
      notes: row.notes ?? null,
      created_at: row.created_at ?? null,
    }))
    .sort((left, right) => right.effective_date.localeCompare(left.effective_date));
}

/** The version in force on `dateKey` from a newest-first list, or null. */
export function trackPriceVersionOnDate(versions, dateKey) {
  const date = normalizeDateKey(dateKey);
  if (!isDateKey(date)) return null;
  return (Array.isArray(versions) ? versions : []).find((version) => version.effective_date <= date) || null;
}

/** The amount fields of a track row: the amounts today, the next scheduled change and the versions. */
export function trackPriceFields(rows, trackId, today = todayKey()) {
  const versions = listTrackPriceVersions(rows, trackId);
  const current = trackPriceVersionOnDate(versions, today);
  const next = versions.filter((version) => version.effective_date > today).pop() || null;
  return {
    default_customer_charge_amount: current ? current.customer_charge_amount : null,
    default_insurer_claim_amount: current ? current.insurer_claim_amount : null,
    default_post_coverage_customer_charge_amount: current ? current.post_coverage_customer_charge_amount : null,
    price_next: next,
    price_next_on: next ? next.effective_date : null,
    price_versions: versions,
  };
}

/**
 * The authorization with the amounts in force on `dateKey`: each amount it has of its own, otherwise
 * the track's amount on that date (null when the track has none on it). `amount_sources` says which.
 * Needs `track_price_versions` on the authorization (loadHmoAuthorizations attaches them).
 */
export function authorizationOnDate(authorization, dateKey) {
  if (!authorization) return authorization;
  const version = trackPriceVersionOnDate(authorization.track_price_versions, dateKey);
  const pick = (own, fromTrack) => {
    if (own !== null && own !== undefined) return { amount: coerceAgorot(own), source: 'authorization' };
    if (version && fromTrack !== null && fromTrack !== undefined) return { amount: coerceAgorot(fromTrack), source: 'track' };
    return { amount: null, source: null };
  };
  // The authorization's own amounts: kept under own_* after the first call, so calling it again on
  // its result (or for another date) never mistakes a track amount for an own one.
  const ownOf = (key) => (Object.prototype.hasOwnProperty.call(authorization, `own_${key}`)
    ? authorization[`own_${key}`]
    : authorization[key]) ?? null;
  const own = {
    covered_customer_charge_amount: ownOf('covered_customer_charge_amount'),
    covered_insurer_claim_amount: ownOf('covered_insurer_claim_amount'),
    post_coverage_customer_charge_amount: ownOf('post_coverage_customer_charge_amount'),
  };
  const copay = pick(own.covered_customer_charge_amount, version?.customer_charge_amount);
  const claim = pick(own.covered_insurer_claim_amount, version?.insurer_claim_amount);
  const after = pick(own.post_coverage_customer_charge_amount, version?.post_coverage_customer_charge_amount);
  return {
    ...authorization,
    own_covered_customer_charge_amount: own.covered_customer_charge_amount,
    own_covered_insurer_claim_amount: own.covered_insurer_claim_amount,
    own_post_coverage_customer_charge_amount: own.post_coverage_customer_charge_amount,
    covered_customer_charge_amount: copay.amount,
    covered_insurer_claim_amount: claim.amount,
    post_coverage_customer_charge_amount: after.amount,
    amount_sources: { covered_customer_charge_amount: copay.source, covered_insurer_claim_amount: claim.source, post_coverage_customer_charge_amount: after.source },
  };
}

/**
 * The authorizations a track price from `fromDate` does not reach: open (active, not expired before
 * the date) authorizations of the track with an amount of their own. A screen lists them after a save.
 */
export function authorizationsWithOwnAmounts(authorizations, trackId, fromDate) {
  const id = normalizeString(trackId);
  const date = normalizeDateKey(fromDate);
  return (Array.isArray(authorizations) ? authorizations : []).filter((row) => {
    if (normalizeString(row?.provider_track_id) !== id) return false;
    if (normalizeString(row?.status) !== 'active') return false;
    const expires = normalizeDateKey(row?.expires_at);
    if (isDateKey(date) && isDateKey(expires) && expires < date) return false;
    return row.covered_customer_charge_amount != null
      || row.covered_insurer_claim_amount != null
      || row.post_coverage_customer_charge_amount != null;
  });
}

/** Checks a track price version before it is written. Returns { value } or { error }. */
export function validateTrackPriceVersion({
  customerChargeAmount, insurerClaimAmount, postCoverageCustomerChargeAmount = null, effectiveDate,
}) {
  const date = normalizeDateKey(effectiveDate);
  if (!isDateKey(date)) return { error: 'invalid_price_effective_date' };
  const isAmount = (value) => value !== null && value !== undefined && value !== '' && Number.isInteger(Number(value)) && Number(value) >= 0;
  if (!isAmount(customerChargeAmount)) return { error: 'invalid_default_customer_charge_amount' };
  if (!isAmount(insurerClaimAmount)) return { error: 'invalid_default_insurer_claim_amount' };
  const hasAfter = postCoverageCustomerChargeAmount !== null && postCoverageCustomerChargeAmount !== undefined && postCoverageCustomerChargeAmount !== '';
  if (hasAfter && !isAmount(postCoverageCustomerChargeAmount)) return { error: 'invalid_default_post_coverage_customer_charge_amount' };
  return {
    value: {
      customerChargeAmount: Number(customerChargeAmount),
      insurerClaimAmount: Number(insurerClaimAmount),
      postCoverageCustomerChargeAmount: hasAfter ? Number(postCoverageCustomerChargeAmount) : null,
      effectiveDate: date,
    },
  };
}

/** Whether a version equals the track's amounts in force on its date (saving it changes nothing). */
export function isSameAsTrackPriceOnDate(versions, checked) {
  const current = trackPriceVersionOnDate(versions, checked.effectiveDate);
  return Boolean(current)
    && current.customer_charge_amount === checked.customerChargeAmount
    && current.insurer_claim_amount === checked.insurerClaimAmount
    && current.post_coverage_customer_charge_amount === checked.postCoverageCustomerChargeAmount;
}

/**
 * Writes the track amounts from a date (a version on a date that already has one replaces it).
 * Returns { error } (null on success).
 */
export async function saveTrackPriceVersion(client, orgId, {
  trackId, customerChargeAmount, insurerClaimAmount, postCoverageCustomerChargeAmount = null, effectiveDate, notes = null, actorUserId = null,
}) {
  const checked = validateTrackPriceVersion({ customerChargeAmount, insurerClaimAmount, postCoverageCustomerChargeAmount, effectiveDate });
  if (checked.error) return { error: new Error(checked.error) };
  const { error } = await withOrgScope(client, 'hmo_track_price_history', orgId)
    .upsert([{
      track_id: trackId,
      effective_date: checked.value.effectiveDate,
      customer_charge_amount: checked.value.customerChargeAmount,
      insurer_claim_amount: checked.value.insurerClaimAmount,
      post_coverage_customer_charge_amount: checked.value.postCoverageCustomerChargeAmount,
      notes: normalizeString(notes) || null,
      created_by: actorUserId || null,
      created_at: new Date().toISOString(),
    }], { onConflict: 'org_id,track_id,effective_date' });
  return { error: error || null };
}
