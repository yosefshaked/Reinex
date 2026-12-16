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

function month(input, { provider = PROVIDER, payments = [] } = {}) {
  const { charges } = computeLiveCharges(input, { now: NOW });
  return buildHmoMonth({ facts: input, charges, provider, month: '2027-01', payments });
}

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
    ready: { count: 2, amount: 56000 }, submitted: { count: 0, amount: 0 }, exceptions: 1, unmarked: 1, anomalies: 0,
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
  assert.deepEqual(result.payment, { expected: 56000, received: 28000, gap: 28000, status: 'partly_paid' });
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
