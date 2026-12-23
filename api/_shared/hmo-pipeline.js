/* eslint-env node */
/**
 * The HMO pipeline (stage 7 S7): one fund's lessons of one month, read live from the lessons and
 * the charges the engine computes (billing-facts.js), plus the lines already submitted
 * (insurance_submissions). Nothing here is stored; only the submission itself is a fact.
 *
 * A line's stage (owner decision 10):
 *   - `unmarked`: a past lesson nobody marked; it is never submitted until it is marked attended;
 *   - `exception`: marked attended but the fund cannot be billed, with its reasons;
 *   - `ready`: covered by a valid authorization, nothing missing;
 *   - `submitted`: marked as submitted; `anomaly` says the lesson changed after its submission in a
 *     way that harms the claim (its date, status, authorization or amount), and when and by whom,
 *     from history_log (stage 7 S7e, S7f);
 *   - `rejected`: the fund rejected it and it is still open (owner decisions 2026-12-16): it leaves
 *     the expected amount and frees its slot; it is submitted again or closed;
 *   - `closed`: a rejected line closed without a new submission (it stays not paid).
 * A no-show or a cancellation is never submitted and is not a line, unless it was submitted first.
 * A submitted (or rejected) line belongs to the month of its lesson date at the submission, even when
 * the lesson moved later (hmo_moved_submissions derives that date from history_log; owner decision
 * 2026-12-22); `moved_to` then gives the lesson's date today. Any other line is in its lesson's month.
 * A month paid less than submitted is closed with its gap only when no rejected line is open.
 */
import { buildAccountDisplayName } from './account-profile.js';
import { coerceAgorot } from './currency.js';
import { currentMonthKey, diffDays, localDateKey, localMonthKey, resolveOrgTimeZone, todayKey } from './local-time.js';
import { computeLiveCharges, loadBillingFacts } from './billing-facts.js';
import { normalizeString, withOrgScope } from './org-bff.js';
import { selectInChunks } from './query-chunks.js';

const ATTENDED = 'attended';

function text(value) {
  return typeof value === 'string' ? value.trim() : (value === null || value === undefined ? '' : String(value).trim());
}

/** The first and last local day of a 'YYYY-MM' month, or null when the month is not valid. */
export function monthRange(month) {
  const match = /^(\d{4})-(\d{2})$/.exec(text(month));
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]);
  if (monthIndex < 1 || monthIndex > 12) return null;
  const lastDay = new Date(Date.UTC(year, monthIndex, 0)).getUTCDate();
  return {
    from: `${match[1]}-${match[2]}-01`,
    to: `${match[1]}-${match[2]}-${String(lastDay).padStart(2, '0')}`,
  };
}

function fullName(client) {
  return [client?.first_name, client?.middle_name, client?.last_name].map(text).filter(Boolean).join(' ');
}

/** Why an attended lesson of this fund cannot be submitted; empty when it is ready. */
function exceptionReasons({ charge, authorization, providerAuthorizations, client, provider }) {
  const reasons = [];
  if (charge.coverage_status === 'blocked') {
    reasons.push('authorization_conflict');
  } else if (charge.coverage_status === 'post_coverage') {
    reasons.push('quota_used');
  } else if (charge.coverage_status !== 'covered') {
    const date = charge.lesson_date;
    const candidates = providerAuthorizations;
    if (candidates.some((row) => text(row.valid_from) && date < text(row.valid_from))) reasons.push('not_yet_valid');
    else if (candidates.some((row) => text(row.expires_at) && date > text(row.expires_at))) reasons.push('expired');
    else reasons.push('authorization_inactive');
  }
  if (charge.coverage_status === 'covered') {
    const requiresReference = Boolean(provider?.requires_authorization_reference || authorization?.provider_requires_authorization_reference);
    if (requiresReference && !text(authorization?.authorization_reference)) reasons.push('missing_authorization_reference');
  }
  if (!text(client?.identity_number)) reasons.push('missing_identity_number');
  return reasons;
}

const timeOf = (value) => {
  const parsed = Date.parse(text(value));
  return Number.isNaN(parsed) ? null : parsed;
};

/** The history rows after a moment, oldest first. */
function rowsAfter(rows, since) {
  const from = timeOf(since);
  if (from === null) return [];
  return (rows || [])
    .filter((row) => (timeOf(row.changed_at) ?? -Infinity) > from)
    .sort((left, right) => timeOf(left.changed_at) - timeOf(right.changed_at));
}

const changed = (row, field) => (row.changed_fields || []).includes(field);

const sortByTime = (rows) => rows.sort((left, right) => timeOf(left.changed_at) - timeOf(right.changed_at));

/**
 * The changes behind a different claim amount since the submission, or [] when it is the same: the
 * authorization's own claim amount changed (and is not back to what it was), or, when it has none,
 * the track price in force on the lesson date was written after the submission.
 */
function amountChangeCauses({ charge, submission, authorization, authorizationRows, trackPriceRows }) {
  if (!authorization) return [];
  const ownChanges = authorizationRows.filter((row) => changed(row, 'covered_insurer_claim_amount'));
  const own = authorization.covered_insurer_claim_amount;
  if (ownChanges.length > 0) {
    const before = ownChanges[0].old_values?.covered_insurer_claim_amount ?? null;
    if (String(before ?? '') !== String(own ?? '')) return ownChanges;
  }
  if (own !== null && own !== undefined) return [];
  const trackId = text(authorization.provider_track_id);
  const inForce = (trackPriceRows || [])
    .filter((row) => text(row.track_id) === trackId && text(row.effective_date).slice(0, 10) <= text(charge.lesson_date))
    .sort((left, right) => text(right.effective_date).localeCompare(text(left.effective_date)))[0];
  const writtenAt = timeOf(inForce?.created_at);
  const submittedAt = timeOf(submission.submitted_at);
  if (!inForce || writtenAt === null || submittedAt === null || writtenAt <= submittedAt) return [];
  return [{ changed_at: inForce.created_at, changed_by: inForce.created_by || null }];
}

