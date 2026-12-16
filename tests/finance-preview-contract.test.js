import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildDesiredChargeDescriptors } from '../api/_shared/BillingLedgerService.js';
import { buildAttendanceTransitionAuditChanges } from '../api/_shared/attendance-audit.js';

const BASE_POLICIES = {
  billingConsumptionPolicy: {
    attended: true,
    no_show: false,
    cancelled_student: false,
    cancelled_clinic: false,
  },
};

const BILLABLE_NON_ATTENDANCE_POLICIES = {
  billingConsumptionPolicy: {
    attended: true,
    no_show: true,
    cancelled_student: true,
    cancelled_clinic: true,
  },
};

function activeLessonCharges(rows = []) {
  const reversedIds = new Set((Array.isArray(rows) ? rows : [])
    .filter((row) => row.source_type === 'reversal' && row.reverses_transaction_id)
    .map((row) => row.reverses_transaction_id));
  return (Array.isArray(rows) ? rows : []).filter((row) => (
    row.source_type === 'lesson_charge'
    && !row.reverses_transaction_id
    && !reversedIds.has(row.id)
  ));
}

function assertNoDuplicateActiveChargeSignatures(rows = []) {
  const seen = new Set();
  for (const row of activeLessonCharges(rows)) {
    const signature = [
      row.lesson_participant_id || '',
      row.ledger_account_id || '',
      row.student_id || '',
      row.client_profile_id || '',
      row.hmo_provider_id || '',
      row.hmo_authorization_id || '',
      row.direction || '',
      row.amount || 0,
      row.rate_source || '',
    ].join(':');
    assert.ok(!seen.has(signature), `duplicate active lesson charge signature: ${signature}`);
    seen.add(signature);
  }
}

function service(amount) {
  return { default_customer_charge_amount: amount };
}

function coverageDecision(overrides = {}) {
  return {
    status: 'covered',
    reason: 'authorization_applies',
    authorization_id: 'auth-1',
    authorization: {
      id: 'auth-1',
      provider_id: 'hmo-1',
      provider_track_id: 'track-1',
      provider_track: {
        id: 'track-1',
        payment_mode: 'partially_paid_by_hmo',
      },
    },
    covered_customer_charge_amount: 1000,
    covered_insurer_claim_amount: 12000,
    post_coverage_policy: 'service_default',
    post_coverage_customer_charge_amount: null,
    ...overrides,
  };
}

describe('finance preview contract - billing descriptors', () => {
  it('builds HMO split charges from assigned track amounts', () => {
    const participant = {
      participant_status: 'attended',
      client_profile_id: 'cp-1',
      student_id: 'st-1',
    };
    const result = buildDesiredChargeDescriptors({
      participant,
      service: service(18000),
      coverageDecision: coverageDecision(),
      policies: BASE_POLICIES,
    });

    assert.equal(result.status, 'debited');
    assert.equal(result.billingReason, 'covered_hmo_charge');
    assert.equal(result.entries.length, 2);

    const studentEntry = result.entries.find((entry) => entry.accountType === 'student');
    const hmoEntry = result.entries.find((entry) => entry.accountType === 'hmo_provider');

    assert.ok(studentEntry, 'expected student split entry');
    assert.ok(hmoEntry, 'expected hmo split entry');
    assert.equal(studentEntry.amount, 1000);
    assert.equal(hmoEntry.amount, 12000);
    assert.equal(studentEntry.hmoAuthorizationId, 'auth-1');
    assert.equal(hmoEntry.hmoAuthorizationId, 'auth-1');
  });

  it('supports fully paid by HMO track without charging the student balance', () => {
    const participant = {
      participant_status: 'attended',
      client_profile_id: 'cp-1',
      student_id: 'st-1',
    };
    const result = buildDesiredChargeDescriptors({
      participant,
      service: service(18000),
      coverageDecision: coverageDecision({
        authorization_id: 'auth-2',
        authorization: {
          id: 'auth-2',
          provider_id: 'hmo-2',
          provider_track_id: 'track-2',
          provider_track: { id: 'track-2', payment_mode: 'fully_paid_by_hmo' },
        },
        covered_customer_charge_amount: 0,
        covered_insurer_claim_amount: 9500,
      }),
      policies: BASE_POLICIES,
    });

    assert.equal(result.status, 'debited');
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].accountType, 'hmo_provider');
    assert.equal(result.entries[0].amount, 9500);
  });

  it('returns not chargeable for no_show when policy excludes no_show', () => {
    const participant = {
      participant_status: 'no_show',
      client_profile_id: 'cp-1',
      student_id: 'st-1',
    };

    const result = buildDesiredChargeDescriptors({
      participant,
      service: service(18000),
      coverageDecision: null,
      policies: BASE_POLICIES,
    });

    assert.equal(result.status, 'noop');
    assert.equal(result.billingStatus, 'not_chargeable');
    assert.equal(result.entries.length, 0);
  });

  it('charges cancelled_student when policy includes cancelled_student', () => {
    const participant = {
      participant_status: 'cancelled_student',
      client_profile_id: 'cp-1',
      student_id: 'st-1',
    };
    const policies = {
      billingConsumptionPolicy: {
        ...BASE_POLICIES.billingConsumptionPolicy,
        cancelled_student: true,
      },
    };

    const result = buildDesiredChargeDescriptors({
      participant,
      service: service(18000),
      coverageDecision: null,
      policies,
    });

    assert.equal(result.status, 'debited');
    assert.equal(result.billingReason, 'service_rate_charge');
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].accountType, 'student');
    assert.equal(result.entries[0].amount, 18000);
  });

  it('returns not chargeable for scheduled status (restore baseline)', () => {
    const participant = {
      participant_status: 'scheduled',
      client_profile_id: 'cp-1',
      student_id: 'st-1',
    };

    const result = buildDesiredChargeDescriptors({
      participant,
      service: service(18000),
      coverageDecision: null,
      policies: BASE_POLICIES,
    });

    assert.equal(result.status, 'noop');
    assert.equal(result.billingStatus, 'not_chargeable');
    assert.equal(result.entries.length, 0);
  });
});

