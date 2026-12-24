// Student billing computed live from the facts (api/_shared/billing-calculation.js), stage 7 of
// docs/plans/finance/student-billing-live.md. Written first (S0): each test states a rule of the
// plan and fails on today's code, where the module does not exist yet. S5 and S6 make them pass.
// Amounts are agorot.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  assignHmoCoverage,
  computeWallet,
  resolveParticipantCharge,
  summarizeChargesByMonth,
} from '../api/_shared/billing-calculation.js';
import { buildFinancePolicies } from '../api/_shared/employee-finance.js';

const NOW = new Date('2026-12-08T12:00:00Z');
const SERVICE = 'svc-riding';
const CLIENT = 'client-1';
const STUDENT = 'student-1';

const ATTENDED_ONLY = {
  billing_consumption_policy: { attended: true, no_show: false, cancelled_student: false, cancelled_clinic: false },
  hmo_non_attendance_billing_policy: 'student_private_rate',
};

/**
 * A policies object as loadFinancePolicies returns it (`onDate(dateKey)` gives the policy in force),
 * built from dated setting versions as they are stored in "SettingsHistory".
 */
function datedPolicies(versions) {
  const datedRows = versions.flatMap(({ from, policy }) => Object.entries(policy).map(([key, value]) => ({
    key, employee_id: null, effective_date: from, settings_value: value,
  })));
  return buildFinancePolicies({ datedRows, asOf: '2026-12-08' });
}

/** A personal price version as stored: client_settings_history, key 'price' (per client, not per service). */
function personalPrice(effectiveDate, amount) {
  return { client_profile_id: CLIENT, setting_key: 'price', effective_date: effectiveDate, settings_value: { amount } };
}

const POLICIES = datedPolicies([{ from: '2000-01-01', policy: ATTENDED_ONLY }]);
const SERVICE_PRICES = [{ service_id: SERVICE, effective_date: '2000-01-01', amount: 18000 }];

function lesson(id, datetimeStart, { status = 'scheduled', durationMinutes = 45 } = {}) {
  return { id, datetime_start: datetimeStart, duration_minutes: durationMinutes, status, service_id: SERVICE };
}

function participant(id, status, { instanceId = `lesson-${id}` } = {}) {
  return { id, lesson_instance_id: instanceId, participant_status: status, student_id: STUDENT, client_profile_id: CLIENT };
}

function charge(overrides = {}) {
  return resolveParticipantCharge({
    instance: lesson('lesson-1', '2026-11-10T08:00:00Z'),
    participant: participant('p-1', 'attended'),
    policies: POLICIES,
    servicePriceRows: SERVICE_PRICES,
    clientPriceRows: [],
    coverage: null,
    waivedParticipantIds: new Set(),
    now: NOW,
    ...overrides,
  });
}

describe('resolveParticipantCharge: what a lesson charges', () => {
  it('charges an attended lesson the service price on its date', () => {
    const result = charge();
    assert.equal(result.counted, true);
    assert.equal(result.amount, 18000);
    assert.equal(result.price_source, 'service');
  });

  it('charges the service price in force on the lesson date, not today', () => {
    const prices = [
      { service_id: SERVICE, effective_date: '2000-01-01', amount: 15000 },
      { service_id: SERVICE, effective_date: '2026-12-01', amount: 18000 },
    ];
    assert.equal(charge({ servicePriceRows: prices }).amount, 15000);
  });

  it('charges a policy change only from its effective date: an earlier no-show stays free', () => {
    const policies = datedPolicies([
      { from: '2000-01-01', policy: ATTENDED_ONLY },
      {
        from: '2026-11-01',
        policy: { ...ATTENDED_ONLY, billing_consumption_policy: { ...ATTENDED_ONLY.billing_consumption_policy, no_show: true } },
      },
    ]);
    const october = charge({
      policies,
      instance: lesson('lesson-oct', '2026-10-20T08:00:00Z'),
      participant: participant('p-oct', 'no_show'),
    });
    const november = charge({
      policies,
      instance: lesson('lesson-nov', '2026-11-10T08:00:00Z'),
      participant: participant('p-nov', 'no_show'),
    });
    assert.equal(october.counted, false);
    assert.equal(october.amount, 0);
    assert.equal(november.counted, true);
    assert.equal(november.amount, 18000);
  });

  it('does not charge a waived participant (#57)', () => {
    const result = charge({ waivedParticipantIds: new Set(['p-1']) });
    assert.equal(result.counted, false);
    assert.equal(result.amount, 0);
    assert.equal(result.waived, true);
  });

  it('counts a past unmarked lesson as attended, inside the balance, and flags it', () => {
    const result = charge({ participant: participant('p-1', 'scheduled') });
    assert.equal(result.counted, true);
    assert.equal(result.amount, 18000);
    assert.equal(result.unmarked, true);
  });

  it('does not charge a lesson that has not ended yet', () => {
    const result = charge({
      instance: lesson('lesson-future', '2026-12-20T08:00:00Z'),
      participant: participant('p-future', 'scheduled'),
    });
    assert.equal(result.counted, false);
  });

  it('does not count an unmarked participant of a cancelled lesson', () => {
    const result = charge({
      instance: lesson('lesson-cancelled', '2026-11-10T08:00:00Z', { status: 'cancelled' }),
      participant: participant('p-1', 'scheduled'),
    });
    assert.equal(result.counted, false);
  });

  it('charges the personal price on the lesson date over the service price', () => {
    const result = charge({
      clientPriceRows: [personalPrice('2026-01-01', 15000)],
    });
    assert.equal(result.amount, 15000);
    assert.equal(result.price_source, 'personal');
  });

  it('ignores a personal price that starts after the lesson', () => {
    const result = charge({
      clientPriceRows: [personalPrice('2026-12-01', 15000)],
    });
    assert.equal(result.amount, 18000);
  });
});

