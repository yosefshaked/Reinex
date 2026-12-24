/* eslint-env node */
/**
 * Student billing computed live from the facts (stage 7, docs/plans/finance/student-billing-live.md).
 * Pure functions: the caller loads the rows and passes them in.
 *
 *   - `assignHmoCoverage`: which lessons take the slots of an HMO authorization.
 *   - `resolveParticipantCharge`: what one participant of a lesson charges, and why.
 *   - `summarizeChargesByMonth`: the charges per local month of the lesson.
 *   - `computeWallet`: one shekel balance per client profile.
 *
 * The order of the rules is fixed (plan, "What we build" 3, 4, 6 and 10):
 *   1. A lesson that has not ended charges nothing. A past participant nobody marked, in a lesson
 *      that was not cancelled, counts as attended and is flagged `unmarked` (as pay does, PD14).
 *   2. The billing policy in force on the lesson's local date says whether the status is charged.
 *   3. A waiver frees the student. It does not change the HMO side: the lesson keeps its slot and
 *      stays claimable.
 *   4. The price: a covered lesson charges the authorization's copay; a no-show of a covered student
 *      follows `hmo_non_attendance_billing_policy` (the private price, or only the copay); after the
 *      quota, the authorization's post-coverage policy; otherwise the customer's own price on the
 *      lesson date, or the service price on that date.
 * Amounts are agorot.
 */
import { coerceAgorot } from './currency.js';
import { financePoliciesOnDate } from './employee-finance.js';
import { localDateKey } from './local-time.js';
import { hasLessonEnded } from './pay-calculation.js';
import { clientPriceOnDate } from './client-price.js';
import { servicePriceOnDate } from './service-prices.js';
import { authorizationOnDate } from './hmo-track-prices.js';

const ATTENDED = 'attended';
const NON_ATTENDANCE_STATUSES = new Set(['no_show', 'cancelled_student', 'cancelled_clinic']);

function text(value) {
  return typeof value === 'string' ? value.trim() : (value == null ? '' : String(value).trim());
}

function isCancelledLesson(instance) {
  return text(instance?.status).toLowerCase() === 'cancelled';
}

/**
 * The participant's status as billing sees it: `scheduled` stays scheduled until the lesson ends;
 * after that, unless the lesson was cancelled, it counts as attended and is `unmarked`.
 */
export function resolveBillingStatus(instance, participant, now = new Date()) {
  const status = text(participant?.participant_status).toLowerCase() || 'scheduled';
  if (status !== 'scheduled') return { status, unmarked: false, ended: true };
  const ended = hasLessonEnded(instance, now);
  if (ended && !isCancelledLesson(instance)) return { status: ATTENDED, unmarked: true, ended };
  return { status: 'scheduled', unmarked: false, ended };
}

function isAuthorizationValidOn(authorization, dateKey) {
  if (text(authorization?.status).toLowerCase() !== 'active') return false;
  const from = text(authorization?.valid_from);
  const to = text(authorization?.expires_at);
  if (from && dateKey < from) return false;
  if (to && dateKey > to) return false;
  return true;
}

function rowKey(row) {
  return text(row?.participant?.id);
}

/**
 * Which lessons take the slots of each HMO authorization.
 *
 * `rows` are `{ instance, participant }` and must hold every participant of the authorization's
 * student and service inside its dates, not only the period on screen: the slots are counted over
 * all of them. Returns a Map by participant id of `{ status, authorization }`:
 *   - `covered`: the lesson takes a slot; `slot` is its number (1 to the authorized lessons);
 *   - `post_coverage`: the quota was used up before it;
 *   - `non_attendance`: a no-show or cancellation inside the authorization; it never takes a slot;
 *   - `blocked` (`reason: 'authorization_conflict'`): more than one active authorization covers it;
 *   - `rejected`: the fund rejected its submission and it was not submitted again; it takes no slot,
 *     and `client_charge` ('copay' or 'full') says what the client pays for it.
 * A lesson that has not ended, and one with no authorization on its date, is not in the Map.
 *
 * Slots go first to lines already submitted against the authorization (a submitted line keeps its
 * slot), then to lessons marked attended, then to past unmarked ones, each by date. A submission is
 * active unless it was rejected (`rejected_at`); `submissions` hold no voided row.
 */