describe('finance calendar ledger invariants', () => {
  it('excludes reversed lesson charges and rejects duplicate active charge signatures', () => {
    const rows = [
      {
        id: 'tx-1',
        source_type: 'lesson_charge',
        lesson_participant_id: 'part-1',
        ledger_account_id: 'acct-student',
        student_id: 'st-1',
        direction: 'DEBIT',
        amount: 18000,
        rate_source: 'service_rate',
        reverses_transaction_id: null,
      },
      {
        id: 'tx-2',
        source_type: 'reversal',
        lesson_participant_id: 'part-1',
        ledger_account_id: 'acct-student',
        student_id: 'st-1',
        direction: 'CREDIT',
        amount: 18000,
        rate_source: 'service_rate',
        reverses_transaction_id: 'tx-1',
      },
      {
        id: 'tx-3',
        source_type: 'lesson_charge',
        lesson_participant_id: 'part-1',
        ledger_account_id: 'acct-student',
        student_id: 'st-1',
        direction: 'DEBIT',
        amount: 4500,
        rate_source: 'post_coverage_policy',
        reverses_transaction_id: null,
      },
    ];

    assert.deepEqual(activeLessonCharges(rows).map((row) => row.id), ['tx-3']);
    assertNoDuplicateActiveChargeSignatures(rows);
  });

  it('fails when two active lesson charges have the same financial signature', () => {
    const duplicateRows = [
      {
        id: 'tx-1',
        source_type: 'lesson_charge',
        lesson_participant_id: 'part-1',
        ledger_account_id: 'acct-student',
        student_id: 'st-1',
        direction: 'DEBIT',
        amount: 18000,
        rate_source: 'service_rate',
        reverses_transaction_id: null,
      },
      {
        id: 'tx-2',
        source_type: 'lesson_charge',
        lesson_participant_id: 'part-1',
        ledger_account_id: 'acct-student',
        student_id: 'st-1',
        direction: 'DEBIT',
        amount: 18000,
        rate_source: 'service_rate',
        reverses_transaction_id: null,
      },
    ];

    assert.throws(() => assertNoDuplicateActiveChargeSignatures(duplicateRows), /duplicate active lesson charge signature/);
  });
});

describe('finance preview contract - attendance transition audit changes', () => {
  it('includes hmo_task_resolved when restore preview has hmo task to resolve', async () => {
    const preview = {
      participant_status_before: 'attended',
      participant_status_after: 'scheduled',
      lesson_status_before: 'completed',
      lesson_status_after: 'scheduled',
      impacts: [{ type: 'hmo_task_resolve', task_id: 'task-1', message: 'resolve task' }],
      projected: {
        billing_amount_reversed: 18000,
        billing_amount_added: 0,
        instructor_earning_removed: 0,
        instructor_earning_added: 0,
        instructor_earning_before: 0,
        instructor_earning_after: 0,
        instructor_attendance_worked_minutes_before: 45,
        instructor_attendance_worked_minutes: null,
        hmo_task_id_to_resolve: 'task-1',
      },
    };

    const changes = await buildAttendanceTransitionAuditChanges(preview);
    assert.ok(changes.some((change) => change.field === 'hmo_task_resolved' && change.after === true));
  });

  it('does not include hmo_task_resolved when restore preview has no hmo task', async () => {
    const preview = {
      participant_status_before: 'attended',
      participant_status_after: 'scheduled',
      lesson_status_before: 'completed',
      lesson_status_after: 'scheduled',
      impacts: [],
      projected: {
        billing_amount_reversed: 18000,
        billing_amount_added: 0,
        instructor_earning_removed: 0,
        instructor_earning_added: 0,
        instructor_earning_before: 0,
        instructor_earning_after: 0,
        instructor_attendance_worked_minutes_before: 45,
        instructor_attendance_worked_minutes: null,
        hmo_task_id_to_resolve: null,
      },
    };

    const changes = await buildAttendanceTransitionAuditChanges(preview);
    assert.ok(!changes.some((change) => change.field === 'hmo_task_resolved'));
  });
});