const AUTHORIZATION = {
  id: 'auth-1',
  student_id: STUDENT,
  service_id: SERVICE,
  status: 'active',
  valid_from: '2026-10-01',
  expires_at: '2027-03-31',
  authorized_lessons: 2,
  covered_customer_charge_amount: 3000,
  covered_insurer_claim_amount: 12000,
  post_coverage_policy: 'service_default',
};

describe('resolveParticipantCharge: a lesson an HMO authorization covers', () => {
  const covered = { status: 'covered', authorization: AUTHORIZATION };

  it('charges the copay, even when the student has a personal price', () => {
    const result = charge({
      coverage: covered,
      clientPriceRows: [personalPrice('2026-01-01', 10000)],
    });
    assert.equal(result.amount, 3000);
    assert.equal(result.price_source, 'hmo_copay');
  });

  it('charges the personal price after the quota is used up', () => {
    const result = charge({
      coverage: { status: 'post_coverage', authorization: AUTHORIZATION },
      clientPriceRows: [personalPrice('2026-01-01', 10000)],
    });
    assert.equal(result.amount, 10000);
    assert.equal(result.price_source, 'personal');
  });

  const chargedNoShow = (hmoPolicy) => datedPolicies([{
    from: '2000-01-01',
    policy: {
      billing_consumption_policy: { ...ATTENDED_ONLY.billing_consumption_policy, no_show: true },
      hmo_non_attendance_billing_policy: hmoPolicy,
    },
  }]);

  it('charges a no-show of a covered student the private price by default', () => {
    const result = charge({
      policies: chargedNoShow('student_private_rate'),
      participant: participant('p-1', 'no_show'),
      coverage: covered,
    });
    assert.equal(result.amount, 18000);
    assert.equal(result.price_source, 'service');
  });

  it('charges a no-show only the copay under copay_only', () => {
    const result = charge({
      policies: chargedNoShow('copay_only'),
      participant: participant('p-1', 'no_show'),
      coverage: covered,
    });
    assert.equal(result.amount, 3000);
    assert.equal(result.price_source, 'hmo_copay');
    assert.equal(result.hmo_claimable, false);
  });

  it('marks only an attended, covered lesson as claimable from the fund', () => {
    assert.equal(charge({ coverage: covered }).hmo_claimable, true);
    assert.equal(charge({ coverage: covered, participant: participant('p-1', 'scheduled') }).hmo_claimable, false);
  });
});