export function assignHmoCoverage({ rows = [], authorizations = [], submissions = [], now = new Date() } = {}) {
  const result = new Map();
  const submittedByAuthorization = new Map();
  const activeParticipants = new Set();
  const rejectedByParticipant = new Map();
  for (const submission of submissions || []) {
    const authorizationId = text(submission?.hmo_authorization_id);
    const participantId = text(submission?.lesson_participant_id);
    if (!authorizationId || !participantId) continue;
    if (submission?.rejected_at) {
      // The latest rejection of the participant, by submission time.
      const previous = rejectedByParticipant.get(participantId);
      if (!previous || text(previous.submitted_at) <= text(submission.submitted_at)) rejectedByParticipant.set(participantId, submission);
      continue;
    }
    activeParticipants.add(participantId);
    if (!submittedByAuthorization.has(authorizationId)) submittedByAuthorization.set(authorizationId, new Set());
    submittedByAuthorization.get(authorizationId).add(participantId);
  }
  const authorizationById = new Map((authorizations || []).map((authorization) => [text(authorization?.id), authorization]));

  const candidatesByAuthorization = new Map();
  for (const row of rows || []) {
    const participantId = rowKey(row);
    if (!participantId) continue;
    const rejection = activeParticipants.has(participantId) ? null : rejectedByParticipant.get(participantId);
    if (rejection) {
      const authorization = authorizationById.get(text(rejection.hmo_authorization_id)) || null;
      result.set(participantId, {
        status: 'rejected',
        authorization,
        client_charge: text(rejection.client_charge) === 'full' ? 'full' : 'copay',
      });
      continue;
    }
    const dateKey = localDateKey(row?.instance?.datetime_start);
    const studentId = text(row?.participant?.student_id);
    const serviceId = text(row?.instance?.service_id);
    if (!dateKey || !studentId || !serviceId) continue;
    const matching = (authorizations || []).filter((authorization) => (
      text(authorization?.student_id) === studentId
      && text(authorization?.service_id) === serviceId
      && isAuthorizationValidOn(authorization, dateKey)
    ));
    if (matching.length === 0) continue;
    if (matching.length > 1) {
      result.set(participantId, { status: 'blocked', reason: 'authorization_conflict', authorization: null });
      continue;
    }
    const [authorization] = matching;
    const { status, unmarked, ended } = resolveBillingStatus(row.instance, row.participant, now);
    const submitted = submittedByAuthorization.get(text(authorization.id))?.has(participantId) || false;
    if (!submitted && NON_ATTENDANCE_STATUSES.has(status)) {
      result.set(participantId, { status: 'non_attendance', authorization });
      continue;
    }
    if (!submitted && (!ended || status !== ATTENDED)) continue;
    const id = text(authorization.id);
    if (!candidatesByAuthorization.has(id)) candidatesByAuthorization.set(id, { authorization, rows: [] });
    candidatesByAuthorization.get(id).rows.push({
      participantId,
      start: text(row.instance.datetime_start),
      rank: submitted ? 0 : (unmarked ? 2 : 1),
    });
  }

  for (const { authorization, rows: candidates } of candidatesByAuthorization.values()) {
    const slots = Math.max(0, Math.round(Number(authorization?.authorized_lessons) || 0));
    candidates.sort((left, right) => (
      left.rank - right.rank
      || new Date(left.start).getTime() - new Date(right.start).getTime()
      || left.participantId.localeCompare(right.participantId)
    ));
    candidates.forEach((candidate, index) => {
      result.set(candidate.participantId, index < slots
        ? { status: 'covered', authorization, slot: index + 1 }
        : { status: 'post_coverage', authorization });
    });
  }
  return result;
}

function privatePrice({ servicePriceRows, clientPriceRows, clientProfileId, serviceId, lessonDate }) {
  const personal = clientPriceOnDate(clientPriceRows, clientProfileId, lessonDate);
  if (personal !== null && personal !== undefined) return { amount: coerceAgorot(personal), source: 'personal' };
  const service = servicePriceOnDate(servicePriceRows, serviceId, lessonDate);
  if (service !== null && service !== undefined) return { amount: coerceAgorot(service), source: 'service' };
  return { amount: null, source: null };
}

