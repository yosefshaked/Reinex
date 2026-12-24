/**
 * The wallet screens (stage 7 S6): one client's statement, and the "חיובי לקוחות" overview of the
 * organisation. Pure functions over the facts of billing-facts.js and the live charges they give.
 *
 * - `buildClientStatement` lists the lessons that ended and the money rows of one client, newest
 *   first, with the wallet's balance of all time.
 * - `buildClientsOverview` gives one row per client: the balance of all time, the unmarked lessons,
 *   what was charged in the month asked for, and the last payment.
 *
 * A reversal is never a line of its own: it marks the row it cancels (`cancelled_on`).
 */
import { coerceAgorot } from './currency.js';
import { toMoneyEvent } from './billing-facts.js';
import { localDateKey } from './local-time.js';

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function clientDisplayName(client) {
  return [client?.first_name, client?.middle_name, client?.last_name].map(text).filter(Boolean).join(' ');
}

function indexBy(rows, key) {
  const map = new Map();
  for (const row of rows || []) {
    if (row?.[key]) map.set(row[key], row);
  }
  return map;
}

/** The cancelled money rows: the id of each reversed row → the local date of its reversal. */
function cancelledRows(moneyEvents) {
  const cancelled = new Map();
  for (const row of moneyEvents || []) {
    if (row?.reverses_transaction_id) cancelled.set(row.reverses_transaction_id, localDateKey(row.effective_at || row.created_at));
  }
  return cancelled;
}

/** One lesson line of the statement, or null for a lesson that has not ended. */
export function toLessonLine(charge, { participant = null, authorization = null } = {}) {
  if (!charge || charge.status === 'scheduled') return null;
  return {
    kind: 'lesson',
    id: charge.lesson_participant_id,
    lesson_instance_id: charge.lesson_instance_id,
    student_id: charge.student_id,
    date: charge.lesson_date,
    datetime_start: charge.datetime_start,
    service_id: charge.service_id,
    service_name: text(participant?.service_name) || null,
    instructor_name: text(participant?.instructor_name) || null,
    participant_status: text(participant?.participant_status) || null,
    status: charge.status,
    unmarked: charge.unmarked === true,
    counted: charge.counted === true,
    amount: charge.counted ? -coerceAgorot(charge.amount) : 0,
    price_source: charge.price_source,
    hmo_provider_name: text(authorization?.hmo_provider_name) || null,
    waived: charge.waived === true,
    waiver_reason: text(participant?.charge_waiver_reason) || null,
    waived_on: participant?.charge_waived_at ? localDateKey(participant.charge_waived_at) : null,
    missing_price: charge.missing_price === true,
    blocked: charge.blocked || null,
  };
}

/** One money line of the statement, or null for a reversal (it marks the row it cancels). */
export function toMoneyLine(row, cancelled = new Map()) {
  const event = toMoneyEvent(row);
  if (event.kind === 'reversal') return null;
  return {
    kind: event.kind,
    id: row.id,
    date: localDateKey(row.effective_at || row.created_at),
    amount: event.amount,
    source_type: row.source_type || null,
    reference: text(row.external_reference) || null,
    notes: text(row.notes) || null,
    cancelled_on: cancelled.get(row.id) || null,
  };
}

function compareLinesNewestFirst(left, right) {
  if (left.date !== right.date) return left.date < right.date ? 1 : -1;
  const leftStart = left.datetime_start || '';
  const rightStart = right.datetime_start || '';
  if (leftStart !== rightStart) return leftStart < rightStart ? 1 : -1;
  return String(left.id).localeCompare(String(right.id));
}

/**
 * The statement of one client.
 *
 * @param {object} facts loadBillingFacts with the client and no period
 * @param {object[]} charges computeLiveCharges(facts).charges
 * @param {object} wallet computeClientWallets(facts, charges).get(clientProfileId)
 */