/**
 * What changed in a submitted line since its submission that harms the claim; null when nothing did
 * (owner decision 2026-12-22: only its status, its date, its coverage or authorization, or its
 * amount; a move to another lesson on the same date is not one). `moved` is the line's
 * hmo_moved_submissions row when its lesson date changed. history_log (`history`: the rows of the
 * participant, of its lessons and of the submitted authorization) gives the latest change behind the
 * anomaly: `changed_at` and `changed_by` (null when the history has no such row, for example a change
 * from before the history existed).
 */
function anomalyOf({ charge, submission, history, moved, authorization, trackPriceRows }) {
  const participantRows = rowsAfter(history.participant.get(text(charge.lesson_participant_id)), submission.submitted_at);
  const authorizationRows = rowsAfter(history.authorization.get(text(submission.hmo_authorization_id)), submission.submitted_at);
  let anomaly = null;
  let causes = [];
  if (charge.status !== ATTENDED) {
    anomaly = { reason: 'status_changed', participant_status: charge.status };
    causes = participantRows.filter((row) => changed(row, 'participant_status'));
  } else if (moved) {
    anomaly = { reason: 'date_changed', submitted_date: localDateKey(moved.submitted_start), lesson_date: charge.lesson_date };
    const lessonIds = [text(moved.submitted_lesson_id), text(charge.lesson_instance_id)];
    causes = sortByTime([
      ...participantRows.filter((row) => changed(row, 'lesson_instance_id')),
      ...lessonIds.flatMap((id) => rowsAfter(history.lesson.get(id), submission.submitted_at).filter((row) => changed(row, 'datetime_start'))),
    ]);
  } else if (charge.coverage_status !== 'covered' || text(charge.hmo_authorization_id) !== text(submission.hmo_authorization_id)) {
    anomaly = charge.coverage_status !== 'covered'
      ? { reason: 'coverage_changed', coverage_status: charge.coverage_status }
      : { reason: 'authorization_changed' };
    causes = sortByTime([...participantRows, ...authorizationRows]);
  } else {
    causes = sortByTime(amountChangeCauses({ charge, submission, authorization, authorizationRows, trackPriceRows }));
    if (causes.length > 0) anomaly = { reason: 'amount_changed' };
  }
  if (!anomaly) return null;
  const latest = causes[causes.length - 1] || null;
  return { ...anomaly, changed_at: latest?.changed_at || null, changed_by: latest?.changed_by || null };
}

/** The history_log rows by participant, by lesson and by authorization. */
function indexHistory(rows = []) {
  const participant = new Map();
  const lesson = new Map();
  const authorization = new Map();
  const push = (map, key, row) => {
    if (!key) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  };
  for (const row of rows) {
    if (row.entity_table === 'lesson_participants') push(participant, text(row.entity_id), row);
    else if (row.entity_table === 'lesson_instances') push(lesson, text(row.entity_id), row);
    else if (row.entity_table === 'hmo_authorizations') push(authorization, text(row.entity_id), row);
  }
  return { participant, lesson, authorization };
}

/**
 * Whether a rejected line can be submitted again now, and against which authorization: the fund's
 * one active authorization of the student and service whose dates hold the lesson, as it is today.
 * It is computed again on every load, so a quota the fund raised, or a new authorization that
 * replaced the old one, opens the line. `reasons` is empty when it can be submitted.
 */
function resubmitDecision({ charge, providerAuthorizations, client, provider, activeCountByAuthorization }) {
  const reasons = [];
  if (charge.status !== ATTENDED) reasons.push('not_attended');
  const date = charge.lesson_date;
  const active = providerAuthorizations.filter((row) => text(row.status) === 'active');
  const covering = active.filter((row) => (
    !(text(row.valid_from) && date < text(row.valid_from)) && !(text(row.expires_at) && date > text(row.expires_at))
  ));
  let authorization = null;
  if (covering.length > 1) {
    reasons.push('authorization_conflict');
  } else if (covering.length === 0) {
    if (active.some((row) => text(row.valid_from) && date < text(row.valid_from))) reasons.push('not_yet_valid');
    else if (active.some((row) => text(row.expires_at) && date > text(row.expires_at))) reasons.push('expired');
    else reasons.push('authorization_inactive');
  } else {
    [authorization] = covering;
    const slots = Math.max(0, Math.round(Number(authorization.authorized_lessons) || 0));
    if ((activeCountByAuthorization.get(text(authorization.id)) || 0) >= slots) reasons.push('quota_used');
    const requiresReference = Boolean(provider?.requires_authorization_reference || authorization?.provider_requires_authorization_reference);
    if (requiresReference && !text(authorization.authorization_reference)) reasons.push('missing_authorization_reference');
  }
  if (!text(client?.identity_number)) reasons.push('missing_identity_number');
  return { reasons, authorization };
}

/**
 * The month of one fund. `facts` and `charges` are the organisation's for the month
 * (loadBillingFacts with from/to, computeLiveCharges); `provider` is the fund's row; `payments` are
 * its received payments for the month (`{ amount }`, reversals already removed); `closure` is the
 * month's active closure with a gap, if any. `history` is history_log of the submitted
 * lines (loadSubmissionHistory); without it an anomaly still shows, without when and by whom.
 * `moved` are the hmo_moved_submissions rows of the month: a submitted line is in the month of its
 * date at the submission, so the facts must also hold the lessons the month's moved lines are on now.
 */
