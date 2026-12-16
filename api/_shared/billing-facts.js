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

// A charge waiver is only for an absence: a participant moved to any other status loses it.
const WAIVABLE_STATUSES = new Set(['no_show', 'cancelled_student', 'cancelled_clinic']);

function definedFields(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== null && value !== ''));
}

/**
 * The live charge of every participant of one lesson, now and after a change that is not saved:
 * the lesson's `instance` patch (`datetime_start`, `duration_minutes`, `service_id`, `status`) and
 * per-participant patches (`{ id, participant_status, charge_waived_at }`; leave `charge_waived_at`
 * out to keep the stored waiver while the participant stays absent). The lesson dialog and a
 * correction preview a change with it, so a preview shows the charge the wallet will show.
 * Returns a Map of participant id to `{ before, after }` (resolveParticipantCharge results).
 */
export function projectLessonCharges(facts, lessonInstanceId, { instance = {}, participants = [] } = {}, { now = new Date() } = {}) {
  const instanceId = normalizeString(lessonInstanceId);
  const patches = new Map((participants || [])
    .map((patch) => [normalizeString(patch?.id), patch])
    .filter(([id]) => id));
  const instancePatch = definedFields({
    datetime_start: instance?.datetime_start,
    duration_minutes: instance?.duration_minutes,
    service_id: instance?.service_id,
    instance_status: instance?.status,
  });
  const lessonRows = (facts?.participants || []).filter((row) => row.lesson_instance_id === instanceId);
  const projected = {
    ...facts,
    participants: (facts?.participants || []).map((row) => {
      if (row.lesson_instance_id !== instanceId) return row;
      const next = { ...row, ...instancePatch };
      const patch = patches.get(row.id);
      if (!patch) return next;
      const status = normalizeString(patch.participant_status) || row.participant_status;
      const waivedAt = Object.hasOwn(patch, 'charge_waived_at')
        ? patch.charge_waived_at || null
        : (WAIVABLE_STATUSES.has(status) ? row.charge_waived_at : null);
      return { ...next, participant_status: status, charge_waived_at: waivedAt };
    }),
  };
  const byParticipant = (charges) => new Map(charges
    .filter((charge) => charge.lesson_instance_id === instanceId)
    .map((charge) => [charge.lesson_participant_id, charge]));
  const before = byParticipant(computeLiveCharges(facts, { now }).charges);
  const after = byParticipant(computeLiveCharges(projected, { now }).charges);
  return new Map(lessonRows.map((row) => [row.id, { before: before.get(row.id) || null, after: after.get(row.id) || null }]));
}

/** One participant's projection (projectLessonCharges); `{ before: null, after: null }` when absent. */
export function projectParticipantCharge(facts, participantId, {
  participantStatus,
  chargeWaivedAt = null,
  instanceStatus = null,
} = {}, { now = new Date() } = {}) {
  const id = normalizeString(participantId);
  const row = (facts?.participants || []).find((candidate) => candidate.id === id);
  if (!row) return { before: null, after: null };
  return projectLessonCharges(facts, row.lesson_instance_id, {
    instance: { status: instanceStatus },
    participants: [{ id, participant_status: participantStatus, charge_waived_at: chargeWaivedAt || null }],
  }, { now }).get(id);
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
