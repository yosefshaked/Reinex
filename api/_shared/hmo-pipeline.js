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
 *   - `submitted`: marked as submitted; `anomaly` says the lesson changed after its submission;
 *   - `rejected`: the fund rejected it and it is still open (owner decisions 2026-12-16): it leaves
 *     the expected amount and frees its slot; it is submitted again or closed;
 *   - `closed`: a rejected line closed without a new submission (it stays not paid).
 * A no-show or a cancellation is never submitted and is not a line, unless it was submitted first.
 * A month paid less than submitted is closed with its gap only when no rejected line is open.
 */
import { coerceAgorot } from './currency.js';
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

/** What changed in a submitted line since its submission; null when nothing did. */
function anomalyOf({ charge, submission }) {
  if (charge.status !== ATTENDED) return { reason: 'status_changed', participant_status: charge.status };
  if (charge.coverage_status !== 'covered') return { reason: 'coverage_changed', coverage_status: charge.coverage_status };
  if (text(charge.hmo_authorization_id) !== text(submission.hmo_authorization_id)) return { reason: 'authorization_changed' };
  return null;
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
 * month's active closure with a gap, if any.
 */
export function buildHmoMonth({ facts, charges, provider, month, payments = [], closure = null }) {
  const providerId = text(provider?.id);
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
      anomaly = anomalyOf({ charge, submission });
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
      lesson_date: charge.lesson_date,
      datetime_start: charge.datetime_start,
      service_name: row.service_name || null,
      instructor_name: row.instructor_name || null,
      participant_status: charge.status,
      stage,
      reasons,
      anomaly,
      claim_amount: ['submitted', 'rejected', 'closed'].includes(stage) ? coerceAgorot(charge.hmo_slot_claim_amount) : coerceAgorot(charge.hmo_claim_amount),
      client_amount: charge.counted ? coerceAgorot(charge.amount) : 0,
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

  return {
    provider: { id: providerId, name: provider?.name || null, requires_authorization_reference: Boolean(provider?.requires_authorization_reference) },
    month,
    lines,
    totals: {
      ready: { count: count('ready'), amount: sum('ready') },
      submitted: { count: count('submitted'), amount: expected },
      exceptions: count('exception'),
      unmarked: count('unmarked'),
      anomalies: lines.filter((line) => line.anomaly).length,
      rejected: { count: openRejections, amount: sum('rejected') },
      closed: { count: count('closed'), amount: sum('closed') },
    },
    payment: {
      expected,
      received,
      gap: expected - received,
      status: paymentStatus,
      can_close_with_gap: canCloseWithGap,
      closure: closure
        ? { id: closure.id || null, gap_amount: coerceAgorot(closure.gap_amount), reason: text(closure.reason) || null, closed_at: closure.closed_at || null }
        : null,
    },
  };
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

/** The fund's payments for a service month ('YYYY-MM-01'), without those cancelled by a reversal. */
async function loadMonthPayments(client, orgId, providerId, serviceMonth) {
  const { data, error } = await withOrgScope(client, 'ledger_transactions', orgId)
    .select('id, amount, effective_at, external_reference, notes, created_at')
    .eq('hmo_provider_id', providerId)
    .eq('source_type', 'hmo_invoice_payment')
    .eq('direction', 'CREDIT')
    .eq('service_month', serviceMonth);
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

/** The fund's active closure with a gap for a service month ('YYYY-MM-01'), or null. */
async function loadMonthClosure(client, orgId, providerId, serviceMonth) {
  const { data, error } = await withOrgScope(client, 'hmo_month_closures', orgId)
    .select('id, gap_amount, reason, closed_at, closed_by')
    .eq('hmo_provider_id', providerId)
    .eq('service_month', serviceMonth)
    .is('voided_at', null)
    .maybeSingle();
  if (error) throw error;
  return data || null;
}

/** The month view of one fund, or null when the fund is not in the organisation. */
export async function fetchHmoMonth(client, { orgId, providerId, month, now = new Date() }) {
  const range = monthRange(month);
  if (!range) throw new Error('invalid_month');
  const provider = await loadProvider(client, orgId, normalizeString(providerId));
  if (!provider) return null;
  const [facts, payments, closure] = await Promise.all([
    loadBillingFacts(client, orgId, { from: range.from, to: range.to }),
    loadMonthPayments(client, orgId, provider.id, range.from),
    loadMonthClosure(client, orgId, provider.id, range.from),
  ]);
  const { charges } = computeLiveCharges(facts, { now });
  return { ...buildHmoMonth({ facts, charges, provider, month, payments, closure }), payments };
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