export function buildHmoMonth({ facts, charges, provider, month, payments = [], closure = null, history = [], moved = [] }) {
  const providerId = text(provider?.id);
  const historyIndex = indexHistory(history);
  const range = monthRange(month);
  const inMonth = (dateKey) => !range || (text(dateKey) >= range.from && text(dateKey) <= range.to);
  const movedBySubmission = new Map((moved || []).map((row) => [text(row.submission_id), row]));
  const authorizations = facts?.authorizations || [];
  const authorizationById = new Map(authorizations.map((row) => [text(row.id), row]));
  const providerAuthorizationsOf = (studentId, serviceId) => authorizations.filter((row) => (
    text(row.provider_id) === providerId && text(row.student_id) === text(studentId) && text(row.service_id) === text(serviceId)
  ));
  const submissionByParticipant = new Map();
  const rejectionByParticipant = new Map();
  const activeCountByAuthorization = new Map();
  for (const row of facts?.submissions || []) {
    const participantId = text(row.lesson_participant_id);
    if (row.rejected_at) {
      const previous = rejectionByParticipant.get(participantId);
      if (!previous || text(previous.submitted_at) <= text(row.submitted_at)) rejectionByParticipant.set(participantId, row);
    } else {
      submissionByParticipant.set(participantId, row);
      const authorizationId = text(row.hmo_authorization_id);
      activeCountByAuthorization.set(authorizationId, (activeCountByAuthorization.get(authorizationId) || 0) + 1);
    }
  }
  const participantById = new Map((facts?.participants || []).map((row) => [text(row.id), row]));
  const clientById = new Map((facts?.clients || []).map((row) => [text(row.id), row]));

  const lines = [];
  for (const charge of charges || []) {
    const participantId = text(charge.lesson_participant_id);
    const row = participantById.get(participantId) || {};
    const submission = submissionByParticipant.get(participantId) || null;
    const rejection = submission ? null : (rejectionByParticipant.get(participantId) || null);
    const submittedRow = submission || rejection;
    const submittedAuthorization = submittedRow ? authorizationById.get(text(submittedRow.hmo_authorization_id)) : null;
    const coveringAuthorization = authorizationById.get(text(charge.hmo_authorization_id)) || null;
    const providerAuthorizations = providerAuthorizationsOf(charge.student_id, charge.service_id);
    // A submitted line is in the month of its lesson date at the submission; any other, of its lesson.
    const movedRow = submittedRow ? movedBySubmission.get(text(submittedRow.id)) || null : null;
    const lineDate = movedRow ? localDateKey(movedRow.submitted_start) : charge.lesson_date;
    if (!inMonth(lineDate)) continue;

    // The line belongs to this fund by its submission, else by the authorization that covers it,
    // else by any authorization of this fund for the student and service.
    let belongs;
    if (submittedAuthorization) belongs = text(submittedAuthorization.provider_id) === providerId;
    else if (coveringAuthorization) belongs = text(coveringAuthorization.provider_id) === providerId;
    else belongs = providerAuthorizations.length > 0;
    if (!belongs) continue;

    let stage;
    let reasons = [];
    let anomaly = null;
    let resubmitAuthorization = null;
    if (submission) {
      stage = 'submitted';
      anomaly = anomalyOf({
        charge, submission, history: historyIndex, moved: movedRow, authorization: submittedAuthorization, trackPriceRows: facts?.trackPriceRows,
      });
    } else if (rejection) {
      stage = text(rejection.resolution) === 'closed' ? 'closed' : 'rejected';
      if (stage === 'rejected') {
        const decision = resubmitDecision({
          charge, providerAuthorizations, client: clientById.get(text(charge.client_profile_id)), provider, activeCountByAuthorization,
        });
        reasons = decision.reasons;
        resubmitAuthorization = decision.authorization;
      }
    } else if (charge.unmarked) {
      stage = 'unmarked';
    } else if (charge.status === ATTENDED) {
      const client = clientById.get(text(charge.client_profile_id));
      reasons = exceptionReasons({ charge, authorization: coveringAuthorization, providerAuthorizations, client, provider });
      stage = reasons.length > 0 ? 'exception' : 'ready';
    } else {
      continue;
    }

    const authorization = submittedAuthorization || coveringAuthorization || providerAuthorizations[0] || null;
    const client = clientById.get(text(charge.client_profile_id));
    lines.push({
      lesson_participant_id: participantId,
      lesson_instance_id: charge.lesson_instance_id,
      student_id: charge.student_id,
      client_profile_id: charge.client_profile_id,
      client_name: fullName(client),
      identity_number: text(client?.identity_number) || null,
      lesson_date: lineDate,
      datetime_start: movedRow ? movedRow.submitted_start : charge.datetime_start,
      // The lesson's date today, when it moved after the submission.
      moved_to: movedRow ? { lesson_date: charge.lesson_date, datetime_start: charge.datetime_start } : null,
      service_name: row.service_name || null,
      instructor_name: row.instructor_name || null,
      participant_status: charge.status,
      stage,
      reasons,
      anomaly,
      claim_amount: ['submitted', 'rejected', 'closed'].includes(stage) ? coerceAgorot(charge.hmo_slot_claim_amount) : coerceAgorot(charge.hmo_claim_amount),
      client_amount: charge.counted ? coerceAgorot(charge.amount) : 0,
      // What the client pays if the fund rejects the line: the copay or the regular price (null when unknown).
      copay_amount: charge.copay_amount ?? null,
      regular_amount: charge.regular_amount ?? null,
      hmo_authorization_id: authorization?.id || null,
      authorization_reference: text(authorization?.authorization_reference) || null,
      authorized_lessons: authorization?.authorized_lessons ?? null,
      slot: charge.coverage_status === 'covered' ? charge.hmo_slot : null,
      submission: submission
        ? { id: submission.id || null, submitted_at: submission.submitted_at || null, created_by: submission.created_by || null }
        : null,
      rejection: rejection
        ? {
          id: rejection.id || null,
          submitted_at: rejection.submitted_at || null,
          rejected_at: rejection.rejected_at || null,
          reason: text(rejection.rejection_reason) || null,
          client_charge: text(rejection.client_charge) === 'full' ? 'full' : 'copay',
          resolution: text(rejection.resolution) || null,
          resolution_note: text(rejection.resolution_note) || null,
          rejected_by: rejection.rejected_by || null,
          resolved_at: rejection.resolved_at || null,
          resolved_by: rejection.resolved_by || null,
          // The authorization a new submission would go against; null when it cannot be submitted.
          resubmit_authorization_id: resubmitAuthorization && reasons.length === 0 ? resubmitAuthorization.id || null : null,
        }
        : null,
    });
  }
  lines.sort((left, right) => (
    left.client_name.localeCompare(right.client_name, 'he')
    || text(left.datetime_start).localeCompare(text(right.datetime_start))
  ));

  const sum = (stage) => lines.filter((line) => line.stage === stage).reduce((total, line) => total + line.claim_amount, 0);
  const count = (stage) => lines.filter((line) => line.stage === stage).length;
  const expected = sum('submitted');
  const received = (payments || []).reduce((total, payment) => total + coerceAgorot(payment?.amount), 0);
  let paymentStatus = 'nothing_submitted';
  if (expected > 0 || received > 0) {
    if (received <= 0) paymentStatus = 'not_paid';
    else if (received >= expected) paymentStatus = 'paid';
    else paymentStatus = 'partly_paid';
  }
  const openRejections = count('rejected');
  if (closure && paymentStatus !== 'paid') paymentStatus = 'closed_with_gap';
  // Closing with a gap is not a shortcut around a rejected line: every one must be resolved first.
  const canCloseWithGap = !closure && expected > received && openRejections === 0;

  const totals = {
      ready: { count: count('ready'), amount: sum('ready') },
      submitted: { count: count('submitted'), amount: expected },
      exceptions: count('exception'),
      unmarked: count('unmarked'),
      anomalies: lines.filter((line) => line.anomaly).length,
      rejected: { count: openRejections, amount: sum('rejected') },
      closed: { count: count('closed'), amount: sum('closed') },
  };
  const payment = {
      expected,
      received,
      gap: expected - received,
      status: paymentStatus,
      can_close_with_gap: canCloseWithGap,
      closure: closure
        ? { id: closure.id || null, gap_amount: coerceAgorot(closure.gap_amount), reason: text(closure.reason) || null, closed_at: closure.closed_at || null }
        : null,
  };

  return {
    provider: { id: providerId, name: provider?.name || null, requires_authorization_reference: Boolean(provider?.requires_authorization_reference) },
    month,
    lines,
    totals,
    payment,
    progress: hmoMonthProgress({ lineCount: lines.length, totals, payment }),
  };
}