describe('assignHmoCoverage: which lessons take the authorization slots', () => {
  const row = (id, start, status) => ({ instance: lesson(`lesson-${id}`, start), participant: participant(id, status) });

  function assign(rows, { submissions = [], policies = POLICIES } = {}) {
    return assignHmoCoverage({ rows, authorizations: [AUTHORIZATION], submissions, policies, now: NOW });
  }

  it('lets a past unmarked lesson take a slot, so later lessons are not covered beyond the quota', () => {
    const coverage = assign([
      row('p-1', '2026-11-02T08:00:00Z', 'scheduled'),
      row('p-2', '2026-11-09T08:00:00Z', 'attended'),
      row('p-3', '2026-11-16T08:00:00Z', 'attended'),
    ]);
    const statuses = ['p-1', 'p-2', 'p-3'].map((id) => coverage.get(id)?.status);
    assert.equal(statuses.filter((status) => status === 'covered').length, 2);
    assert.equal(statuses.filter((status) => status === 'post_coverage').length, 1);
  });

  it('gives the slots to marked lessons before unmarked ones', () => {
    const coverage = assign([
      row('p-1', '2026-11-02T08:00:00Z', 'scheduled'),
      row('p-2', '2026-11-09T08:00:00Z', 'attended'),
      row('p-3', '2026-11-16T08:00:00Z', 'attended'),
    ]);
    assert.equal(coverage.get('p-2').status, 'covered');
    assert.equal(coverage.get('p-3').status, 'covered');
    assert.equal(coverage.get('p-1').status, 'post_coverage');
  });

  it('never gives a slot to a no-show or a cancellation', () => {
    const coverage = assign([
      row('p-1', '2026-11-02T08:00:00Z', 'no_show'),
      row('p-2', '2026-11-09T08:00:00Z', 'cancelled_student'),
      row('p-3', '2026-11-16T08:00:00Z', 'attended'),
      row('p-4', '2026-11-23T08:00:00Z', 'attended'),
    ]);
    assert.equal(coverage.get('p-3').status, 'covered');
    assert.equal(coverage.get('p-4').status, 'covered');
    assert.notEqual(coverage.get('p-1')?.status, 'covered');
    assert.notEqual(coverage.get('p-2')?.status, 'covered');
  });

  it('keeps the slot of a submitted line when an earlier lesson is marked later', () => {
    const coverage = assign([
      row('p-1', '2026-11-02T08:00:00Z', 'attended'),
      row('p-2', '2026-11-09T08:00:00Z', 'attended'),
      row('p-3', '2026-11-16T08:00:00Z', 'attended'),
    ], {
      submissions: [
        { lesson_participant_id: 'p-2', hmo_authorization_id: 'auth-1', submitted_on: '2026-11-30' },
        { lesson_participant_id: 'p-3', hmo_authorization_id: 'auth-1', submitted_on: '2026-11-30' },
      ],
    });
    assert.equal(coverage.get('p-2').status, 'covered');
    assert.equal(coverage.get('p-3').status, 'covered');
    assert.equal(coverage.get('p-1').status, 'post_coverage');
  });

  it('does not cover a lesson outside the authorization dates', () => {
    const coverage = assign([row('p-1', '2026-09-20T08:00:00Z', 'attended')]);
    assert.notEqual(coverage.get('p-1')?.status, 'covered');
  });
});

describe('summarizeChargesByMonth: the month of a lesson is its local date', () => {
  it('puts a lesson at 00:30 Israel time on 1.12 in December, not in November', () => {
    // 00:30 on 1.12 in Israel is 22:30Z on 30.11.
    const result = charge({ instance: lesson('lesson-midnight', '2026-11-30T22:30:00Z') });
    const months = summarizeChargesByMonth([result]);
    assert.equal(months.get('2026-12')?.amount, 18000);
    assert.equal(months.has('2026-11'), false);
  });
});

describe('computeWallet: one shekel balance per client profile', () => {
  const lessonCharge = (id, amount, { unmarked = false } = {}) => ({
    lesson_participant_id: id, client_profile_id: CLIENT, counted: true, amount, unmarked,
  });

  it('is payments minus refunds plus adjustments minus live charges', () => {
    const wallet = computeWallet({
      moneyEvents: [
        { id: 'pay-1', kind: 'payment', amount: 50000 },
        { id: 'ref-1', kind: 'refund', amount: 5000 },
        { id: 'adj-1', kind: 'adjustment', amount: -2000 },
      ],
      charges: [lessonCharge('p-1', 18000), lessonCharge('p-2', 18000, { unmarked: true })],
    });
    assert.equal(wallet.balance, 50000 - 5000 - 2000 - 36000);
    assert.equal(wallet.unmarked_amount, 18000);
  });

  it('leaves the balance as before a payment that was cancelled, and a second cancellation does nothing', () => {
    const before = computeWallet({ moneyEvents: [], charges: [lessonCharge('p-1', 18000)] });
    const cancelled = computeWallet({
      moneyEvents: [
        { id: 'pay-1', kind: 'payment', amount: 10000 },
        { id: 'rev-1', kind: 'reversal', amount: 10000, reverses_id: 'pay-1' },
      ],
      charges: [lessonCharge('p-1', 18000)],
    });
    const cancelledTwice = computeWallet({
      moneyEvents: [
        { id: 'pay-1', kind: 'payment', amount: 10000 },
        { id: 'rev-1', kind: 'reversal', amount: 10000, reverses_id: 'pay-1' },
        { id: 'rev-2', kind: 'reversal', amount: 10000, reverses_id: 'pay-1' },
      ],
      charges: [lessonCharge('p-1', 18000)],
    });
    assert.equal(cancelled.balance, before.balance);
    assert.equal(cancelledTwice.balance, before.balance);
  });

  it('does not count an uncounted charge', () => {
    const wallet = computeWallet({
      moneyEvents: [],
      charges: [{ lesson_participant_id: 'p-1', client_profile_id: CLIENT, counted: false, amount: 0 }],
    });
    assert.equal(wallet.balance, 0);
  });
});

