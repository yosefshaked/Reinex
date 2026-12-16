/**
 * The HMO pipeline month (stage 7 S7): the stages, the exception reasons, the submitted lines and
 * their anomalies, and the payment status, over charges the live engine computes.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { computeLiveCharges } from '../api/_shared/billing-facts.js';
import { buildHmoMonth, monthRange } from '../api/_shared/hmo-pipeline.js';
import { buildFinancePolicies } from '../api/_shared/employee-finance.js';

const NOW = new Date('2027-02-15T12:00:00Z');
const PROVIDER = { id: 'clalit', name: 'כללית', requires_authorization_reference: false };

function lesson(id, date, { status = 'attended', student = 'st-1', client = 'cp-1', service = 'svc-1', instanceStatus = 'completed' } = {}) {
  return {
    id, student_id: student, client_profile_id: client, participant_status: status, charge_waived_at: null,
    lesson_instance_id: `li-${id}`, datetime_start: `${date}T08:00:00Z`, duration_minutes: 45, instance_status: instanceStatus,
    service_id: service, service_name: 'רכיבה טיפולית', instructor_name: 'יוסי מזרחי', in_period: true,
  };
}

function authorization(overrides = {}) {
  return {
    id: 'auth-1', student_id: 'st-1', service_id: 'svc-1', provider_id: 'clalit', provider_track_id: 'tr-1',
    authorization_reference: '88231', authorized_lessons: 2, valid_from: '2027-01-03', expires_at: '2027-12-31',
    status: 'active', post_coverage_policy: null, covered_customer_charge_amount: null, covered_insurer_claim_amount: null,
    post_coverage_customer_charge_amount: null, track_post_coverage_policy: 'service_default',
    hmo_provider_name: 'כללית', provider_requires_authorization_reference: false,
    ...overrides,
  };
}

function facts(overrides = {}) {
  return {
    participants: [],
    authorizations: [authorization()],
    submissions: [],
    clientPriceRows: [],
    servicePriceRows: [{ service_id: 'svc-1', effective_date: '2000-01-01', amount: 18000 }],
    trackPriceRows: [{ track_id: 'tr-1', effective_date: '2000-01-01', customer_charge_amount: 4500, insurer_claim_amount: 28000, post_coverage_customer_charge_amount: null }],
    policies: buildFinancePolicies({ asOf: '2027-01-01' }),
    clients: [{ id: 'cp-1', first_name: 'נועה', last_name: 'לוי', identity_number: '012344521' }],
    moneyEvents: [],
    ...overrides,
  };
}

function month(input, { provider = PROVIDER, payments = [], closure = null } = {}) {
  const { charges } = computeLiveCharges(input, { now: NOW });
  return buildHmoMonth({ facts: input, charges, provider, month: '2027-01', payments, closure });
}

function submission(id, participantId, overrides = {}) {
  return { id, lesson_participant_id: participantId, hmo_authorization_id: 'auth-1', submitted_at: '2027-02-02T08:00:00Z', ...overrides };
}

const REJECTED = { rejected_at: '2027-03-01T08:00:00Z', rejection_reason: 'חסר אישור', client_charge: 'copay', resolution: null };

const stages = (result) => Object.fromEntries(result.lines.map((line) => [line.lesson_participant_id, line.stage]));

test('monthRange gives the first and last day, and rejects a bad month', () => {
  assert.deepEqual(monthRange('2027-02'), { from: '2027-02-01', to: '2027-02-28' });
  assert.deepEqual(monthRange('2028-02'), { from: '2028-02-01', to: '2028-02-29' });
  assert.equal(monthRange('2027-13'), null);
  assert.equal(monthRange('27-1'), null);
});

test('stages: ready within the quota, an exception after it, unmarked apart, a no-show is not a line', () => {
  const result = month(facts({
    participants: [
      lesson('a', '2027-01-05'),
      lesson('b', '2027-01-12'),
      lesson('c', '2027-01-19'),
      lesson('d', '2027-01-26', { status: 'scheduled', instanceStatus: 'scheduled' }),
      lesson('e', '2027-01-27', { status: 'no_show' }),
    ],
    authorizations: [authorization({ authorized_lessons: 2 })],
  }));
  assert.deepEqual(stages(result), { a: 'ready', b: 'ready', c: 'exception', d: 'unmarked' });
  const quota = result.lines.find((line) => line.lesson_participant_id === 'c');
  assert.deepEqual(quota.reasons, ['quota_used']);
  const first = result.lines.find((line) => line.lesson_participant_id === 'a');
  assert.equal(first.claim_amount, 28000);
  assert.equal(first.slot, 1);
  assert.equal(first.authorization_reference, '88231');
  assert.equal(first.instructor_name, 'יוסי מזרחי');
  assert.deepEqual(result.totals, {
    ready: { count: 2, amount: 56000 },
    submitted: { count: 0, amount: 0 },
    exceptions: 1,
    unmarked: 1,
    anomalies: 0,
    rejected: { count: 0, amount: 0 },
    closed: { count: 0, amount: 0 },
  });
});

test('exception reasons: before the authorization, a missing identity number, a missing reference the fund requires', () => {
  const result = month(facts({
    participants: [lesson('early', '2027-01-02'), lesson('ok', '2027-01-05')],
    authorizations: [authorization({ authorization_reference: '' })],
    clients: [{ id: 'cp-1', first_name: 'נועה', last_name: 'לוי', identity_number: '' }],
  }), { provider: { ...PROVIDER, requires_authorization_reference: true } });
  const byId = Object.fromEntries(result.lines.map((line) => [line.lesson_participant_id, line.reasons]));
  assert.deepEqual(byId.early, ['not_yet_valid', 'missing_identity_number']);
  assert.deepEqual(byId.ok, ['missing_authorization_reference', 'missing_identity_number']);
});

test('an expired authorization is an exception; another fund\'s lessons are not this fund\'s lines', () => {
  const result = month(facts({
    participants: [lesson('late', '2027-01-20'), lesson('other', '2027-01-21', { student: 'st-2', client: 'cp-2' })],
    authorizations: [
      authorization({ expires_at: '2027-01-10' }),
      authorization({ id: 'auth-2', student_id: 'st-2', provider_id: 'meuhedet' }),
    ],
  }));
  assert.deepEqual(result.lines.map((line) => [line.lesson_participant_id, line.reasons]), [['late', ['expired']]]);
});

test('a submitted line keeps its amount; one marked absent after its submission is an anomaly', () => {
  const input = facts({
    participants: [lesson('a', '2027-01-05'), lesson('b', '2027-01-12', { status: 'no_show' })],
    submissions: [
      { id: 'sub-a', lesson_participant_id: 'a', hmo_authorization_id: 'auth-1', submitted_at: '2027-02-02T08:00:00Z' },
      { id: 'sub-b', lesson_participant_id: 'b', hmo_authorization_id: 'auth-1', submitted_at: '2027-02-02T08:00:00Z' },
    ],
  });
  const result = month(input, { payments: [{ amount: 28000 }] });
  assert.deepEqual(stages(result), { a: 'submitted', b: 'submitted' });
  const changed = result.lines.find((line) => line.lesson_participant_id === 'b');
  assert.deepEqual(changed.anomaly, { reason: 'status_changed', participant_status: 'no_show' });
  assert.equal(changed.claim_amount, 28000, 'what the fund was billed for');
  assert.equal(result.totals.anomalies, 1);
  assert.deepEqual(result.payment, {
    expected: 56000, received: 28000, gap: 28000, status: 'partly_paid', can_close_with_gap: true, closure: null,
  });
});

test('payment status: nothing submitted, not paid, paid in full', () => {
  const submitted = facts({
    participants: [lesson('a', '2027-01-05')],
    submissions: [{ id: 'sub-a', lesson_participant_id: 'a', hmo_authorization_id: 'auth-1', submitted_at: '2027-02-02T08:00:00Z' }],
  });
  assert.equal(month(facts({ participants: [lesson('a', '2027-01-05')] })).payment.status, 'nothing_submitted');
  assert.equal(month(submitted).payment.status, 'not_paid');
  assert.equal(month(submitted, { payments: [{ amount: 28000 }] }).payment.status, 'paid');
});

// ------------------------------------------------------------------ a partly paid month (owner decisions 2026-12-16)

test('a rejected line leaves the expected amount, frees its slot and charges the client the copay', () => {
  const input = facts({
    participants: [lesson('a', '2027-01-05'), lesson('b', '2027-01-12'), lesson('c', '2027-01-19')],
    authorizations: [authorization({ authorized_lessons: 2 })],
    submissions: [submission('sub-a', 'a', REJECTED), submission('sub-b', 'b')],
  });
  const { charges } = computeLiveCharges(input, { now: NOW });
  const charge = (id) => charges.find((row) => row.lesson_participant_id === id);
  assert.equal(charge('a').coverage_status, 'rejected');
  assert.equal(charge('a').amount, 4500, 'the copay by default');
  assert.equal(charge('a').hmo_slot, null, 'no slot');
  assert.equal(charge('c').coverage_status, 'covered', 'the freed slot goes to the next lesson');

  const result = month(input, { payments: [{ amount: 28000 }] });
  assert.deepEqual(stages(result), { a: 'rejected', b: 'submitted', c: 'ready' });
  const rejected = result.lines.find((line) => line.lesson_participant_id === 'a');
  assert.equal(rejected.claim_amount, 28000, 'what the fund was billed for');
  assert.equal(rejected.client_amount, 4500);
  assert.deepEqual(rejected.rejection, {
    id: 'sub-a', submitted_at: '2027-02-02T08:00:00Z', rejected_at: '2027-03-01T08:00:00Z', reason: 'חסר אישור',
    client_charge: 'copay', resolution: null, resolution_note: null, resubmit_authorization_id: 'auth-1',
  });
  assert.deepEqual(rejected.reasons, [], 'it can be submitted again: the slot of the rejection is free');
  assert.deepEqual(result.totals.rejected, { count: 1, amount: 28000 });
  assert.equal(result.payment.expected, 28000, 'only the active submission');
  assert.equal(result.payment.status, 'paid');
});

test('a rejected line charged in full costs the client the regular price', () => {
  const input = facts({
    participants: [lesson('a', '2027-01-05')],
    submissions: [submission('sub-a', 'a', { ...REJECTED, client_charge: 'full' })],
  });
  const { charges } = computeLiveCharges(input, { now: NOW });
  assert.equal(charges[0].amount, 18000);
  assert.equal(month(input).lines[0].client_amount, 18000);
});

test('a rejected line whose slot was taken by a new submission cannot be submitted again', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05'), lesson('b', '2027-01-12'), lesson('c', '2027-01-19')],
    authorizations: [authorization({ authorized_lessons: 2 })],
    submissions: [submission('sub-a', 'a', REJECTED), submission('sub-b', 'b'), submission('sub-c', 'c')],
  }));
  const rejected = result.lines.find((line) => line.lesson_participant_id === 'a');
  assert.equal(rejected.stage, 'rejected');
  assert.deepEqual(rejected.reasons, ['quota_used']);
  assert.equal(rejected.rejection.resubmit_authorization_id, null);
});

test('a quota the fund raised opens a rejected line again, on the next load', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05'), lesson('b', '2027-01-12'), lesson('c', '2027-01-19')],
    authorizations: [authorization({ authorized_lessons: 3 })],
    submissions: [submission('sub-a', 'a', REJECTED), submission('sub-b', 'b'), submission('sub-c', 'c')],
  }));
  const rejected = result.lines.find((line) => line.lesson_participant_id === 'a');
  assert.deepEqual(rejected.reasons, []);
  assert.equal(rejected.rejection.resubmit_authorization_id, 'auth-1');
});

test('a new authorization that replaced the rejected one is the one a resubmission goes against', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05')],
    authorizations: [
      authorization({ status: 'inactive', authorized_lessons: 1 }),
      authorization({ id: 'auth-2', authorization_reference: '99102', authorized_lessons: 5 }),
    ],
    submissions: [submission('sub-a', 'a', REJECTED)],
  }));
  assert.equal(result.lines[0].stage, 'rejected');
  assert.deepEqual(result.lines[0].reasons, []);
  assert.equal(result.lines[0].rejection.resubmit_authorization_id, 'auth-2');
});

test('two active authorizations on the lesson date: a conflict, nothing to submit against', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05')],
    authorizations: [authorization(), authorization({ id: 'auth-2', authorized_lessons: 5 })],
    submissions: [submission('sub-a', 'a', REJECTED)],
  }));
  assert.deepEqual(result.lines[0].reasons, ['authorization_conflict']);
  assert.equal(result.lines[0].rejection.resubmit_authorization_id, null);
});

test('a rejected line marked absent since cannot be submitted again', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05', { status: 'no_show' })],
    submissions: [submission('sub-a', 'a', REJECTED)],
  }));
  assert.equal(result.lines[0].stage, 'rejected');
  assert.deepEqual(result.lines[0].reasons, ['not_attended']);
});

test('a resubmitted line is submitted again; a closed rejection is closed', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05'), lesson('b', '2027-01-12')],
    submissions: [
      submission('sub-a1', 'a', { ...REJECTED, resolution: 'resubmitted' }),
      submission('sub-a2', 'a', { submitted_at: '2027-03-02T08:00:00Z' }),
      submission('sub-b', 'b', { ...REJECTED, resolution: 'closed', resolution_note: 'לא היה אישור' }),
    ],
  }));
  assert.deepEqual(stages(result), { a: 'submitted', b: 'closed' });
  const resubmitted = result.lines.find((line) => line.lesson_participant_id === 'a');
  assert.equal(resubmitted.submission.id, 'sub-a2');
  assert.equal(resubmitted.rejection, null);
  assert.equal(result.lines.find((line) => line.lesson_participant_id === 'b').rejection.resolution_note, 'לא היה אישור');
  assert.deepEqual(result.totals.closed, { count: 1, amount: 28000 });
  assert.deepEqual(result.totals.rejected, { count: 0, amount: 0 });
});

test('closing with a gap: not while a rejected line is open, then closed_with_gap', () => {
  const participants = [lesson('a', '2027-01-05'), lesson('b', '2027-01-12')];
  const open = month(facts({
    participants,
    submissions: [submission('sub-a', 'a'), submission('sub-b', 'b', REJECTED)],
  }), { payments: [{ amount: 20000 }] });
  assert.equal(open.payment.status, 'partly_paid');
  assert.equal(open.payment.can_close_with_gap, false, 'a rejected line is still open');

  const resolved = facts({
    participants,
    submissions: [submission('sub-a', 'a'), submission('sub-b', 'b', { ...REJECTED, resolution: 'closed' })],
  });
  const before = month(resolved, { payments: [{ amount: 20000 }] });
  assert.equal(before.payment.can_close_with_gap, true);
  assert.equal(before.payment.gap, 8000);

  const after = month(resolved, {
    payments: [{ amount: 20000 }],
    closure: { id: 'cl-1', gap_amount: 8000, reason: 'קנס', closed_at: '2027-04-01T08:00:00Z' },
  });
  assert.equal(after.payment.status, 'closed_with_gap');
  assert.equal(after.payment.can_close_with_gap, false);
  assert.deepEqual(after.payment.closure, { id: 'cl-1', gap_amount: 8000, reason: 'קנס', closed_at: '2027-04-01T08:00:00Z' });
});

test('a fully paid month cannot be closed with a gap', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05')],
    submissions: [submission('sub-a', 'a')],
  }), { payments: [{ amount: 28000 }] });
  assert.equal(result.payment.status, 'paid');
  assert.equal(result.payment.can_close_with_gap, false);
});
