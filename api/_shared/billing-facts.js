/**
 * The live charges of a client, or of the whole organisation, for a period (stage 7 S5).
 *
 * `loadBillingFacts` reads the facts: the per-client rows come from the RPC `billing_charge_facts`
 * (filtered in the database, so no list of ids travels in a URL); the organisation-wide rows (the
 * service prices, the track amounts and the billing policies) come from their own paged loaders.
 * `computeLiveCharges` is pure: it runs the engine of billing-calculation.js over those facts.
 *
 * The caller authorises first (ensureMembership and its role check): the RPC trusts `orgId`.
 */
import { assignHmoCoverage, resolveParticipantCharge, summarizeChargesByMonth } from './billing-calculation.js';
import { loadFinancePolicies } from './employee-finance.js';
import { normalizeAuthorizationRow } from './hmo.js';
import { listTrackPriceVersions, loadTrackPriceRows } from './hmo-track-prices.js';
import { isDateKey, resolveOrgTimeZone, todayKey } from './local-time.js';
import { normalizeString } from './org-bff.js';
import { loadServicePriceRows } from './service-prices.js';

function optionalDate(value, name) {
  const date = normalizeString(value);
  if (!date) return null;
  if (!isDateKey(date)) throw new Error(`loadBillingFacts: ${name} must be a date key (YYYY-MM-DD)`);
  return date;
}

/**
 * Every fact the live charges of the period need.
 *
 * @param {any} client the service-role client
 * @param {string} orgId
 * @param {{ clientProfileId?: string|null, from?: string|null, to?: string|null }} [scope]
 *   no client: the whole organisation; no `from` / `to`: open on that side.
 */
export async function loadBillingFacts(client, orgId, { clientProfileId = null, from = null, to = null } = {}) {
  const org = normalizeString(orgId);
  if (!org) throw new Error('loadBillingFacts needs an org id');
  const [rpcResult, servicePriceRows, trackPriceRows, policies] = await Promise.all([
    client.rpc('billing_charge_facts', {
      p_org_id: org,
      p_client_profile_id: normalizeString(clientProfileId) || null,
      p_from: optionalDate(from, 'from'),
      p_to: optionalDate(to, 'to'),
      p_time_zone: resolveOrgTimeZone(org),
    }),
    loadServicePriceRows(client, org),
    loadTrackPriceRows(client, org),
    loadFinancePolicies(client, org, { asOf: todayKey() }),
  ]);
  if (rpcResult.error) throw rpcResult.error;
  const facts = rpcResult.data || {};
  return {
    participants: Array.isArray(facts.participants) ? facts.participants : [],
    authorizations: Array.isArray(facts.authorizations) ? facts.authorizations : [],
    submissions: Array.isArray(facts.submissions) ? facts.submissions : [],
    clientPriceRows: Array.isArray(facts.client_prices) ? facts.client_prices : [],
    servicePriceRows,
    trackPriceRows,
    policies,
  };
}

function toEngineRow(row) {
  return {
    in_period: row.in_period === true,
    instance: {
      id: row.lesson_instance_id,
      datetime_start: row.datetime_start,
      duration_minutes: row.duration_minutes,
      status: row.instance_status,
      service_id: row.service_id,
    },
    participant: {
      id: row.id,
      student_id: row.student_id,
      client_profile_id: row.client_profile_id,
      participant_status: row.participant_status,
      charge_waived_at: row.charge_waived_at,
    },
  };
}

/**
 * The charge of every participant in the period, and the totals per local month.
 * Rows outside the period are only there to count the HMO slots; they get no charge.
 */
export function computeLiveCharges(facts, { now = new Date() } = {}) {
  const rows = (facts?.participants || []).map(toEngineRow);
  const authorizations = (facts?.authorizations || []).map((row) => normalizeAuthorizationRow(row, {
    trackPostCoveragePolicy: row.track_post_coverage_policy,
    trackPriceVersions: listTrackPriceVersions(facts?.trackPriceRows || [], row.provider_track_id),
  }));
  const coverage = assignHmoCoverage({ rows, authorizations, submissions: facts?.submissions || [], now });
  const waivedParticipantIds = new Set(rows
    .filter((row) => row.participant.charge_waived_at)
    .map((row) => row.participant.id));

  const charges = rows
    .filter((row) => row.in_period)
    .map((row) => resolveParticipantCharge({
      instance: row.instance,
      participant: row.participant,
      policies: facts?.policies || null,
      servicePriceRows: facts?.servicePriceRows || [],
      clientPriceRows: facts?.clientPriceRows || [],
      coverage: coverage.get(row.participant.id) || null,
      waivedParticipantIds,
      now,
    }));
  return { charges, months: summarizeChargesByMonth(charges) };
}