describe('the edges of a charge', () => {
  const covered = { status: 'covered', authorization: AUTHORIZATION };

  it('a waiver frees the student but keeps the fund side: the lesson stays claimable', () => {
    const result = charge({ coverage: covered, waivedParticipantIds: new Set(['p-1']) });
    assert.equal(result.counted, false);
    assert.equal(result.amount, 0);
    assert.equal(result.hmo_claimable, true);
    assert.equal(result.hmo_claim_amount, 12000);
  });

  it('a lesson with no price on its date is charged but flagged, not silently free', () => {
    const result = charge({ servicePriceRows: [] });
    assert.equal(result.counted, true);
    assert.equal(result.amount, 0);
    assert.equal(result.missing_price, true);
  });

  it('after the quota: an explicit amount, a block, or a block when the explicit amount is missing', () => {
    const after = (authorization) => charge({ coverage: { status: 'post_coverage', authorization } });
    const explicit = after({ ...AUTHORIZATION, post_coverage_policy: 'explicit_customer_charge', post_coverage_customer_charge_amount: 7000 });
    assert.equal(explicit.amount, 7000);
    assert.equal(explicit.price_source, 'hmo_post_coverage');
    assert.equal(after({ ...AUTHORIZATION, post_coverage_policy: 'manual_block' }).blocked, 'post_coverage_manual_block');
    assert.equal(after({ ...AUTHORIZATION, post_coverage_policy: 'explicit_customer_charge', post_coverage_customer_charge_amount: null }).blocked, 'missing_post_coverage_amount');
  });

  it('two active authorizations on the same date block the lesson instead of guessing', () => {
    const coverage = assignHmoCoverage({
      rows: [{ instance: lesson('lesson-1', '2026-11-10T08:00:00Z'), participant: participant('p-1', 'attended') }],
      authorizations: [AUTHORIZATION, { ...AUTHORIZATION, id: 'auth-2' }],
      now: NOW,
    });
    assert.equal(coverage.get('p-1').status, 'blocked');
    assert.equal(charge({ coverage: coverage.get('p-1') }).blocked, 'authorization_conflict');
  });

  it('a lesson that has not ended takes no slot yet', () => {
    const coverage = assignHmoCoverage({
      rows: [{ instance: lesson('lesson-f', '2026-12-20T08:00:00Z'), participant: participant('p-f', 'scheduled') }],
      authorizations: [AUTHORIZATION],
      now: NOW,
    });
    assert.equal(coverage.has('p-f'), false);
  });

  it('from slots to charges: a no-show under copay_only pays the copay and leaves both slots to the lessons', () => {
    const policies = datedPolicies([{
      from: '2000-01-01',
      policy: {
        billing_consumption_policy: { ...ATTENDED_ONLY.billing_consumption_policy, no_show: true },
        hmo_non_attendance_billing_policy: 'copay_only',
      },
    }]);
    const rows = [
      { instance: lesson('l-1', '2026-11-02T08:00:00Z'), participant: participant('p-1', 'no_show') },
      { instance: lesson('l-2', '2026-11-09T08:00:00Z'), participant: participant('p-2', 'attended') },
      { instance: lesson('l-3', '2026-11-16T08:00:00Z'), participant: participant('p-3', 'attended') },
    ];
    const coverage = assignHmoCoverage({ rows, authorizations: [AUTHORIZATION], now: NOW });
    const charges = rows.map((row) => charge({ ...row, policies, coverage: coverage.get(row.participant.id) || null }));
    assert.deepEqual(charges.map((item) => [item.amount, item.price_source, item.hmo_claimable]), [
      [3000, 'hmo_copay', false],
      [3000, 'hmo_copay', true],
      [3000, 'hmo_copay', true],
    ]);
  });

  it('a no-show of a covered student under student_private_rate pays the personal price when there is one', () => {
    const policies = datedPolicies([{
      from: '2000-01-01',
      policy: {
        billing_consumption_policy: { ...ATTENDED_ONLY.billing_consumption_policy, no_show: true },
        hmo_non_attendance_billing_policy: 'student_private_rate',
      },
    }]);
    const result = charge({
      policies,
      participant: participant('p-1', 'no_show'),
      coverage: { status: 'non_attendance', authorization: AUTHORIZATION },
      clientPriceRows: [personalPrice('2026-01-01', 10000)],
    });
    assert.equal(result.amount, 10000);
    assert.equal(result.price_source, 'personal');
    assert.equal(result.hmo_claimable, false);
  });
});