/**
 * Where a fund's month stands (the screen's four steps) and the one next action. Computed from the
 * month's totals and payment only:
 *   - `prepare` is done when no lesson is left unmarked;
 *   - `submit` is done when nothing is ready to submit (an exception does not hold the month back: it
 *     may never become submittable, for example a lesson beyond the authorization's quota);
 *   - `payment` is done when the month is paid in full or closed with a gap and no rejected line is
 *     open, or when nothing was submitted and nothing is left to submit;
 *   - `closed` follows `payment`.
 * `next.action` is one of: mark_unmarked, submit_ready, handle_rejections, record_payment
 * (submitted, nothing received), payment_gap (partly paid), done. `waiting` is true when the next
 * move is the fund's (record_payment). Returns null for a month with no lesson of the fund.
 */
export function hmoMonthProgress({ lineCount, totals, payment }) {
  if (!lineCount) return null;
  const prepared = totals.unmarked === 0;
  const submitted = prepared && totals.ready.count === 0;
  const settled = ['paid', 'closed_with_gap'].includes(payment.status)
    || (payment.status === 'nothing_submitted' && totals.submitted.count === 0);
  const paid = submitted && settled && totals.rejected.count === 0;
  const done = [prepared, submitted, paid, paid];
  const keys = ['prepare', 'submit', 'payment', 'closed'];
  const currentIndex = done.indexOf(false);
  const steps = keys.map((key, index) => ({
    key,
    status: done[index] ? 'done' : (index === currentIndex ? 'current' : 'todo'),
  }));

  let next;
  if (!prepared) next = { action: 'mark_unmarked', count: totals.unmarked };
  else if (totals.ready.count > 0) next = { action: 'submit_ready', count: totals.ready.count, amount: totals.ready.amount };
  else if (totals.rejected.count > 0) next = { action: 'handle_rejections', count: totals.rejected.count, amount: totals.rejected.amount };
  else if (payment.status === 'not_paid') next = { action: 'record_payment', amount: payment.expected };
  else if (payment.status === 'partly_paid') next = { action: 'payment_gap', amount: payment.gap, can_close_with_gap: payment.can_close_with_gap };
  else next = { action: 'done' };
  next.exceptions = totals.exceptions;
  next.waiting = next.action === 'record_payment';

  return { steps, current: currentIndex === -1 ? null : keys[currentIndex], next };
}

// ---------------------------------------------------------------------------------------------
// Reads and writes. Every caller authorises first (ensureMembership, admin or office).
// ---------------------------------------------------------------------------------------------