/**
 * What one participant of a lesson charges, and why.
 *
 * `counted` says the student is charged for the lesson. `amount` is the charge (0 when not counted).
 * `price_source` is `service`, `personal`, `hmo_copay` or `hmo_post_coverage`. `unmarked` flags a
 * charge that rests on the assumption that an unmarked lesson took place. `missing_price` says the
 * lesson is charged but has no price on its date; `blocked` names why coverage cannot be decided.
 * `hmo_claimable` says the fund can be billed for it (a covered lesson marked attended), with
 * `hmo_claim_amount`.
 */
export function resolveParticipantCharge({
  instance,
  participant,
  policies = null,
  servicePriceRows = [],
  clientPriceRows = [],
  coverage = null,
  waivedParticipantIds = new Set(),
  now = new Date(),
} = {}) {
  const lessonDate = localDateKey(instance?.datetime_start);
  const serviceId = text(instance?.service_id);
  const clientProfileId = text(participant?.client_profile_id);
  const participantId = text(participant?.id);
  const { status, unmarked, ended } = resolveBillingStatus(instance, participant, now);
  const waived = waivedParticipantIds instanceof Set && waivedParticipantIds.has(participantId);
  const coverageStatus = coverage?.status || null;
  // The amounts in force on the lesson's date: the authorization's own, otherwise its track's.
  const authorization = coverage?.authorization ? authorizationOnDate(coverage.authorization, lessonDate) : null;

  const base = {
    lesson_participant_id: participantId || null,
    lesson_instance_id: text(instance?.id) || null,
    client_profile_id: clientProfileId || null,
    student_id: text(participant?.student_id) || null,
    service_id: serviceId || null,
    datetime_start: instance?.datetime_start || null,
    lesson_date: lessonDate || null,
    status,
    counted: false,
    amount: 0,
    price_source: null,
    unmarked: false,
    waived,
    missing_price: false,
    blocked: null,
    coverage_status: coverageStatus,
    hmo_authorization_id: authorization?.id || null,
    hmo_slot: coverage?.slot || null,
    hmo_claimable: false,
    hmo_claim_amount: 0,
    hmo_slot_claim_amount: 0,
  };

  // The fund side does not depend on the student's charge: a waiver leaves it as it is.
  const hmoClaimable = coverageStatus === 'covered' && status === ATTENDED && !unmarked;
  base.hmo_claimable = hmoClaimable;
  base.hmo_claim_amount = hmoClaimable ? coerceAgorot(authorization?.covered_insurer_claim_amount) : 0;
  // The fund's amount for the slot the lesson takes, whatever its status: what a submitted line was
  // billed for, even when the lesson changed after its submission (the HMO pipeline's anomaly), and
  // what a rejected line had been billed for.
  base.hmo_slot_claim_amount = coverageStatus === 'covered' || coverageStatus === 'rejected'
    ? coerceAgorot(authorization?.covered_insurer_claim_amount)
    : 0;

  if (!ended || status === 'scheduled') return base;

  const policy = financePoliciesOnDate(policies, lessonDate) || {};
  const consumption = policy.billingConsumptionPolicy || {};
  if (consumption[status] !== true) return base;

  if (waived) return { ...base, unmarked };

  const charged = { ...base, counted: true, unmarked };
  const priceInput = { servicePriceRows, clientPriceRows, clientProfileId, serviceId, lessonDate };
  const withPrice = ({ amount, source }) => (amount === null
    ? { ...charged, amount: 0, missing_price: true }
    : { ...charged, amount, price_source: source });

  if (coverageStatus === 'blocked') {
    return { ...charged, amount: 0, blocked: coverage?.reason || 'authorization_conflict' };
  }

  const copay = () => ({ amount: coerceAgorot(authorization?.covered_customer_charge_amount), source: 'hmo_copay' });
  // A copay or a claim with no amount on the lesson date (no own amount, and the track has no price
  // version on that date) blocks the charge instead of charging zero.
  const copayMissing = authorization?.covered_customer_charge_amount === null || authorization?.covered_customer_charge_amount === undefined;
  const claimMissing = authorization?.covered_insurer_claim_amount === null || authorization?.covered_insurer_claim_amount === undefined;
  const missingPricing = { ...charged, amount: 0, blocked: 'missing_authorization_pricing' };
  if (authorization && status !== ATTENDED) {
    // A no-show or a cancellation of a student the fund covers on that date: never claimed.
    const hmoPolicy = text(policy.hmoNonAttendanceBillingPolicy);
    if (hmoPolicy === 'copay_only' && copayMissing) return missingPricing;
    return withPrice(hmoPolicy === 'copay_only' ? copay() : privatePrice(priceInput));
  }
  if (coverageStatus === 'covered' || coverageStatus === 'rejected') {
    // Both prices a fund line can charge the client, for the HMO pipeline's rejection choice.
    charged.copay_amount = copay().amount;
    charged.regular_amount = privatePrice(priceInput).amount;
  }
  if (coverageStatus === 'covered') return copayMissing || claimMissing ? missingPricing : withPrice(copay());
  // A line the fund rejected: the copay by default, the regular price when the office chose so.
  if (coverageStatus === 'rejected') {
    if (coverage?.client_charge === 'full') return withPrice(privatePrice(priceInput));
    return copayMissing ? missingPricing : withPrice(copay());
  }
  if (coverageStatus === 'post_coverage') {
    const postPolicy = text(authorization?.post_coverage_policy) || 'manual_block';
    if (postPolicy === 'explicit_customer_charge') {
      const explicit = authorization?.post_coverage_customer_charge_amount;
      return explicit === null || explicit === undefined
        ? { ...charged, amount: 0, blocked: 'missing_post_coverage_amount' }
        : withPrice({ amount: coerceAgorot(explicit), source: 'hmo_post_coverage' });
    }
    if (postPolicy === 'manual_block') return { ...charged, amount: 0, blocked: 'post_coverage_manual_block' };
    return withPrice(privatePrice(priceInput));
  }
  return withPrice(privatePrice(priceInput));
}

