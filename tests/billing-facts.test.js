/**
 * computeLiveCharges over facts shaped as billing_charge_facts returns them (stage 7 S5). The rows
 * outside the period only count HMO slots: they never get a charge. The database side is proven by
 * tests/integration/billing-facts.test.js.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { computeLiveCharges } from '../api/_shared/billing-facts.js';
import { buildFinancePolicies } from '../api/_shared/employee-finance.js';

const NOW = new Date('2027-06-01T12:00:00Z');

function row(id, datetimeStart, { inPeriod = true, status = 'attended', student = 'st-1', client = 'cp-1', waived = null } = {}) {
  return {
    id, student_id: student, client_profile_id: client, participant_status: status, charge_waived_at: waived,
    lesson_instance_id: `li-${id}`, datetime_start: datetimeStart, duration_minutes: 45, instance_status: 'completed',
    service_id: 'svc-1', in_period: inPeriod,
  };
}

const facts = {
  participants: [
    row('nov', '2026-11-10T08:00:00Z', { inPeriod: false }),
    row('jan', '2027-01-10T08:00:00Z'),
  ],
  authorizations: [{
    id: 'auth-1', student_id: 'st-1', service_id: 'svc-1', provider_track_id: 'tr-1', authorized_lessons: 1,
    valid_from: '2026-09-01', expires_at: '2027-08-31', status: 'active', post_coverage_policy: null,
    covered_customer_charge_amount: null, covered_insurer_claim_amount: null, post_coverage_customer_charge_amount: null,
    track_post_coverage_policy: 'service_default',
  }],
  submissions: [],
  clientPriceRows: [],
  servicePriceRows: [{ service_id: 'svc-1', effective_date: '2000-01-01', amount: 18000 }],
  trackPriceRows: [{ track_id: 'tr-1', effective_date: '2000-01-01', customer_charge_amount: 4500, insurer_claim_amount: 5000, post_coverage_customer_charge_amount: null }],
  policies: buildFinancePolicies({ asOf: '2027-06-01' }),
};

test('a row outside the period takes its slot but gets no charge; the period row follows the track policy after the quota', () => {
  const { charges, months } = computeLiveCharges(facts, { now: NOW });
  assert.deepEqual(charges.map((charge) => charge.lesson_participant_id), ['jan']);
  assert.equal(charges[0].coverage_status, 'post_coverage');
  // The authorization has no post-coverage policy of its own: the track's (service_default) applies.
  assert.equal(charges[0].price_source, 'service');
  assert.equal(charges[0].amount, 18000);
  assert.deepEqual(months.get('2027-01'), { amount: 18000, count: 1, unmarked_amount: 0 });
});

test('a line already submitted keeps its slot, and the amounts follow the track on the lesson date', () => {
  const { charges } = computeLiveCharges({
    ...facts,
    submissions: [{ lesson_participant_id: 'jan', hmo_authorization_id: 'auth-1', submitted_at: '2027-02-01T08:00:00Z' }],
  }, { now: NOW });
  assert.equal(charges[0].coverage_status, 'covered');
  assert.equal(charges[0].amount, 4500);
  assert.equal(charges[0].hmo_claim_amount, 5000);
});

test('money rows: a payment adds, a reversal cancels its row, any other row is an adjustment by direction', async () => {
  const { toMoneyEvent, computeClientWallets } = await import('../api/_shared/billing-facts.js');
  assert.deepEqual(toMoneyEvent({ id: 'p', direction: 'CREDIT', amount: 50000, source_type: 'manual_payment' }), { id: 'p', kind: 'payment', amount: 50000 });
  assert.deepEqual(toMoneyEvent({ id: 'a', direction: 'DEBIT', amount: 2000, source_type: 'manual_adjustment' }), { id: 'a', kind: 'adjustment', amount: -2000 });
  assert.deepEqual(toMoneyEvent({ id: 'o', direction: 'CREDIT', amount: 3000, source_type: 'opening_balance' }), { id: 'o', kind: 'adjustment', amount: 3000 });
  assert.deepEqual(toMoneyEvent({ id: 'r', direction: 'DEBIT', amount: 10000, source_type: 'reversal', reverses_transaction_id: 'p2' }),
    { id: 'r', kind: 'reversal', reverses_id: 'p2', amount: 10000 });

  const wallets = computeClientWallets({
    moneyEvents: [
      { id: 'p1', client_profile_id: 'cp-1', direction: 'CREDIT', amount: 50000, source_type: 'manual_payment' },
      { id: 'p2', client_profile_id: 'cp-1', direction: 'CREDIT', amount: 10000, source_type: 'manual_payment' },
      { id: 'r2', client_profile_id: 'cp-1', direction: 'DEBIT', amount: 10000, source_type: 'reversal', reverses_transaction_id: 'p2' },
      { id: 'p3', client_profile_id: 'cp-2', direction: 'CREDIT', amount: 7000, source_type: 'manual_payment' },
    ],
  }, [
    { client_profile_id: 'cp-1', counted: true, amount: 18000, unmarked: false },
    { client_profile_id: 'cp-1', counted: true, amount: 15000, unmarked: true },
    { client_profile_id: 'cp-1', counted: false, amount: 0 },
  ]);
  assert.equal(wallets.get('cp-1').balance, 50000 - 33000);
  assert.equal(wallets.get('cp-1').unmarked_amount, 15000);
  assert.equal(wallets.get('cp-2').balance, 7000);
});

test('projectParticipantCharge: the charge now and after an unsaved change, by the live engine', async () => {
  const { projectParticipantCharge } = await import('../api/_shared/billing-facts.js');

  // A waived absence is not charged, whatever the policy says about absences.
  const waived = projectParticipantCharge(facts, 'jan', {
    participantStatus: 'no_show',
    chargeWaivedAt: '2027-06-01T12:00:00Z',
  }, { now: NOW });
  assert.equal(waived.before.counted, true);
  assert.equal(waived.before.amount, 18000);
  assert.equal(waived.after.counted, false);
  assert.equal(waived.after.amount, 0);

  // Back to scheduled on a past lesson: still charged, as an unmarked lesson.
  const restored = projectParticipantCharge(facts, 'jan', { participantStatus: 'scheduled', instanceStatus: 'scheduled' }, { now: NOW });
  assert.equal(restored.after.counted, true);
  assert.equal(restored.after.unmarked, true);
  assert.equal(restored.after.amount, 18000);

  // The facts are not changed by a projection.
  assert.equal(facts.participants.find((row) => row.id === 'jan').participant_status, 'attended');

  assert.deepEqual(projectParticipantCharge(facts, 'missing', { participantStatus: 'attended' }, { now: NOW }), { before: null, after: null });
});

test('projectLessonCharges: a correction of the whole lesson, by the live engine', async () => {
  const { projectLessonCharges } = await import('../api/_shared/billing-facts.js');
  const lesson = {
    ...facts,
    authorizations: [],
    participants: [
      { ...row('a', '2027-01-10T08:00:00Z', { student: 'st-a', client: 'cp-a' }), lesson_instance_id: 'li-x' },
      { ...row('b', '2027-01-10T08:00:00Z', { status: 'no_show', student: 'st-b', client: 'cp-b', waived: '2027-01-10T09:00:00Z' }), lesson_instance_id: 'li-x' },
      row('other', '2027-01-11T08:00:00Z'),
    ],
    servicePriceRows: [
      { service_id: 'svc-1', effective_date: '2000-01-01', amount: 18000 },
      { service_id: 'svc-2', effective_date: '2000-01-01', amount: 25000 },
    ],
  };

  const projection = projectLessonCharges(lesson, 'li-x', {
    instance: { service_id: 'svc-2' },
    participants: [{ id: 'b', participant_status: 'attended' }],
  }, { now: NOW });

  assert.deepEqual([...projection.keys()], ['a', 'b'], 'only the lesson\'s participants');
  // The service changes for everyone in the lesson.
  assert.equal(projection.get('a').before.amount, 18000);
  assert.equal(projection.get('a').after.amount, 25000);
  // A waiver is only for an absence: marked attended, the participant is charged.
  assert.equal(projection.get('b').before.counted, false);
  assert.equal(projection.get('b').after.counted, true);
  assert.equal(projection.get('b').after.amount, 25000);
});

test('authorization usage: the slots the engine gives are used; scheduled lessons ahead are reserved while slots remain', async () => {
  const { summarizeAuthorizationUsage } = await import('../api/_shared/billing-facts.js');
  const scheduled = (id, start) => ({ ...row(id, start, { status: 'scheduled' }), instance_status: 'scheduled' });
  const authorization = { ...facts.authorizations[0], authorized_lessons: 4 };
  const usageFacts = {
    ...facts,
    authorizations: [authorization],
    participants: [
      row('nov', '2026-11-10T08:00:00Z', { inPeriod: false }),
      row('dec', '2026-12-10T08:00:00Z', { status: 'no_show' }),
      row('jan', '2027-01-10T08:00:00Z'),
      scheduled('jun-1', '2027-06-08T08:00:00Z'),
      scheduled('jun-2', '2027-06-15T08:00:00Z'),
      scheduled('jun-3', '2027-06-22T08:00:00Z'),
      // After the authorization's dates: never reserved.
      scheduled('sep', '2027-09-07T08:00:00Z'),
    ],
  };
  const usage = summarizeAuthorizationUsage(usageFacts, { authorizations: [authorization], now: NOW });
  // nov and jan take slots (the no-show never does); two slots remain for three lessons ahead.
  assert.deepEqual(usage.get('auth-1'), {
    total_authorized_lessons: 4, consumed_lessons: 2, reserved_lessons: 2, available_lessons_to_book: 0, remaining_lessons: 0,
  });

  // An authorization with no lesson yet shows its whole quota.
  const fresh = { ...authorization, id: 'auth-2', service_id: 'svc-2' };
  assert.equal(summarizeAuthorizationUsage(usageFacts, { authorizations: [fresh], now: NOW }).get('auth-2').available_lessons_to_book, 4);
});

test('lesson warnings: a participant whose charge is blocked is named with its student and client', async () => {
  const { lessonBillingWarnings } = await import('../api/_shared/billing-facts.js');
  const blockedFacts = {
    ...facts,
    participants: [row('nov', '2026-11-10T08:00:00Z', { inPeriod: false }), row('jan', '2027-01-10T08:00:00Z')],
    authorizations: [{ ...facts.authorizations[0], post_coverage_policy: 'manual_block' }],
  };
  assert.deepEqual(lessonBillingWarnings(blockedFacts, 'li-jan', { now: NOW }), [{
    participant_id: 'jan', student_id: 'st-1', client_profile_id: 'cp-1', billing_status: 'blocked', billing_reason: 'post_coverage_manual_block',
  }]);
  assert.deepEqual(lessonBillingWarnings(facts, 'li-jan', { now: NOW }), [], 'priced after the quota: no warning');
});