export function buildClientStatement({ facts, charges, wallet, clientProfileId }) {
  const participants = indexBy(facts?.participants, 'id');
  const authorizations = indexBy(facts?.authorizations, 'id');
  const cancelled = cancelledRows(facts?.moneyEvents);
  const client = (facts?.clients || []).find((row) => row.id === clientProfileId) || null;

  const lines = [];
  let unmarkedCount = 0;
  for (const charge of charges || []) {
    if (charge.client_profile_id !== clientProfileId) continue;
    const line = toLessonLine(charge, {
      participant: participants.get(charge.lesson_participant_id),
      authorization: authorizations.get(charge.hmo_authorization_id),
    });
    if (!line) continue;
    if (line.counted && line.unmarked) unmarkedCount += 1;
    lines.push(line);
  }
  for (const row of facts?.moneyEvents || []) {
    if (row.client_profile_id !== clientProfileId) continue;
    const line = toMoneyLine(row, cancelled);
    if (line) lines.push(line);
  }
  lines.sort(compareLinesNewestFirst);

  return {
    client: client ? { id: client.id, name: clientDisplayName(client), student_id: client.student_id || null } : null,
    wallet: {
      balance: wallet?.balance ?? 0,
      charges_total: wallet?.charges_total ?? 0,
      payments_total: wallet?.payments_total ?? 0,
      adjustments_total: wallet?.adjustments_total ?? 0,
      unmarked_amount: wallet?.unmarked_amount ?? 0,
      unmarked_count: unmarkedCount,
    },
    lines,
  };
}

/**
 * The "חיובי לקוחות" overview.
 *
 * @param {object} facts loadBillingFacts of the organisation with no period
 * @param {object[]} charges computeLiveCharges(facts).charges
 * @param {Map} wallets computeClientWallets(facts, charges)
 * @param {string} month 'YYYY-MM': the month of "חויב בחודש"
 */
export function buildClientsOverview({ facts, charges, wallets, month }) {
  const perClient = new Map();
  const entry = (id) => {
    if (!perClient.has(id)) perClient.set(id, { charged_in_month: 0, paid_in_month: 0, unmarked_count: 0, last_payment_on: null });
    return perClient.get(id);
  };
  for (const charge of charges || []) {
    if (!charge?.client_profile_id || !charge.counted) continue;
    const item = entry(charge.client_profile_id);
    if (charge.unmarked) item.unmarked_count += 1;
    if (month && charge.lesson_date?.slice(0, 7) === month) item.charged_in_month += coerceAgorot(charge.amount);
  }
  const cancelled = cancelledRows(facts?.moneyEvents);
  for (const row of facts?.moneyEvents || []) {
    if (!row?.client_profile_id || cancelled.has(row.id)) continue;
    const event = toMoneyEvent(row);
    if (event.kind !== 'payment') continue;
    const item = entry(row.client_profile_id);
    const date = localDateKey(row.effective_at || row.created_at);
    if (!item.last_payment_on || date > item.last_payment_on) item.last_payment_on = date;
    if (month && date.slice(0, 7) === month) item.paid_in_month += event.amount;
  }

  const rows = [];
  for (const client of facts?.clients || []) {
    const wallet = wallets?.get(client.id) || null;
    const item = perClient.get(client.id) || { charged_in_month: 0, paid_in_month: 0, unmarked_count: 0, last_payment_on: null };
    rows.push({
      client_profile_id: client.id,
      student_id: client.student_id || null,
      name: clientDisplayName(client),
      balance: wallet?.balance ?? 0,
      unmarked_amount: wallet?.unmarked_amount ?? 0,
      unmarked_count: item.unmarked_count,
      charged_in_month: item.charged_in_month,
      paid_in_month: item.paid_in_month,
      last_payment_on: item.last_payment_on,
    });
  }
  // The largest amount to collect first; then by name.
  rows.sort((left, right) => (left.balance - right.balance) || left.name.localeCompare(right.name, 'he'));

  let receivable = 0;
  let receivableUnmarked = 0;
  let receivableUnmarkedCount = 0;
  let chargedInMonth = 0;
  let paidInMonth = 0;
  for (const row of rows) {
    chargedInMonth += row.charged_in_month;
    paidInMonth += row.paid_in_month;
    if (row.balance >= 0) continue;
    const debt = -row.balance;
    receivable += debt;
    // The part of the debt that comes from unmarked lessons: never more than the debt itself.
    receivableUnmarked += Math.min(row.unmarked_amount, debt);
    if (row.unmarked_amount > 0) receivableUnmarkedCount += row.unmarked_count;
  }
  return {
    month: month || null,
    totals: {
      receivable,
      receivable_unmarked_amount: receivableUnmarked,
      receivable_unmarked_count: receivableUnmarkedCount,
      charged_in_month: chargedInMonth,
      paid_in_month: paidInMonth,
    },
    clients: rows,
  };
}