/** The charges per local month of the lesson ('YYYY-MM'): amount, count, unmarked amount. */
export function summarizeChargesByMonth(charges = []) {
  const months = new Map();
  for (const item of charges || []) {
    if (!item?.counted || !item.lesson_date) continue;
    const month = item.lesson_date.slice(0, 7);
    if (!months.has(month)) months.set(month, { amount: 0, count: 0, unmarked_amount: 0 });
    const entry = months.get(month);
    entry.amount += coerceAgorot(item.amount);
    entry.count += 1;
    if (item.unmarked) entry.unmarked_amount += coerceAgorot(item.amount);
  }
  return months;
}

/**
 * One shekel balance per client profile: payments − refunds ± adjustments − live lesson charges.
 *
 * `moneyEvents` are `{ id, kind, amount }` with kind `payment` and `refund` (positive amounts),
 * `adjustment` (signed: + credits the client, − charges it) or `reversal` (`reverses_id`: cancels
 * that event; a second reversal of the same event changes nothing). `charges` come from
 * `resolveParticipantCharge`.
 */
export function computeWallet({ moneyEvents = [], charges = [] } = {}) {
  const reversed = new Set();
  for (const event of moneyEvents || []) {
    if (text(event?.kind) === 'reversal' && text(event?.reverses_id)) reversed.add(text(event.reverses_id));
  }
  let payments = 0;
  let refunds = 0;
  let adjustments = 0;
  for (const event of moneyEvents || []) {
    const kind = text(event?.kind);
    if (kind === 'reversal' || reversed.has(text(event?.id))) continue;
    const amount = coerceAgorot(event?.amount);
    if (kind === 'payment') payments += amount;
    else if (kind === 'refund') refunds += amount;
    else if (kind === 'adjustment') adjustments += amount;
  }
  let chargesTotal = 0;
  let unmarkedAmount = 0;
  for (const item of charges || []) {
    if (!item?.counted) continue;
    const amount = coerceAgorot(item.amount);
    chargesTotal += amount;
    if (item.unmarked) unmarkedAmount += amount;
  }
  return {
    balance: payments - refunds + adjustments - chargesTotal,
    payments_total: payments,
    refunds_total: refunds,
    adjustments_total: adjustments,
    charges_total: chargesTotal,
    unmarked_amount: unmarkedAmount,
  };
}
