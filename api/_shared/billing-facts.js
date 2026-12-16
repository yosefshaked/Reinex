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
import { assignHmoCoverage, computeWallet, resolveParticipantCharge, summarizeChargesByMonth } from './billing-calculation.js';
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
    moneyEvents: Array.isArray(facts.money_events) ? facts.money_events : [],
    clients: Array.isArray(facts.clients) ? facts.clients : [],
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

/**
 * One participant's live charge now and after a change that has not been saved: a new participant
 * status, its waiver after the save and the lesson's status. The lesson dialog previews a change
 * with it, so the preview is the charge the wallet will show, not a difference against ledger rows.
 * `before` and `after` are resolveParticipantCharge results, or null when the participant is not in
 * the facts.
 */
export function projectParticipantCharge(facts, participantId, {
  participantStatus,
  chargeWaivedAt = null,
  instanceStatus = null,
} = {}, { now = new Date() } = {}) {
  const id = normalizeString(participantId);
  const find = (charges) => charges.find((charge) => charge.lesson_participant_id === id) || null;
  const before = find(computeLiveCharges(facts, { now }).charges);
  const target = (facts?.participants || []).find((row) => row.id === id);
  if (!target) return { before, after: null };
  const projected = {
    ...facts,
    participants: facts.participants.map((row) => {
      if (row.id === id) {
        return {
          ...row,
          participant_status: participantStatus || row.participant_status,
          charge_waived_at: chargeWaivedAt || null,
          instance_status: instanceStatus || row.instance_status,
        };
      }
      return row.lesson_instance_id === target.lesson_instance_id && instanceStatus
        ? { ...row, instance_status: instanceStatus }
        : row;
    }),
  };
  return { before, after: find(computeLiveCharges(projected, { now }).charges) };
}

const PAYMENT_SOURCE_TYPES = new Set(['manual_payment']);

/**
 * A ledger money row as computeWallet reads it. A reversal cancels the row it reverses; a payment
 * received adds; any other row is an adjustment, signed by its direction (CREDIT adds to the
 * client's balance, DEBIT takes from it).
 */
export function toMoneyEvent(row) {
  const amount = Math.abs(Math.round(Number(row?.amount) || 0));
  if (row?.reverses_transaction_id) return { id: row.id, kind: 'reversal', reverses_id: row.reverses_transaction_id, amount };
  const credit = String(row?.direction || '').toUpperCase() === 'CREDIT';
  if (credit && PAYMENT_SOURCE_TYPES.has(String(row?.source_type || ''))) return { id: row.id, kind: 'payment', amount };
  return { id: row.id, kind: 'adjustment', amount: credit ? amount : -amount };
}

/**
 * One wallet per client profile: the money events against the live charges. Give it the charges of
 * all time (loadBillingFacts with no period): the balance is never limited to a period.
 */
export function computeClientWallets(facts, charges) {
  const byClient = new Map();
  const entry = (clientProfileId) => {
    if (!byClient.has(clientProfileId)) byClient.set(clientProfileId, { moneyEvents: [], charges: [] });
    return byClient.get(clientProfileId);
  };
  for (const row of facts?.moneyEvents || []) {
    if (row?.client_profile_id) entry(row.client_profile_id).moneyEvents.push(toMoneyEvent(row));
  }
  for (const charge of charges || []) {
    if (charge?.client_profile_id) entry(charge.client_profile_id).charges.push(charge);
  }
  const wallets = new Map();
  for (const [clientProfileId, { moneyEvents, charges: clientCharges }] of byClient) {
    wallets.set(clientProfileId, computeWallet({ moneyEvents, charges: clientCharges }));
  }
  return wallets;
}