async function loadProvider(client, orgId, providerId) {
  const { data, error } = await withOrgScope(client, 'hmo_providers', orgId)
    .select('id, name, is_active, requires_authorization_reference')
    .eq('id', providerId)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

/**
 * The funds' payments for a service month ('YYYY-MM-01'), without those cancelled by a reversal: one
 * fund's when providerId is given, else every fund's (each row has hmo_provider_id).
 */
async function loadMonthPayments(client, orgId, providerId, serviceMonth) {
  let query = withOrgScope(client, 'ledger_transactions', orgId)
    .select('id, hmo_provider_id, amount, effective_at, external_reference, notes, created_at')
    .eq('source_type', 'hmo_invoice_payment')
    .eq('direction', 'CREDIT')
    .eq('service_month', serviceMonth);
  if (providerId) query = query.eq('hmo_provider_id', providerId);
  const { data, error } = await query;
  if (error) throw error;
  const payments = data || [];
  if (payments.length === 0) return [];
  const { data: reversals, error: reversalError } = await selectInChunks(
    () => withOrgScope(client, 'ledger_transactions', orgId).select('reverses_transaction_id').eq('source_type', 'reversal'),
    'reverses_transaction_id',
    payments.map((row) => row.id),
  );
  if (reversalError) throw reversalError;
  const cancelled = new Set((reversals || []).map((row) => row.reverses_transaction_id));
  return payments.filter((row) => !cancelled.has(row.id));
}

/** The funds' active closures with a gap for a service month ('YYYY-MM-01'); one fund's when providerId is given. */
async function loadMonthClosures(client, orgId, providerId, serviceMonth) {
  let query = withOrgScope(client, 'hmo_month_closures', orgId)
    .select('id, hmo_provider_id, gap_amount, reason, closed_at, closed_by')
    .eq('service_month', serviceMonth)
    .is('voided_at', null);
  if (providerId) query = query.eq('hmo_provider_id', providerId);
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

/**
 * How many participants of a lesson have an active HMO submission (not voided, not rejected): the
 * calendar warns before such a lesson moves to another date, since the fund was billed for its date
 * (owner decision 2026-12-23).
 */
export async function countSubmittedParticipantsOfLesson(client, orgId, lessonInstanceId) {
  const { data: participants, error } = await withOrgScope(client, 'lesson_participants', orgId)
    .select('id')
    .eq('lesson_instance_id', lessonInstanceId);
  if (error) throw error;
  const ids = (participants || []).map((row) => text(row.id)).filter(Boolean);
  if (ids.length === 0) return 0;
  const { data, error: submissionsError } = await selectInChunks(
    () => withOrgScope(client, 'insurance_submissions', orgId)
      .select('lesson_participant_id')
      .is('voided_at', null)
      .is('rejected_at', null),
    'lesson_participant_id',
    ids,
  );
  if (submissionsError) throw submissionsError;
  return new Set((data || []).map((row) => text(row.lesson_participant_id))).size;
}

/**
 * The submitted lines whose lesson date changed after their submission (hmo_moved_submissions), with
 * from/to those whose date then or today is in the range; all of them without a range.
 */
export async function loadMovedSubmissions(client, orgId, { from = null, to = null } = {}) {
  const { data, error } = await client.rpc('hmo_moved_submissions', {
    p_org_id: orgId,
    p_from: from || null,
    p_to: to || null,
    p_time_zone: resolveOrgTimeZone(orgId),
  });
  if (error) throw error;
  return data || [];
}

/**
 * The facts of a month and its moved lines: the facts also reach the days the month's moved lines
 * are on today, so their lessons are computed and kept in the month they were submitted for.
 */
async function loadMonthFacts(client, orgId, range) {
  const moved = await loadMovedSubmissions(client, orgId, range);
  const days = [range.from, range.to, ...moved.map((row) => localDateKey(row.current_start)).filter(Boolean)].sort();
  const facts = await loadBillingFacts(client, orgId, { from: days[0], to: days[days.length - 1] });
  return { facts, moved };
}

/**
 * The history (history_log) of a fund's submitted lines since their submission: the rows of each
 * submitted participant, of its lesson then and today, and of each submitted authorization, from the
 * earliest submission on.
 */
export async function loadSubmissionHistory(client, orgId, { submissions = [], authorizations = [], providerId, participants = [], moved = [] }) {
  const providerAuthorizationIds = new Set((authorizations || [])
    .filter((row) => text(row.provider_id) === text(providerId))
    .map((row) => text(row.id)));
  const active = (submissions || []).filter((row) => !row.rejected_at && providerAuthorizationIds.has(text(row.hmo_authorization_id)));
  if (active.length === 0) return [];
  const since = active.map((row) => text(row.submitted_at)).filter(Boolean).sort()[0];
  if (!since) return [];
  const columns = 'entity_table, entity_id, changed_fields, old_values, new_values, changed_by, changed_by_system, changed_at';
  const query = (entityTable) => () => withOrgScope(client, 'history_log', orgId)
    .select(columns)
    .eq('entity_table', entityTable)
    .gte('changed_at', since);
  const participantIds = [...new Set(active.map((row) => text(row.lesson_participant_id)))];
  const authorizationIds = [...new Set(active.map((row) => text(row.hmo_authorization_id)))];
  const lessonByParticipant = new Map((participants || []).map((row) => [text(row.id), text(row.lesson_instance_id)]));
  const lessonIds = [...new Set([
    ...participantIds.map((id) => lessonByParticipant.get(id)),
    ...(moved || []).map((row) => text(row.submitted_lesson_id)),
  ].filter(Boolean))];
  const [participantRows, lessonRows, authorizationRows] = await Promise.all([
    selectInChunks(query('lesson_participants'), 'entity_id', participantIds),
    selectInChunks(query('lesson_instances'), 'entity_id', lessonIds),
    selectInChunks(query('hmo_authorizations'), 'entity_id', authorizationIds),
  ]);
  if (participantRows.error) throw participantRows.error;
  if (lessonRows.error) throw lessonRows.error;
  if (authorizationRows.error) throw authorizationRows.error;
  return [...(participantRows.data || []), ...(lessonRows.data || []), ...(authorizationRows.data || [])];
}

export async function fetchHmoMonth(client, { orgId, providerId, month, now = new Date() }) {
  const range = monthRange(month);
  if (!range) throw new Error('invalid_month');
  const provider = await loadProvider(client, orgId, normalizeString(providerId));
  if (!provider) return null;
  const [{ facts, moved }, payments, closures] = await Promise.all([
    loadMonthFacts(client, orgId, range),
    loadMonthPayments(client, orgId, provider.id, range.from),
    loadMonthClosures(client, orgId, provider.id, range.from),
  ]);
  const history = await loadSubmissionHistory(client, orgId, {
    submissions: facts.submissions, authorizations: facts.authorizations, providerId: provider.id, participants: facts.participants, moved,
  });
  const { charges } = computeLiveCharges(facts, { now });
  const view = buildHmoMonth({ facts, charges, provider, month, payments, closure: closures[0] || null, history, moved });
  return { ...view, lines: await withActorNames(client, view.lines), payments };
}

/**
 * Adds the names of the people behind a line from their profiles: who rejected it and who closed
 * it (`rejected_by_name`, `resolved_by_name`), and who made the change behind an anomaly
 * (`changed_by_name`). The user ids come from the organisation's own submissions and history.
 */
async function withActorNames(client, lines) {
  const ids = [...new Set(lines.flatMap((line) => [
    line.rejection?.rejected_by, line.rejection?.resolved_by, line.anomaly?.changed_by,
  ]).filter(Boolean))];
  if (ids.length === 0) return lines;
  const { data, error } = await selectInChunks(() => client.from('profiles').select('id, first_name, last_name'), 'id', ids);
  if (error) throw error;
  const names = new Map((data || []).map((row) => [text(row.id), buildAccountDisplayName({ profile: row })]));
  const nameOf = (id) => names.get(text(id)) || null;
  return lines.map((line) => {
    let next = line;
    if (line.rejection) {
      next = {
        ...next,
        rejection: { ...line.rejection, rejected_by_name: nameOf(line.rejection.rejected_by), resolved_by_name: nameOf(line.rejection.resolved_by) },
      };
    }
    if (line.anomaly) next = { ...next, anomaly: { ...line.anomaly, changed_by_name: nameOf(line.anomaly.changed_by) } };
    return next;
  });
}

const WAITING_ORDER = { true: 1, false: 0 };

/**
 * One line per fund for a month (the funds rail): the active funds that have lessons in the month,
 * each with its lesson count, totals, payment and progress, ordered by what needs the office first,
 * then what waits for the fund, then what is done; and the active funds with no lesson in the month.
 * Every fund is built from one load of the month's facts.
 */
export function buildHmoFunds({ facts, charges, providers, month, paymentsByProvider = new Map(), closureByProvider = new Map(), moved = [] }) {
  const funds = [];
  const withoutLessons = [];
  for (const provider of providers || []) {
    const view = buildHmoMonth({
      facts,
      charges,
      provider,
      month,
      payments: paymentsByProvider.get(text(provider.id)) || [],
      closure: closureByProvider.get(text(provider.id)) || null,
      moved,
    });
    if (!view.progress) {
      withoutLessons.push({ id: view.provider.id, name: view.provider.name });
      continue;
    }
    funds.push({
      provider: { id: view.provider.id, name: view.provider.name },
      lesson_count: view.lines.length,
      totals: view.totals,
      payment: view.payment,
      progress: view.progress,
    });
  }
  const rank = (fund) => (fund.progress.next.action === 'done' ? 2 : WAITING_ORDER[fund.progress.next.waiting]);
  funds.sort((left, right) => rank(left) - rank(right) || text(left.provider.name).localeCompare(text(right.provider.name), 'he'));
  withoutLessons.sort((left, right) => text(left.name).localeCompare(text(right.name), 'he'));
  return { month, funds, without_lessons: withoutLessons };
}

function groupByProvider(rows) {
  const map = new Map();
  for (const row of rows || []) {
    const key = text(row.hmo_provider_id);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return map;
}

/** The funds rail of a month: every active fund of the organisation (buildHmoFunds). */
export async function fetchHmoFunds(client, { orgId, month, now = new Date() }) {
  const range = monthRange(month);
  if (!range) throw new Error('invalid_month');
  const { data: providers, error } = await withOrgScope(client, 'hmo_providers', orgId)
    .select('id, name, is_active, requires_authorization_reference')
    .eq('is_active', true);
  if (error) throw error;
  const [{ facts, moved }, payments, closures] = await Promise.all([
    loadMonthFacts(client, orgId, range),
    loadMonthPayments(client, orgId, null, range.from),
    loadMonthClosures(client, orgId, null, range.from),
  ]);
  const { charges } = computeLiveCharges(facts, { now });
  const closureByProvider = new Map(closures.map((row) => [text(row.hmo_provider_id), row]));
  return buildHmoFunds({ facts, charges, providers: providers || [], month, paymentsByProvider: groupByProvider(payments), closureByProvider, moved });
}

// ---------------------------------------------------------------------------------------------
// Open months before this one (the funds rail). A month's expected amount is computed live, so the
// screen first gets the months that may be open (one light read of the submissions), then each
// month's balances, one month at a time, and shows its progress. Nothing is cached.
// ---------------------------------------------------------------------------------------------

/**
 * The fund months before `currentMonth` that may still be open: a month with an active submission or
 * an open rejection, and no active closure. `submissions` rows are
 * `{ provider_id, month, submitted_at }`; `closures` rows `{ hmo_provider_id, service_month }`.
 * Returns the months oldest first, and per fund its months oldest first with the first submission.
 */
export function groupOpenMonthCandidates({ submissions = [], closures = [], currentMonth }) {
  const closed = new Set(closures.map((row) => `${text(row.hmo_provider_id)}|${text(row.service_month).slice(0, 7)}`));
  const byFund = new Map();
  for (const row of submissions) {
    const providerId = text(row.provider_id);
    const month = text(row.month);
    if (!providerId || !month || month >= currentMonth || closed.has(`${providerId}|${month}`)) continue;
    if (!byFund.has(providerId)) byFund.set(providerId, new Map());
    const months = byFund.get(providerId);
    const first = months.get(month);
    if (!first || text(row.submitted_at) < first) months.set(month, text(row.submitted_at));
  }
  const allMonths = new Set();
  const funds = [...byFund.entries()].map(([providerId, months]) => {
    const list = [...months.entries()]
      .map(([month, firstSubmittedAt]) => ({ month, first_submitted_at: firstSubmittedAt }))
      .sort((left, right) => left.month.localeCompare(right.month));
    list.forEach((item) => allMonths.add(item.month));
    return { provider_id: providerId, months: list };
  });
  funds.sort((left, right) => left.months[0].month.localeCompare(right.months[0].month) || left.provider_id.localeCompare(right.provider_id));
  return { months: [...allMonths].sort(), funds };
}

const CANDIDATE_PAGE = 1000;

/**
 * The months before this one that may be open, per fund (groupOpenMonthCandidates), with each fund's
 * name and the age in days of each month's first submission. A disabled fund is included: what it
 * owes is still owed.
 */
export async function fetchHmoOpenMonthCandidates(client, { orgId, now = new Date() }) {
  const rows = [];
  for (let from = 0; ; from += CANDIDATE_PAGE) {
    const { data, error } = await withOrgScope(client, 'insurance_submissions', orgId)
      .select('id, submitted_at, authorization:hmo_authorizations!inner(provider_id), participant:lesson_participants!inner(instance:lesson_instances!inner(datetime_start))')
      .is('voided_at', null)
      .or('rejected_at.is.null,resolution.is.null')
      .order('id')
      .range(from, from + CANDIDATE_PAGE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < CANDIDATE_PAGE) break;
  }
  const { data: closures, error: closureError } = await withOrgScope(client, 'hmo_month_closures', orgId)
    .select('hmo_provider_id, service_month')
    .is('voided_at', null);
  if (closureError) throw closureError;
  // A line is in the month of its lesson at the submission, even when the lesson moved later.
  const movedStart = new Map((await loadMovedSubmissions(client, orgId)).map((row) => [text(row.submission_id), row.submitted_start]));

  const submissions = rows.map((row) => {
    const start = movedStart.get(text(row.id)) || row.participant?.instance?.datetime_start;
    return { provider_id: row.authorization?.provider_id, month: start ? localMonthKey(start) : null, submitted_at: row.submitted_at };
  });
  const grouped = groupOpenMonthCandidates({ submissions, closures: closures || [], currentMonth: currentMonthKey(undefined, now) });

  const { data: providers, error: providerError } = await selectInChunks(
    () => withOrgScope(client, 'hmo_providers', orgId).select('id, name'),
    'id',
    grouped.funds.map((fund) => fund.provider_id),
  );
  if (providerError) throw providerError;
  const names = new Map((providers || []).map((row) => [text(row.id), row.name]));
  const today = todayKey(undefined, now);
  return {
    months: grouped.months,
    funds: grouped.funds.map((fund) => ({
      provider: { id: fund.provider_id, name: names.get(fund.provider_id) || null },
      months: fund.months.map((item) => ({
        ...item,
        age_days: item.first_submitted_at ? diffDays(localDateKey(item.first_submitted_at), today) : null,
      })),
    })),
  };
}

/**
 * Where each fund's month stands, for the open months list: every fund with a submitted or rejected
 * line in the month. `open` is true when the month is not paid or partly paid, or has a rejected line
 * still open; `missing` is what the fund has not paid of the submitted amount.
 */
export function buildHmoMonthBalances({ facts, charges, providers, month, paymentsByProvider = new Map(), closureByProvider = new Map(), moved = [] }) {
  const funds = [];
  for (const provider of providers || []) {
    const view = buildHmoMonth({
      facts,
      charges,
      provider,
      month,
      payments: paymentsByProvider.get(text(provider.id)) || [],
      closure: closureByProvider.get(text(provider.id)) || null,
      moved,
    });
    const { totals, payment } = view;
    if (totals.submitted.count === 0 && totals.rejected.count === 0 && payment.received === 0) continue;
    const unpaid = ['not_paid', 'partly_paid'].includes(payment.status);
    funds.push({
      provider_id: view.provider.id,
      open: unpaid || totals.rejected.count > 0,
      status: payment.status,
      expected: payment.expected,
      received: payment.received,
      missing: unpaid ? Math.max(0, payment.gap) : 0,
      open_rejections: totals.rejected.count,
    });
  }
  return { month, funds };
}

/** One month's balances for every fund of the organisation, a disabled one included (buildHmoMonthBalances). */
export async function fetchHmoMonthBalances(client, { orgId, month, now = new Date() }) {
  const range = monthRange(month);
  if (!range) throw new Error('invalid_month');
  const { data: providers, error } = await withOrgScope(client, 'hmo_providers', orgId)
    .select('id, name, is_active, requires_authorization_reference');
  if (error) throw error;
  const [{ facts, moved }, payments, closures] = await Promise.all([
    loadMonthFacts(client, orgId, range),
    loadMonthPayments(client, orgId, null, range.from),
    loadMonthClosures(client, orgId, null, range.from),
  ]);
  const { charges } = computeLiveCharges(facts, { now });
  const closureByProvider = new Map(closures.map((row) => [text(row.hmo_provider_id), row]));
  return buildHmoMonthBalances({ facts, charges, providers: providers || [], month, paymentsByProvider: groupByProvider(payments), closureByProvider, moved });
}

/**
 * Marks the given lines of a fund's month as submitted. Only lines that are ready now are marked
 * (the month is computed again here, so a stale screen cannot submit an exception); the rest are
 * returned as skipped.
 */
export async function markHmoLinesSubmitted(client, { orgId, providerId, month, participantIds, actorUserId, now = new Date() }) {
  const view = await fetchHmoMonth(client, { orgId, providerId, month, now });
  if (!view) return null;
  const requested = new Set((participantIds || []).map(normalizeString).filter(Boolean));
  const ready = view.lines.filter((line) => requested.has(line.lesson_participant_id) && line.stage === 'ready');
  const readyIds = new Set(ready.map((line) => line.lesson_participant_id));
  const skipped = [...requested].filter((id) => !readyIds.has(id));
  if (ready.length === 0) return { submitted: 0, skipped };
  const { data, error } = await client.rpc('mark_insurance_submissions', {
    p_org_id: orgId,
    p_lines: ready.map((line) => ({ lesson_participant_id: line.lesson_participant_id, hmo_authorization_id: line.hmo_authorization_id })),
    p_actor_user_id: actorUserId || null,
  });
  if (error) throw error;
  const inserted = Array.isArray(data?.inserted) ? data.inserted : [];
  const insertedIds = new Set(inserted.map((row) => row.lesson_participant_id));
  return { submitted: inserted.length, skipped: [...skipped, ...ready.map((line) => line.lesson_participant_id).filter((id) => !insertedIds.has(id))] };
}

/**
 * Voids an active submission marked by mistake; the row stays, so the history keeps it. A rejected
 * one is not voided: the fund's rejection is resolved (submitted again or closed) instead.
 */
export async function voidHmoSubmission(client, { orgId, submissionId, actorUserId, now = new Date() }) {
  const { data, error } = await withOrgScope(client, 'insurance_submissions', orgId)
    .update({ voided_at: now.toISOString(), voided_by: actorUserId || null })
    .eq('id', normalizeString(submissionId))
    .is('voided_at', null)
    .is('rejected_at', null)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

/**
 * The fund rejected a submitted line. The row stays, with the rejection: it is no longer active, so
 * the line leaves the expected amount and its slot is free. `clientCharge` is what the client pays
 * for the lesson: 'copay' (the default) or 'full' (the regular price). Returns null when the
 * submission is not active in the organisation.
 */
export async function rejectHmoSubmission(client, { orgId, submissionId, reason, clientCharge = 'copay', actorUserId, now = new Date() }) {
  const { data, error } = await withOrgScope(client, 'insurance_submissions', orgId)
    .update({
      rejected_at: now.toISOString(),
      rejected_by: actorUserId || null,
      rejection_reason: text(reason) || null,
      client_charge: clientCharge === 'full' ? 'full' : 'copay',
    })
    .eq('id', normalizeString(submissionId))
    .is('voided_at', null)
    .is('rejected_at', null)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

/**
 * A rejected line, still open, is submitted again ("הוגש מחדש"): the line of the month must be
 * `rejected` with no reason against it now (the month is computed again here). The RPC writes the
 * new active row and resolves the rejection in one transaction, and checks the authorization's quota
 * under the organisation's lock. Returns `{ status }`: 'resubmitted', 'not_found' or 'not_allowed'
 * (with `reasons`).
 */
export async function resubmitHmoLine(client, { orgId, providerId, month, submissionId, actorUserId, now = new Date() }) {
  const view = await fetchHmoMonth(client, { orgId, providerId, month, now });
  if (!view) return { status: 'not_found' };
  const id = normalizeString(submissionId);
  const line = view.lines.find((candidate) => candidate.rejection?.id === id);
  if (!line) return { status: 'not_found' };
  if (line.stage !== 'rejected') return { status: 'not_allowed', reasons: ['not_open'] };
  if (line.reasons.length > 0 || !line.rejection.resubmit_authorization_id) {
    return { status: 'not_allowed', reasons: line.reasons.length > 0 ? line.reasons : ['authorization_inactive'] };
  }
  const { data, error } = await client.rpc('resubmit_insurance_submission', {
    p_org_id: orgId,
    p_submission_id: id,
    p_authorization_id: line.rejection.resubmit_authorization_id,
    p_actor_user_id: actorUserId || null,
  });
  if (error) throw error;
  const outcome = text(data?.outcome);
  if (outcome === 'resubmitted') return { status: 'resubmitted', submission_id: data.submission_id || null };
  return { status: 'not_allowed', reasons: [outcome || 'not_open'] };
}

/**
 * What the client pays for a rejected line that was not submitted again: 'copay' or 'full'. Returns
 * null when the row is not a rejection that still decides the client's charge.
 */
export async function setHmoRejectionClientCharge(client, { orgId, submissionId, clientCharge }) {
  const { data, error } = await withOrgScope(client, 'insurance_submissions', orgId)
    .update({ client_charge: clientCharge === 'full' ? 'full' : 'copay' })
    .eq('id', normalizeString(submissionId))
    .is('voided_at', null)
    .not('rejected_at', 'is', null)
    .or('resolution.is.null,resolution.eq.closed')
    .select('id, client_charge')
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

/** A rejected line, still open, is closed without a new submission; it stays not paid. */
export async function closeHmoRejection(client, { orgId, submissionId, note, actorUserId, now = new Date() }) {
  const { data, error } = await withOrgScope(client, 'insurance_submissions', orgId)
    .update({ resolution: 'closed', resolved_at: now.toISOString(), resolved_by: actorUserId || null, resolution_note: text(note) || null })
    .eq('id', normalizeString(submissionId))
    .is('voided_at', null)
    .not('rejected_at', 'is', null)
    .is('resolution', null)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

/**
 * Closes a fund's month paid less than submitted, with the gap and the reason. Allowed only when the
 * month computed now can close (`can_close_with_gap`: a gap, no open rejected line, no closure yet).
 * Returns `{ status }`: 'closed' (with the closure), 'not_found' or 'not_allowed'.
 */
export async function closeHmoMonthWithGap(client, { orgId, providerId, month, reason, actorUserId, now = new Date() }) {
  const view = await fetchHmoMonth(client, { orgId, providerId, month, now });
  if (!view) return { status: 'not_found' };
  if (!view.payment.can_close_with_gap) return { status: 'not_allowed', payment: view.payment, open_rejections: view.totals.rejected.count };
  const { data, error } = await withOrgScope(client, 'hmo_month_closures', orgId)
    .insert({
      org_id: orgId,
      hmo_provider_id: view.provider.id,
      service_month: monthRange(month).from,
      gap_amount: view.payment.gap,
      reason: text(reason),
      closed_by: actorUserId || null,
    })
    .select('id, gap_amount, reason, closed_at')
    .single();
  if (error) {
    // Another office user closed the month a moment ago (the active-closure unique index).
    if (error.code === '23505') return { status: 'not_allowed', payment: view.payment, open_rejections: 0 };
    throw error;
  }
  return { status: 'closed', closure: data };
}

/** Reopens a month closed with a gap; the closure row stays, voided. */
export async function reopenHmoMonth(client, { orgId, closureId, actorUserId, now = new Date() }) {
  const { data, error } = await withOrgScope(client, 'hmo_month_closures', orgId)
    .update({ voided_at: now.toISOString(), voided_by: actorUserId || null })
    .eq('id', normalizeString(closureId))
    .is('voided_at', null)
    .select('id')
    .maybeSingle();
  if (error) throw error;
  return data || null;
}
