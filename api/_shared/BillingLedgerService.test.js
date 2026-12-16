// @ts-check
/* eslint-env node */
import assert from 'node:assert/strict';
import { describe, it, beforeEach } from 'node:test';

import BillingLedgerService, {
  buildDesiredChargeDescriptors,
  extractActiveLedgerAmounts,
} from './BillingLedgerService.js';
import {
  buildLessonCountBuckets,
  buildLiveCommitmentLessonCounts,
  resolveEntitlementUsageDelta,
} from './commitment-behavior.js';

// ---------------------------------------------------------------------------
// In-memory Supabase client mock
// ---------------------------------------------------------------------------

class MockTable {
  constructor(store, tableName) {
    this._store = store;
    this._table = tableName;
    this._filters = [];
    this._selectedColumns = null;
    this._insertPayload = null;
    this._upsertPayload = null;
    this._upsertOptions = null;
    this._updatePayload = null;
    this._deleteMode = false;
    this._singleMode = false;
    this._maybeSingleMode = false;
    this._orderBy = [];
    this._limitN = null;
    this._inFilters = [];
    this._isFilters = [];
    this._gteFilters = [];
    this._lteFilters = [];
    this._notFilters = [];
  }

  select(cols) { this._selectedColumns = cols; return this; }
  insert(payload) { this._insertPayload = payload; return this; }
  upsert(payload, opts) { this._upsertPayload = payload; this._upsertOptions = opts || {}; return this; }
  update(payload) { this._updatePayload = payload; return this; }
  delete() { this._deleteMode = true; return this; }
  single() { this._singleMode = true; return this._execute(); }
  maybeSingle() { this._maybeSingleMode = true; return this._execute(); }
  eq(col, val) { this._filters.push({ col, val }); return this; }
  in(col, vals) { this._inFilters.push({ col, vals }); return this; }
  is(col, val) { this._isFilters.push({ col, val }); return this; }
  gte(col, val) { this._gteFilters.push({ col, val }); return this; }
  lte(col, val) { this._lteFilters.push({ col, val }); return this; }
  not(col, op, val) { this._notFilters.push({ col, op, val }); return this; }
  order() { return this; }
  limit(n) { this._limitN = n; return this; }
  range(from, to) { this._rangeBounds = [from, to]; return this; }
  filter(col, op, val) { this._filters.push({ col, val, op }); return this; }

  then(resolve) { return Promise.resolve(this._execute()).then(resolve); }

  _execute() {
    const rows = this._store[this._table] || [];

    if (this._insertPayload !== null) {
      const items = Array.isArray(this._insertPayload) ? this._insertPayload : [this._insertPayload];
      const inserted = items.map((item) => ({ id: `uuid-${Math.random().toString(36).slice(2)}`, ...item }));
      this._store[this._table] = [...rows, ...inserted];
      if (this._singleMode) {
        return { data: inserted[0], error: null };
      }
      // batch insert returns array
      return { data: inserted, error: null };
    }

    if (this._upsertPayload !== null) {
      const items = Array.isArray(this._upsertPayload) ? this._upsertPayload : [this._upsertPayload];
      const results = [];
      for (const item of items) {
        const conflictCol = this._upsertOptions?.onConflict;
        const existingIdx = conflictCol
          ? rows.findIndex((r) => r[conflictCol] === item[conflictCol])
          : -1;
        if (existingIdx >= 0) {
          results.push(rows[existingIdx]);
        } else {
          const newRow = { id: `uuid-${Math.random().toString(36).slice(2)}`, ...item };
          this._store[this._table] = [...this._store[this._table], newRow];
          results.push(newRow);
        }
      }
      this._store[this._table] = this._store[this._table] || rows;
      if (this._singleMode) {
        return { data: results[0] || null, error: null };
      }
      return { data: results, error: null };
    }

    if (this._updatePayload !== null) {
      const updated = this._applyFilters(this._store[this._table] || []);
      this._store[this._table] = (this._store[this._table] || []).map((r) => {
        if (updated.includes(r)) {
          return { ...r, ...this._updatePayload };
        }
        return r;
      });
      return { data: null, error: null };
    }

    if (this._deleteMode) {
      const toDelete = this._applyFilters(this._store[this._table] || []);
      this._store[this._table] = (this._store[this._table] || []).filter((r) => !toDelete.includes(r));
      return { data: null, error: null };
    }

    let result = this._applyFilters(rows);
    if (this._rangeBounds) {
      result = result.slice(this._rangeBounds[0], this._rangeBounds[1] + 1);
    }
    if (this._limitN !== null) {
      result = result.slice(0, this._limitN);
    }

    if (this._maybeSingleMode) {
      return { data: result[0] || null, error: null };
    }
    if (this._singleMode) {
      return { data: result[0] || null, error: null };
    }
    return { data: result, error: null };
  }

  _applyFilters(rows) {
    let result = rows;
    for (const { col, val } of this._filters) {
      // `metadata->>key` reads a JSON field, as PostgREST does.
      const [column, jsonKey] = String(col).split('->>');
      result = result.filter((r) => (jsonKey ? r[column]?.[jsonKey] : r[col]) === val);
    }
    for (const { col, vals } of this._inFilters) {
      result = result.filter((r) => vals.includes(r[col]));
    }
    for (const { col, val } of this._isFilters) {
      if (val === null) {
        result = result.filter((r) => r[col] == null);
      } else {
        result = result.filter((r) => r[col] === val);
      }
    }
    for (const { col, val } of this._gteFilters) {
      result = result.filter((r) => String(r[col] ?? '') >= String(val));
    }
    for (const { col, val } of this._lteFilters) {
      result = result.filter((r) => String(r[col] ?? '') <= String(val));
    }
    for (const { col, op, val } of this._notFilters) {
      if (op === 'is' && val === null) {
        result = result.filter((r) => r[col] != null);
      }
    }
    return result;
  }
}

function createMockClient(initialStore = {}) {
  const store = {
    ledger_accounts: [],
    ledger_transactions: [],
    hmo_invoice_batches: [],
    hmo_invoice_batch_items: [],
    students: [makeStudent()],
    lesson_participants: [],
    lesson_instances: [],
    Services: [],
    service_price_history: [],
    hmo_authorizations: [],
    hmo_providers: [],
    client_profiles: [{ id: 'client-1', first_name: 'Avi', middle_name: null, last_name: 'Cohen' }],
    finance_policies: [],
    participant_locks: [],
    dashboard_tasks: [],
    ...initialStore,
  };

  for (const [tableName, rows] of Object.entries(store)) {
    if (!Array.isArray(rows)) continue;
    store[tableName] = rows.map((row) => {
      if (row && typeof row === 'object' && !Object.prototype.hasOwnProperty.call(row, 'org_id')) {
        return { org_id: 'org-1', ...row };
      }
      return row;
    });
  }

  return {
    _store: store,
    from(tableName) {
      return new MockTable(store, tableName);
    },
    rpc() {
      return Promise.resolve({ data: null, error: null });
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers to seed test data
// ---------------------------------------------------------------------------

const FIXED_CLOCK = () => '2025-06-01T10:00:00.000Z';
const FIXED_DATE = '2025-06-01T09:00:00.000Z';

/** The service's price version since the beginning (service_price_history). */
function makeServicePrice(overrides = {}) {
  return { id: 'price-1', org_id: 'org-1', service_id: 'svc-1', effective_date: '2000-01-01', amount: 5000, ...overrides };
}

function makeService(overrides = {}) {
  return {
    id: 'svc-1',
    org_id: 'org-1',
    name: 'Physio',
    color: '#fff',
    default_customer_charge_amount: 5000,
    is_active: true,
    ...overrides,
  };
}

function makeStudent(overrides = {}) {
  return {
    id: 'student-1',
    org_id: 'org-1',
    client_profile_id: 'client-1',
    client_profile: { id: 'client-1', first_name: 'Avi', middle_name: null, last_name: 'Cohen' },
    ...overrides,
  };
}

function makeInstance(overrides = {}) {
  return {
    id: 'instance-1',
    org_id: 'org-1',
    service_id: 'svc-1',
    datetime_start: FIXED_DATE,
    status: 'completed',
    is_closed: false,
    metadata: {},
    ...overrides,
  };
}

function makeParticipant(overrides = {}) {
  return {
    id: 'part-1',
    org_id: 'org-1',
    lesson_instance_id: 'instance-1',
    client_profile_id: 'client-1',
    student_id: 'student-1',
    participant_status: 'attended',
    metadata: {},
    client_profile: { id: 'client-1', first_name: 'Avi', middle_name: null, last_name: 'Cohen' },
    lesson_instance: makeInstance(),
    ...overrides,
  };
}

function makeAuthorization(overrides = {}) {
  return {
    id: 'auth-1',
    org_id: 'org-1',
    student_id: 'student-1',
    service_id: 'svc-1',
    provider_id: 'hmo-1',
    provider_track_id: 'track-1',
    authorization_reference: 'AUTH-001',
    authorized_lessons: 10,
    valid_from: '2025-01-01',
    expires_at: '2025-12-31',
    covered_customer_charge_amount: 3000,
    covered_insurer_claim_amount: 2000,
    post_coverage_policy: 'service_default',
    post_coverage_customer_charge_amount: null,
    status: 'active',
    notes: null,
    metadata: {},
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2025-01-01T00:00:00Z',
    reminder_date: null,
    student: { client_profile_id: 'client-1' },
    ...overrides,
  };
}

function makeFinancePolicies() {
  return [{
    id: 'pol-1',
    billing_consumption_policy: {
      attended: true,
      no_show: true,
      cancelled_student: false,
      cancelled_clinic: false,
    },
  }];
}

// ---------------------------------------------------------------------------
// buildDesiredChargeDescriptors — pure unit tests
// ---------------------------------------------------------------------------

describe('buildDesiredChargeDescriptors', () => {
  const basePolicies = {
    billingConsumptionPolicy: {
      attended: true,
      no_show: true,
      cancelled_student: false,
      cancelled_clinic: false,
    },
  };

  it('returns noop for unresolved participant status', () => {
    const result = buildDesiredChargeDescriptors({
      participant: makeParticipant({ participant_status: 'scheduled' }),
      service: makeService(),
      coverageDecision: null,
      policies: basePolicies,
    });
    assert.equal(result.status, 'noop');
    assert.equal(result.billingReason, 'participant_not_resolved');
    assert.deepEqual(result.entries, []);
  });

  it('returns noop when policy excludes the status', () => {
    const result = buildDesiredChargeDescriptors({
      participant: makeParticipant({ participant_status: 'cancelled_student' }),
      service: makeService(),
      coverageDecision: null,
      policies: basePolicies,
    });
    assert.equal(result.status, 'noop');
    assert.equal(result.billingReason, 'policy_excluded_status');
  });

  it('returns blocked when service has no default_customer_charge_amount', () => {
    const result = buildDesiredChargeDescriptors({
      participant: makeParticipant(),
      service: makeService({ default_customer_charge_amount: null }),
      coverageDecision: null,
      policies: basePolicies,
    });
    assert.equal(result.status, 'blocked');
    assert.equal(result.billingReason, 'missing_service_default_customer_charge_amount');
  });

  it('returns blocked when participant has no client_profile_id', () => {
    const result = buildDesiredChargeDescriptors({
      participant: makeParticipant({ client_profile_id: null }),
      service: makeService(),
      coverageDecision: null,
      policies: basePolicies,
    });
    assert.equal(result.status, 'blocked');
    assert.equal(result.billingReason, 'missing_client_profile_id');
  });

  it('direct-client charge — no student_id → single client_profile debit', () => {
    const result = buildDesiredChargeDescriptors({
      participant: makeParticipant({ student_id: null }),
      service: makeService(),
      coverageDecision: null,
      policies: basePolicies,
    });
    assert.equal(result.status, 'debited');
    assert.equal(result.billingReason, 'direct_client_charge');
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].accountType, 'client_profile');
    assert.equal(result.entries[0].amount, 5000);
    assert.equal(result.entries[0].rateSource, 'service_rate');
  });

  it('student service-rate charge — no authorization → single student debit at full rate', () => {
    const result = buildDesiredChargeDescriptors({
      participant: makeParticipant(),
      service: makeService(),
      coverageDecision: null,
      policies: basePolicies,
    });
    assert.equal(result.status, 'debited');
    assert.equal(result.billingReason, 'service_rate_charge');
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].accountType, 'student');
    assert.equal(result.entries[0].amount, 5000);
  });

  it('HMO split — student copay + HMO debit', () => {
    const result = buildDesiredChargeDescriptors({
      participant: makeParticipant(),
      service: makeService({ default_customer_charge_amount: 5000 }),
      coverageDecision: {
        status: 'covered',
        reason: 'authorization_applies',
        authorization_id: 'auth-1',
        authorization: makeAuthorization(),
        covered_customer_charge_amount: 3000,
        covered_insurer_claim_amount: 2000,
      },
      policies: basePolicies,
    });
    assert.equal(result.status, 'debited');
    assert.equal(result.billingReason, 'covered_hmo_charge');
    assert.equal(result.entries.length, 2);
    const studentEntry = result.entries.find((e) => e.accountType === 'student');
    const hmoEntry = result.entries.find((e) => e.accountType === 'hmo_provider');
    assert.ok(studentEntry, 'student entry missing');
    assert.ok(hmoEntry, 'hmo entry missing');
    assert.equal(studentEntry.amount, 3000); // 5000 - 2000
    assert.equal(hmoEntry.amount, 2000);
    assert.equal(studentEntry.rateSource, 'hmo_authorization');
    assert.equal(hmoEntry.rateSource, 'hmo_authorization');
  });

  it('HMO non-attendance default — charges student privately without HMO debit', () => {
    const result = buildDesiredChargeDescriptors({
      participant: makeParticipant({ participant_status: 'no_show' }),
      service: makeService({ default_customer_charge_amount: 5000 }),
      coverageDecision: {
        status: 'covered',
        reason: 'authorization_applies',
        authorization_id: 'auth-1',
        authorization: makeAuthorization(),
        covered_customer_charge_amount: 3000,
        covered_insurer_claim_amount: 2000,
      },
      policies: basePolicies,
    });
    assert.equal(result.status, 'debited');
    assert.equal(result.billingReason, 'hmo_non_attendance_service_rate_charge');
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].accountType, 'student');
    assert.equal(result.entries[0].amount, 5000);
    assert.equal(result.entries[0].rateSource, 'service_rate');
    assert.equal(result.entries[0].hmoAuthorizationId, null);
  });

  it('HMO non-attendance policy can keep HMO split logic', () => {
    const result = buildDesiredChargeDescriptors({
      participant: makeParticipant({ participant_status: 'no_show' }),
      service: makeService({ default_customer_charge_amount: 5000 }),
      coverageDecision: {
        status: 'covered',
        reason: 'authorization_applies',
        authorization_id: 'auth-1',
        authorization: makeAuthorization(),
        covered_customer_charge_amount: 3000,
        covered_insurer_claim_amount: 2000,
      },
      policies: {
        ...basePolicies,
        hmoNonAttendanceBillingPolicy: 'copay_only',
      },
    });
    // copay_only: the student pays the copay; nothing is claimed and no slot is used.
    assert.equal(result.billingReason, 'hmo_non_attendance_copay_only');
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].amount, 3000);
    assert.equal(result.entries[0].accountType, 'student');
    assert.equal(result.entries[0].hmoAuthorizationId, null);
  });

  it('a waiver frees the student and keeps the fund entry (#57)', () => {
    const coverageDecision = {
      status: 'covered',
      reason: 'authorization_applies',
      authorization_id: 'auth-1',
      authorization: makeAuthorization(),
      covered_customer_charge_amount: 3000,
      covered_insurer_claim_amount: 2000,
    };
    const waived = buildDesiredChargeDescriptors({
      participant: makeParticipant({ charge_waived_at: '2026-04-01T10:00:00Z' }),
      service: makeService({ default_customer_charge_amount: 5000 }),
      coverageDecision,
      policies: basePolicies,
    });
    assert.equal(waived.billingReason, 'charge_waived');
    assert.deepEqual(waived.entries.map((entry) => entry.accountType), ['hmo_provider']);

    const privateWaived = buildDesiredChargeDescriptors({
      participant: makeParticipant({ charge_waived_at: '2026-04-01T10:00:00Z' }),
      service: makeService({ default_customer_charge_amount: 5000 }),
      policies: basePolicies,
    });
    assert.equal(privateWaived.entries.length, 0);
    assert.equal(privateWaived.billingStatus, 'not_applicable');

    // Removing the waiver brings the charge back.
    const restored = buildDesiredChargeDescriptors({
      participant: makeParticipant({ charge_waived_at: null }),
      service: makeService({ default_customer_charge_amount: 5000 }),
      policies: basePolicies,
    });
    assert.equal(restored.entries.length, 1);
    assert.equal(restored.entries[0].amount, 5000);
  });

  it('HMO split — copay floored at zero when contracted_rate >= service_rate', () => {
    const result = buildDesiredChargeDescriptors({
      participant: makeParticipant(),
      service: makeService({ default_customer_charge_amount: 2000 }),
      coverageDecision: {
        status: 'covered',
        reason: 'authorization_applies',
        authorization_id: 'auth-1',
        authorization: makeAuthorization(),
        covered_customer_charge_amount: 0,
        covered_insurer_claim_amount: 3000,
      },
      policies: basePolicies,
    });
    assert.equal(result.entries.length, 1);
    const hmoEntry = result.entries[0];
    assert.equal(hmoEntry.accountType, 'hmo_provider');
    assert.equal(hmoEntry.amount, 3000);
  });

  it('post coverage explicit amount charges the student only', () => {
    const result = buildDesiredChargeDescriptors({
      participant: makeParticipant(),
      service: makeService(),
      coverageDecision: {
        status: 'post_coverage',
        reason: 'authorization_exhausted',
        authorization_id: 'auth-1',
        authorization: makeAuthorization(),
        post_coverage_policy: 'explicit_customer_charge',
        post_coverage_customer_charge_amount: 13000,
      },
      policies: basePolicies,
    });
    assert.equal(result.status, 'debited');
    assert.equal(result.billingReason, 'post_coverage_explicit_customer_charge');
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].amount, 13000);
  });
});

// ---------------------------------------------------------------------------
// extractActiveLedgerAmounts — pure unit tests
// ---------------------------------------------------------------------------

describe('extractActiveLedgerAmounts', () => {
  it('sums debits and credits correctly', () => {
    const rows = [
      { direction: 'DEBIT', amount: 5000 },
      { direction: 'CREDIT', amount: 3000 },
    ];
    const result = extractActiveLedgerAmounts(rows);
    assert.equal(result.debit, 5000);
    assert.equal(result.credit, 3000);
    assert.equal(result.net, -2000);
  });

  it('returns zeros for empty input', () => {
    const result = extractActiveLedgerAmounts([]);
    assert.equal(result.net, 0);
  });

  it('handles non-array gracefully', () => {
    const result = extractActiveLedgerAmounts(null);
    assert.equal(result.net, 0);
  });
});

describe('lesson count helpers', () => {
  it('builds consumed / reserved / available buckets safely', () => {
    const result = buildLessonCountBuckets({
      totalAuthorizedLessons: 10,
      consumedLessons: 3,
      reservedLessons: 2,
    });
    assert.deepEqual(result, {
      total_authorized_lessons: 10,
      consumed_lessons: 3,
      reserved_lessons: 2,
      available_lessons_to_book: 5,
      remaining_lessons: 5,
    });
  });

  it('treats HMO no-show as non-consuming even if billable', () => {
    const result = resolveEntitlementUsageDelta({
      entitlementType: 'hmo',
      participantStatus: 'no_show',
      isFutureLesson: false,
      isBillable: true,
      coverageStatus: 'covered',
    });
    assert.deepEqual(result, { consumed_lessons: 0, reserved_lessons: 0 });
  });

  it('treats HMO cancelled_student as non-consuming and non-reserving', () => {
    const result = resolveEntitlementUsageDelta({
      entitlementType: 'hmo',
      participantStatus: 'cancelled_student',
      isFutureLesson: false,
      isBillable: true,
      coverageStatus: 'covered',
    });
    assert.deepEqual(result, { consumed_lessons: 0, reserved_lessons: 0 });
  });

  it('treats HMO cancelled_clinic as non-consuming and non-reserving', () => {
    const result = resolveEntitlementUsageDelta({
      entitlementType: 'hmo',
      participantStatus: 'cancelled_clinic',
      isFutureLesson: false,
      isBillable: false,
      coverageStatus: 'covered',
    });
    assert.deepEqual(result, { consumed_lessons: 0, reserved_lessons: 0 });
  });

  it('treats billable package no-show as consumed', () => {
    const result = resolveEntitlementUsageDelta({
      entitlementType: 'package',
      participantStatus: 'no_show',
      isFutureLesson: false,
      isBillable: true,
      coverageStatus: '',
    });
    assert.deepEqual(result, { consumed_lessons: 1, reserved_lessons: 0 });
  });

  it('treats non-billable package cancelled_student as non-consuming', () => {
    const result = resolveEntitlementUsageDelta({
      entitlementType: 'package',
      participantStatus: 'cancelled_student',
      isFutureLesson: false,
      isBillable: false,
      coverageStatus: '',
    });
    assert.deepEqual(result, { consumed_lessons: 0, reserved_lessons: 0 });
  });

  it('builds live package counts per service line', () => {
    const result = buildLiveCommitmentLessonCounts({
      commitment: {
        commitment_type: 'package',
        metadata: {
          package_items: [
            { service_id: 'svc-1', lessons_count: 5, charge_amount: 5000 },
            { service_id: 'svc-2', lessons_count: 3, charge_amount: 4000 },
          ],
        },
      },
      billingConsumptionPolicy: {
        attended: true,
        no_show: true,
        cancelled_student: false,
        cancelled_clinic: false,
      },
      lessons: [
        { service_id: 'svc-1', participant_status: 'attended', is_future_lesson: false },
        { service_id: 'svc-1', participant_status: 'scheduled', is_future_lesson: true },
        { service_id: 'svc-2', participant_status: 'no_show', is_future_lesson: false },
      ],
    });

    assert.deepEqual(result.package_items_by_service['svc-1'], {
      service_id: 'svc-1',
      total_authorized_lessons: 5,
      consumed_lessons: 1,
      reserved_lessons: 1,
      available_lessons_to_book: 3,
      remaining_lessons: 3,
    });
    assert.deepEqual(result.package_items_by_service['svc-2'], {
      service_id: 'svc-2',
      total_authorized_lessons: 3,
      consumed_lessons: 1,
      reserved_lessons: 0,
      available_lessons_to_book: 2,
      remaining_lessons: 2,
    });
    assert.deepEqual(result.totals, {
      total_authorized_lessons: 8,
      consumed_lessons: 2,
      reserved_lessons: 1,
      available_lessons_to_book: 5,
      remaining_lessons: 5,
    });
  });

  it('builds live subscription counts from real lesson statuses', () => {
    const result = buildLiveCommitmentLessonCounts({
      commitment: {
        commitment_type: 'subscription',
        service_id: 'svc-1',
        metadata: {
          subscription: { lessons_count: 6, charge_amount: 5000 },
        },
      },
      billingConsumptionPolicy: {
        attended: true,
        no_show: false,
        cancelled_student: true,
        cancelled_clinic: false,
      },
      lessons: [
        { service_id: 'svc-1', participant_status: 'attended', is_future_lesson: false },
        { service_id: 'svc-1', participant_status: 'scheduled', is_future_lesson: true },
        { service_id: 'svc-1', participant_status: 'cancelled_student', is_future_lesson: false },
      ],
    });

    assert.deepEqual(result, {
      total_authorized_lessons: 6,
      consumed_lessons: 2,
      reserved_lessons: 1,
      available_lessons_to_book: 3,
      remaining_lessons: 3,
    });
  });
});

// ---------------------------------------------------------------------------
// BillingLedgerService.getAccountBalance
// ---------------------------------------------------------------------------

describe('BillingLedgerService.getAccountBalance', () => {
  it('throws on invalid asOf', async () => {
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    await assert.rejects(
      () => service.getAccountBalance({ accountType: 'student', accountRefId: 'student-1', asOf: 'not-a-date' }),
      /invalid_asOf_date/,
    );
  });

  it('computes correct balance from DEBIT/CREDIT mix', async () => {
    const client = createMockClient({
      ledger_accounts: [{ id: 'acct-1', account_type: 'student', student_id: 'student-1', client_profile_id: null, hmo_provider_id: null, is_active: true, metadata: {} }],
      ledger_transactions: [
        { id: 't1', ledger_account_id: 'acct-1', student_id: 'student-1', direction: 'CREDIT', amount: 10000, effective_at: '2025-01-01T00:00:00Z' },
        { id: 't2', ledger_account_id: 'acct-1', student_id: 'student-1', direction: 'DEBIT', amount: 3000, effective_at: '2025-02-01T00:00:00Z' },
      ],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    const { balance } = await service.getAccountBalance({ accountType: 'student', accountRefId: 'student-1' });
    assert.equal(balance, 7000); // 10000 - 3000
  });
});

describe('BillingLedgerService.getStudentAuthorizationLessonCounts', () => {
  it('returns consumed, reserved and available buckets for HMO authorization flow', async () => {
    const client = createMockClient({
      hmo_authorizations: [makeAuthorization({ authorized_lessons: 10 })],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: () => '2025-04-10T08:00:00.000Z' });

    const attendedParticipant = makeParticipant({
      id: 'part-attended',
      participant_status: 'attended',
      lesson_instance: makeInstance({ id: 'instance-attended', datetime_start: '2025-04-01T10:00:00.000Z' }),
    });
    const scheduledParticipant = makeParticipant({
      id: 'part-scheduled',
      participant_status: 'scheduled',
      lesson_instance: makeInstance({ id: 'instance-scheduled', datetime_start: '2025-04-20T10:00:00.000Z' }),
    });
    const noShowParticipant = makeParticipant({
      id: 'part-no-show',
      participant_status: 'no_show',
      lesson_instance: makeInstance({ id: 'instance-no-show', datetime_start: '2025-04-05T10:00:00.000Z' }),
    });

    const counts = await service.getStudentAuthorizationLessonCounts({
      studentId: 'student-1',
      authorizations: [makeAuthorization({ authorized_lessons: 10 })],
      participants: [attendedParticipant, scheduledParticipant, noShowParticipant],
      lessonLedgerRows: [
        {
          id: 'tx-attended-hmo',
          org_id: 'org-1',
          lesson_participant_id: 'part-attended',
          hmo_provider_id: 'hmo-1',
          hmo_authorization_id: 'auth-1',
          source_type: 'lesson_charge',
          direction: 'DEBIT',
          amount: 2000,
          reverses_transaction_id: null,
        },
        {
          id: 'tx-no-show-student',
          org_id: 'org-1',
          lesson_participant_id: 'part-no-show',
          hmo_provider_id: null,
          hmo_authorization_id: 'auth-1',
          source_type: 'lesson_charge',
          direction: 'DEBIT',
          amount: 5000,
          reverses_transaction_id: null,
          student_id: 'student-1',
        },
      ],
    });

    assert.deepEqual(counts.get('auth-1'), {
      total_authorized_lessons: 10,
      consumed_lessons: 1,
      reserved_lessons: 1,
      available_lessons_to_book: 8,
      remaining_lessons: 8,
    });
  });

  it('does not keep cancelled or no-show HMO participants planned after charge sync', async () => {
    const authorization = makeAuthorization({ authorized_lessons: 10 });
    const service = new BillingLedgerService({
      tenantClient: createMockClient({ hmo_authorizations: [authorization] }),
      orgId: 'org-1',
      clock: () => '2025-04-10T08:00:00.000Z',
    });

    const attendedParticipant = makeParticipant({
      id: 'part-attended',
      participant_status: 'attended',
      lesson_instance: makeInstance({ id: 'instance-attended', datetime_start: '2025-04-01T10:00:00.000Z' }),
    });
    const futureScheduledParticipant = makeParticipant({
      id: 'part-future-scheduled',
      participant_status: 'scheduled',
      lesson_instance: makeInstance({ id: 'instance-future-scheduled', datetime_start: '2025-04-20T10:00:00.000Z' }),
    });
    const noShowParticipant = makeParticipant({
      id: 'part-no-show',
      participant_status: 'no_show',
      lesson_instance: makeInstance({ id: 'instance-no-show', datetime_start: '2025-04-05T10:00:00.000Z' }),
    });
    const cancelledParticipant = makeParticipant({
      id: 'part-cancelled',
      participant_status: 'cancelled_student',
      lesson_instance: makeInstance({ id: 'instance-cancelled', datetime_start: '2025-04-22T10:00:00.000Z' }),
    });

    const counts = await service.getStudentAuthorizationLessonCounts({
      studentId: 'student-1',
      authorizations: [authorization],
      participants: [attendedParticipant, futureScheduledParticipant, noShowParticipant, cancelledParticipant],
      lessonLedgerRows: [
        {
          id: 'tx-attended-hmo',
          org_id: 'org-1',
          lesson_participant_id: 'part-attended',
          hmo_provider_id: 'hmo-1',
          hmo_authorization_id: 'auth-1',
          source_type: 'lesson_charge',
          direction: 'DEBIT',
          amount: 2000,
          reverses_transaction_id: null,
        },
        {
          id: 'tx-no-show-hmo-covered-before-policy-flip',
          org_id: 'org-1',
          lesson_participant_id: 'part-no-show',
          hmo_provider_id: 'hmo-1',
          hmo_authorization_id: 'auth-1',
          source_type: 'lesson_charge',
          direction: 'DEBIT',
          amount: 2000,
          reverses_transaction_id: null,
        },
        {
          id: 'tx-cancelled-private-charge',
          org_id: 'org-1',
          lesson_participant_id: 'part-cancelled',
          hmo_provider_id: null,
          hmo_authorization_id: null,
          source_type: 'lesson_charge',
          direction: 'DEBIT',
          amount: 5000,
          reverses_transaction_id: null,
          student_id: 'student-1',
        },
      ],
    });

    assert.deepEqual(counts.get('auth-1'), {
      total_authorized_lessons: 10,
      consumed_lessons: 1,
      reserved_lessons: 1,
      available_lessons_to_book: 8,
      remaining_lessons: 8,
    });
  });
});

// ---------------------------------------------------------------------------
// BillingLedgerService.appendManualCredit / appendManualDebit
// ---------------------------------------------------------------------------

describe('BillingLedgerService.appendManualCredit', () => {
  it('throws on invalid source type', async () => {
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    await assert.rejects(
      () => service.appendManualCredit({ accountType: 'student', accountRefId: 's1', amount: 1000, effectiveAt: FIXED_DATE, actorUserId: 'u1', sourceType: 'manual_adjustment' }),
      /invalid_manual_credit_source_type/,
    );
  });

  it('throws on zero amount', async () => {
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    await assert.rejects(
      () => service.appendManualCredit({ accountType: 'student', accountRefId: 's1', amount: 0, effectiveAt: FIXED_DATE, actorUserId: 'u1', sourceType: 'manual_payment' }),
      /amount_must_be_positive_integer/,
    );
  });

  it('throws on negative amount', async () => {
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    await assert.rejects(
      () => service.appendManualCredit({ accountType: 'student', accountRefId: 's1', amount: -100, effectiveAt: FIXED_DATE, actorUserId: 'u1', sourceType: 'manual_payment' }),
      /amount_must_be_positive_integer/,
    );
  });

  it('student prepaid: credit → debit → balance decreases correctly', async () => {
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    // Manual payment credit of 10,000
    await service.appendManualCredit({
      accountType: 'student',
      accountRefId: 'student-1',
      amount: 10000,
      effectiveAt: FIXED_DATE,
      actorUserId: 'user-1',
      sourceType: 'manual_payment',
    });

    let { balance } = await service.getAccountBalance({ accountType: 'student', accountRefId: 'student-1' });
    assert.equal(balance, 10000, 'balance after credit');

    // Manual debit of 3,000
    await service.appendManualDebit({
      accountType: 'student',
      accountRefId: 'student-1',
      amount: 3000,
      effectiveAt: FIXED_DATE,
      actorUserId: 'user-1',
      sourceType: 'manual_adjustment',
    });

    ({ balance } = await service.getAccountBalance({ accountType: 'student', accountRefId: 'student-1' }));
    assert.equal(balance, 7000, 'balance after debit');
  });

  const payment = (idempotencyKey) => ({
    accountType: 'client_profile',
    accountRefId: 'client-1',
    amount: 15000,
    effectiveAt: FIXED_DATE,
    actorUserId: 'u1',
    sourceType: 'manual_payment',
    idempotencyKey,
  });
  const payments = (client) => (client._store.ledger_transactions || []).filter((row) => row.source_type === 'manual_payment');

  it('the same idempotency key saves one payment: a second submit returns the saved row', async () => {
    const client = createMockClient({ client_profiles: [{ id: 'client-1', org_id: 'org-1' }] });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    const first = await service.appendManualCredit(payment('key-1'));
    const second = await service.appendManualCredit(payment('key-1'));

    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(second.transactionId, first.transactionId);
    assert.equal(payments(client).length, 1);
    assert.equal(payments(client)[0].metadata.idempotency_key, 'key-1');
  });

  it('two requests that race: the unique index refuses the second, which returns the saved row', async () => {
    const client = createMockClient({ client_profiles: [{ id: 'client-1', org_id: 'org-1' }] });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    await service.appendManualCredit(payment('key-race'));
    const saved = payments(client)[0];
    // The other request checked before this row existed, so its insert reaches the database.
    const realFrom = client.from.bind(client);
    let lookups = 0;
    client.from = (table) => {
      const query = realFrom(table);
      if (table !== 'ledger_transactions') return query;
      const realFilter = query.filter.bind(query);
      query.filter = (...args) => {
        lookups += 1;
        return lookups === 1 ? realFilter('metadata->>idempotency_key', 'eq', 'not-yet-visible') : realFilter(...args);
      };
      query.insert = () => ({ select: () => ({ single: async () => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "ledger_transactions_idempotency_uidx"' } }) }) });
      return query;
    };

    const result = await service.appendManualCredit(payment('key-race'));
    assert.equal(result.duplicate, true);
    assert.equal(result.transactionId, saved.id);
    assert.equal(payments(client).length, 1);
  });

  it('entries without a key are each saved (other writers, such as a correction)', async () => {
    const client = createMockClient({ client_profiles: [{ id: 'client-1', org_id: 'org-1' }] });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    await service.appendManualCredit(payment(null));
    await service.appendManualCredit(payment(null));
    assert.equal(payments(client).length, 2);
    assert.equal(payments(client)[0].metadata?.idempotency_key, undefined);
  });
});

describe('BillingLedgerService.appendManualDebit', () => {
  it('throws on invalid source type', async () => {
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    await assert.rejects(
      () => service.appendManualDebit({ accountType: 'student', accountRefId: 's1', amount: 1000, effectiveAt: FIXED_DATE, actorUserId: 'u1', sourceType: 'manual_payment' }),
      /invalid_manual_debit_source_type/,
    );
  });

  it('student postpaid: debit first → balance goes negative → credit restores it', async () => {
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    await service.appendManualDebit({
      accountType: 'student',
      accountRefId: 'student-1',
      amount: 5000,
      effectiveAt: FIXED_DATE,
      actorUserId: 'user-1',
      sourceType: 'manual_adjustment',
    });

    let { balance } = await service.getAccountBalance({ accountType: 'student', accountRefId: 'student-1' });
    assert.equal(balance, -5000, 'balance is negative after debit');

    await service.appendManualCredit({
      accountType: 'student',
      accountRefId: 'student-1',
      amount: 5000,
      effectiveAt: FIXED_DATE,
      actorUserId: 'user-1',
      sourceType: 'manual_payment',
    });

    ({ balance } = await service.getAccountBalance({ accountType: 'student', accountRefId: 'student-1' }));
    assert.equal(balance, 0, 'balance restored after credit');
  });
});

// ---------------------------------------------------------------------------
// BillingLedgerService.reverseTransaction
// ---------------------------------------------------------------------------

describe('BillingLedgerService.reverseTransaction', () => {
  it('throws when transaction does not exist', async () => {
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    await assert.rejects(
      () => service.reverseTransaction({ transactionId: 'nonexistent', actorUserId: 'u1', reasonCode: 'test' }),
      /transaction_not_reversible/,
    );
  });

  it('is idempotent — returns existing reversal if one already exists', async () => {
    const client = createMockClient({
      ledger_accounts: [{ id: 'acct-1', account_type: 'student', student_id: 's1', client_profile_id: null, hmo_provider_id: null, is_active: true, metadata: {} }],
      ledger_transactions: [
        { id: 'orig-1', ledger_account_id: 'acct-1', direction: 'DEBIT', amount: 5000, source_type: 'manual_payment', effective_at: FIXED_DATE, student_id: 's1', client_profile_id: null, hmo_provider_id: null, hmo_authorization_id: null, service_id: null, rate_source: 'manual', reverses_transaction_id: null },
        { id: 'rev-1', ledger_account_id: 'acct-1', direction: 'CREDIT', amount: 5000, source_type: 'reversal', effective_at: FIXED_DATE, student_id: 's1', client_profile_id: null, hmo_provider_id: null, hmo_authorization_id: null, service_id: null, rate_source: 'manual', reverses_transaction_id: 'orig-1' },
      ],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    const result = await service.reverseTransaction({ transactionId: 'orig-1', actorUserId: 'u1', reasonCode: 'test' });
    assert.equal(result.originalTransactionId, 'orig-1');
    assert.equal(result.reversalTransactionId, 'rev-1');
    // No new transaction was created
    assert.equal(client._store.ledger_transactions.length, 2);
  });

  it('creates a reversal entry with opposite direction', async () => {
    const client = createMockClient({
      ledger_accounts: [{ id: 'acct-1', account_type: 'student', student_id: 's1', client_profile_id: null, hmo_provider_id: null, is_active: true, metadata: {} }],
      ledger_transactions: [
        { id: 'orig-1', ledger_account_id: 'acct-1', direction: 'DEBIT', amount: 5000, source_type: 'manual_payment', effective_at: FIXED_DATE, student_id: 's1', client_profile_id: null, hmo_provider_id: null, hmo_authorization_id: null, service_id: null, rate_source: 'manual', reverses_transaction_id: null },
      ],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    const result = await service.reverseTransaction({ transactionId: 'orig-1', actorUserId: 'u1', reasonCode: 'attendance_changed' });
    assert.ok(result.reversalTransactionId);
    const reversal = client._store.ledger_transactions.find((r) => r.id === result.reversalTransactionId);
    assert.equal(reversal.direction, 'CREDIT');
    assert.equal(reversal.amount, 5000);
    assert.equal(reversal.reverses_transaction_id, 'orig-1');
  });

  it('rejects direct lesson-charge reversal because calendar sync owns those charges', async () => {
    const client = createMockClient({
      ledger_accounts: [{ id: 'acct-1', account_type: 'student', student_id: 's1', client_profile_id: null, hmo_provider_id: null, is_active: true, metadata: {} }],
      ledger_transactions: [
        {
          id: 'lesson-tx-1',
          ledger_account_id: 'acct-1',
          direction: 'DEBIT',
          amount: 5000,
          source_type: 'lesson_charge',
          effective_at: FIXED_DATE,
          student_id: 's1',
          client_profile_id: null,
          hmo_provider_id: null,
          hmo_authorization_id: null,
          service_id: 'service-1',
          rate_source: 'service_default',
          lesson_instance_id: 'instance-1',
          lesson_participant_id: 'part-1',
          reverses_transaction_id: null,
        },
      ],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    await assert.rejects(
      () => service.reverseTransaction({ transactionId: 'lesson-tx-1', actorUserId: 'u1', reasonCode: 'manual_reversal' }),
      /lesson_charge_reversal_must_use_calendar/,
    );
    assert.equal(client._store.ledger_transactions.length, 1);
  });
});

// ---------------------------------------------------------------------------
// BillingLedgerService.syncLessonParticipantCharge
// ---------------------------------------------------------------------------

describe('BillingLedgerService.syncLessonParticipantCharge', () => {
  let client;
  let service;

  beforeEach(() => {
    client = createMockClient({
      students: [makeStudent(), makeStudent({ id: 'student-2', client_profile_id: 'client-2', client_profile: { id: 'client-2', first_name: 'Dana', middle_name: null, last_name: 'Levi' } })],
      client_profiles: [
        { id: 'client-1', first_name: 'Avi', middle_name: null, last_name: 'Cohen' },
        { id: 'client-2', first_name: 'Dana', middle_name: null, last_name: 'Levi' },
      ],
      Services: [makeService()],
      service_price_history: [makeServicePrice()],
      lesson_instances: [makeInstance()],
      lesson_participants: [makeParticipant()],
      finance_policies: makeFinancePolicies(),
      hmo_authorizations: [],
      hmo_providers: [{ id: 'hmo-1', org_id: 'org-1', name: 'Provider', is_active: true }],
    });
    service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
  });

  it('returns blocked when participant not found', async () => {
    const result = await service.syncLessonParticipantCharge({
      lessonParticipantId: 'nonexistent',
      actorUserId: 'u1',
      reasonCode: 'attendance_changed',
    });
    assert.equal(result.status, 'blocked');
    assert.ok(result.warnings.includes('lesson_participant_not_found'));
  });

  // Stage 7 S6: the client's side of a lesson is computed live and never written; only the fund's
  // claim rows are kept in step, until the S7 pipeline replaces them.
  const sync = (reasonCode = 'attendance_changed') => service.syncLessonParticipantCharge({
    lessonParticipantId: 'part-1',
    actorUserId: 'u1',
    reasonCode,
  });
  const hmoRow = (overrides = {}) => ({
    id: 'hmo-charge-1',
    org_id: 'org-1',
    ledger_account_id: 'acct-hmo',
    direction: 'DEBIT',
    transaction_type: 'DEBIT',
    amount: 2000,
    source_type: 'lesson_charge',
    lesson_participant_id: 'part-1',
    student_id: null,
    client_profile_id: 'client-1',
    hmo_provider_id: 'hmo-1',
    hmo_authorization_id: 'auth-1',
    service_id: 'svc-1',
    rate_source: 'hmo_split',
    reverses_transaction_id: null,
    posted_at: '2025-01-01T00:00:00Z',
    metadata: {},
    ...overrides,
  });

  it('a private lesson writes nothing: the client side is computed live', async () => {
    const result = await sync();
    assert.equal(result.status, 'noop');
    assert.equal((client._store.ledger_transactions || []).length, 0);
  });

  it('a direct client (no student) writes nothing either', async () => {
    client._store.lesson_participants = [makeParticipant({ student_id: null })];
    const result = await sync();
    assert.equal(result.status, 'noop');
    assert.equal((client._store.ledger_transactions || []).length, 0);
  });

  it('HMO split — only the fund claim row is written', async () => {
    client._store.hmo_authorizations = [makeAuthorization()];
    const result = await sync();
    assert.equal(result.status, 'debited');
    assert.equal(result.createdTransactionIds.length, 1);
    const [hmoTx] = client._store.ledger_transactions;
    assert.equal(hmoTx.hmo_provider_id, 'hmo-1');
    assert.equal(hmoTx.amount, 2000);
    assert.equal(hmoTx.hmo_authorization_id, 'auth-1');
    const hmoAccount = client._store.ledger_accounts.find((account) => account.id === hmoTx.ledger_account_id);
    assert.equal(hmoAccount?.account_type, 'hmo_provider');
    assert.equal(hmoAccount?.hmo_provider_id, 'hmo-1');
  });

  it('is idempotent — the same fund row synced twice is a noop the second time', async () => {
    client._store.hmo_authorizations = [makeAuthorization()];
    await sync();
    const second = await sync();
    assert.equal(second.status, 'noop');
    assert.equal(client._store.ledger_transactions.length, 1);
  });

  it('HMO no-show by default creates no fund receivable and no client row', async () => {
    client._store.SettingsHistory = [{
      org_id: 'org-1',
      employee_id: null,
      effective_date: '2000-01-01',
      key: 'billing_consumption_policy',
      settings_value: { attended: true, no_show: true, cancelled_student: false, cancelled_clinic: false },
    }];
    client._store.hmo_authorizations = [makeAuthorization()];
    client._store.lesson_participants = [makeParticipant({ participant_status: 'no_show' })];
    const result = await sync();
    assert.equal(result.status, 'noop');
    assert.equal((client._store.ledger_transactions || []).length, 0);
  });

  it('a fund row is reversed, never deleted, when the lesson stops being claimable', async () => {
    client._store.hmo_authorizations = [makeAuthorization()];
    await sync();
    const originalTxId = client._store.ledger_transactions[0].id;
    client._store.lesson_participants = [makeParticipant({ participant_status: 'cancelled_clinic' })];

    const result = await sync();
    assert.equal(result.status, 'reversed_only');
    assert.ok(client._store.ledger_transactions.find((t) => t.id === originalTxId), 'the original row stays');
    const reversal = client._store.ledger_transactions.find((t) => t.source_type === 'reversal');
    assert.equal(reversal.direction, 'CREDIT');
    assert.equal(reversal.reverses_transaction_id, originalTxId);
  });

  it('revert to scheduled reverses the fund row and adds no second DEBIT', async () => {
    client._store.hmo_authorizations = [makeAuthorization()];
    await sync();
    client._store.lesson_participants = [makeParticipant({ participant_status: 'scheduled' })];
    const result = await sync();
    assert.equal(result.status, 'reversed_only');
    assert.equal(client._store.ledger_transactions.length, 2, 'the original and its reversal');
  });

  it('a client-side row written before S6 is left as it is', async () => {
    client._store.ledger_transactions = [hmoRow({
      id: 'old-student-charge', ledger_account_id: 'acct-1', amount: 5000, student_id: 'student-1',
      hmo_provider_id: null, hmo_authorization_id: null, rate_source: 'service_rate',
    })];
    client._store.lesson_participants = [makeParticipant({ participant_status: 'scheduled' })];
    const result = await sync();
    assert.equal(result.status, 'noop');
    assert.equal(client._store.ledger_transactions.length, 1, 'no reversal of the old client row');
  });

  it('a legacy fund row with a null direction is still reversed by a CREDIT', async () => {
    client._store.ledger_transactions = [hmoRow({ id: 'legacy-hmo', direction: null, transaction_type: 'DEBIT' })];
    client._store.lesson_participants = [makeParticipant({ participant_status: 'scheduled' })];
    const result = await sync();
    assert.equal(result.status, 'reversed_only');
    const reversal = client._store.ledger_transactions.find((t) => t.source_type === 'reversal');
    assert.equal(reversal.direction, 'CREDIT');
    assert.equal(reversal.reverses_transaction_id, 'legacy-hmo');
  });

  it('a malformed fund row with no direction and no transaction type throws', async () => {
    client._store.ledger_transactions = [hmoRow({ id: 'malformed-hmo', direction: null, transaction_type: null })];
    client._store.lesson_participants = [makeParticipant({ participant_status: 'scheduled' })];
    await assert.rejects(() => sync(), /invalid_reversal_target_missing_transaction_type/);
  });

  it('a changed fund amount reverses the old row and writes the new one', async () => {
    client._store.hmo_authorizations = [makeAuthorization()];
    await sync('lesson_updated');
    client._store.hmo_authorizations = [makeAuthorization({ covered_insurer_claim_amount: 2500 })];
    const result = await sync('lesson_updated');
    assert.equal(result.status, 'reversed_and_debited');
    const txs = client._store.ledger_transactions;
    assert.ok(txs.find((t) => t.source_type === 'reversal'));
    assert.ok(txs.find((t) => t.source_type === 'lesson_charge' && t.amount === 2500));
    assert.equal(txs.length, 3);
  });
});

// ---------------------------------------------------------------------------
// BillingLedgerService.syncLessonInstanceCharges
// ---------------------------------------------------------------------------

describe('BillingLedgerService.syncLessonInstanceCharges', () => {
  it('processes all participants in an instance and writes no client rows', async () => {
    const client = createMockClient({
      students: [
        makeStudent(),
        makeStudent({ id: 'student-2', client_profile_id: 'client-2', client_profile: { id: 'client-2', first_name: 'Dana', middle_name: null, last_name: 'Levi' } }),
      ],
      client_profiles: [
        { id: 'client-1', org_id: 'org-1', first_name: 'Avi', middle_name: null, last_name: 'Cohen' },
        { id: 'client-2', org_id: 'org-1', first_name: 'Dana', middle_name: null, last_name: 'Levi' },
      ],
      Services: [makeService()],
      service_price_history: [makeServicePrice()],
      lesson_instances: [makeInstance()],
      lesson_participants: [
        makeParticipant({ id: 'part-1' }),
        makeParticipant({ id: 'part-2', student_id: 'student-2', client_profile_id: 'client-2' }),
      ],
      finance_policies: makeFinancePolicies(),
      hmo_authorizations: [],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    const result = await service.syncLessonInstanceCharges({
      lessonInstanceId: 'instance-1',
      actorUserId: 'u1',
      reasonCode: 'attendance_changed',
    });

    assert.equal(result.participantResults.length, 2);
    assert.equal(result.createdTransactionCount, 0);
  });
});

// ---------------------------------------------------------------------------
// BillingLedgerService.createHmoInvoiceBatch
// ---------------------------------------------------------------------------

describe('BillingLedgerService.createHmoInvoiceBatch', () => {
  it('throws when hmoProviderId is missing', async () => {
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    await assert.rejects(
      () => service.createHmoInvoiceBatch({ hmoProviderId: '', actorUserId: 'u1' }),
      /missing_hmo_provider_id/,
    );
  });

  it('creates batch with only eligible (unbatched) debit transactions', async () => {
    const client = createMockClient({
      hmo_providers: [{ id: 'hmo-1', org_id: 'org-1', name: 'Provider', is_active: true }],
      ledger_accounts: [{ id: 'acct-hmo', org_id: 'org-1', account_type: 'hmo_provider', student_id: null, client_profile_id: null, hmo_provider_id: 'hmo-1', is_active: true, metadata: {} }],
      ledger_transactions: [
        { id: 'tx-1', org_id: 'org-1', hmo_provider_id: 'hmo-1', source_type: 'lesson_charge', direction: 'DEBIT', amount: 2000, effective_at: '2025-03-01T00:00:00Z', reverses_transaction_id: null },
        { id: 'tx-2', org_id: 'org-1', hmo_provider_id: 'hmo-1', source_type: 'lesson_charge', direction: 'DEBIT', amount: 2000, effective_at: '2025-04-01T00:00:00Z', reverses_transaction_id: null },
      ],
      hmo_invoice_batches: [
        { id: 'old-batch', org_id: 'org-1', hmo_provider_id: 'hmo-1', status: 'submitted', total_amount: 2000, paid_amount: 0 },
      ],
      hmo_invoice_batch_items: [
        // tx-1 already batched
        { id: 'item-1', org_id: 'org-1', batch_id: 'old-batch', ledger_transaction_id: 'tx-1', amount: 2000, status: 'submitted' },
      ],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    const result = await service.createHmoInvoiceBatch({
      hmoProviderId: 'hmo-1',
      actorUserId: 'u1',
    });
    assert.equal(result.totalAmount, 2000, 'only tx-2 is eligible');
    assert.deepEqual(result.ledgerTransactionIds, ['tx-2']);
    assert.equal(client._store.hmo_invoice_batch_items.length, 2); // old item + new item
  });

  it('blocks explicitly selected ledger rows from another provider with a clear error', async () => {
    const client = createMockClient({
      hmo_providers: [
        { id: 'hmo-1', org_id: 'org-1', name: 'Provider 1', is_active: true },
        { id: 'hmo-2', org_id: 'org-1', name: 'Provider 2', is_active: true },
      ],
      ledger_transactions: [
        { id: 'tx-1', org_id: 'org-1', hmo_provider_id: 'hmo-2', source_type: 'lesson_charge', direction: 'DEBIT', amount: 2000, effective_at: '2025-03-01T00:00:00Z', reverses_transaction_id: null },
      ],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    await assert.rejects(
      () => service.createHmoInvoiceBatch({
        hmoProviderId: 'hmo-1',
        ledgerTransactionIds: ['tx-1'],
        actorUserId: 'u1',
      }),
      /hmo_claim_provider_mismatch/,
    );
  });

  it('accepts existing HMO dashboard task ids by resolving them to active ledger rows', async () => {
    const client = createMockClient({
      hmo_providers: [{ id: 'hmo-1', org_id: 'org-1', name: 'Provider', is_active: true }],
      ledger_accounts: [{ id: 'acct-hmo', org_id: 'org-1', account_type: 'hmo_provider', student_id: null, client_profile_id: null, hmo_provider_id: 'hmo-1', is_active: true, metadata: {} }],
      dashboard_tasks: [
        {
          id: 'task-1',
          org_id: 'org-1',
          task_type: 'hmo_claim_submission',
          resource_id: 'part-1',
          status: 'open',
          metadata: { authorization: { id: 'auth-1' } },
        },
      ],
      ledger_transactions: [
        {
          id: 'tx-1',
          org_id: 'org-1',
          ledger_account_id: 'acct-hmo',
          lesson_participant_id: 'part-1',
          hmo_provider_id: 'hmo-1',
          hmo_authorization_id: 'auth-1',
          source_type: 'lesson_charge',
          direction: 'DEBIT',
          amount: 2000,
          effective_at: '2025-03-01T00:00:00Z',
          reverses_transaction_id: null,
        },
      ],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    const result = await service.createHmoInvoiceBatch({
      hmoProviderId: 'hmo-1',
      ledgerTransactionIds: ['task-1'],
      actorUserId: 'u1',
    });

    assert.equal(result.totalAmount, 2000);
    assert.deepEqual(result.ledgerTransactionIds, ['tx-1']);
    assert.equal(client._store.hmo_invoice_batch_items[0].ledger_transaction_id, 'tx-1');
  });

  it('creates missing HMO ledger account and backfills historical HMO rows before batching', async () => {
    const client = createMockClient({
      hmo_providers: [{ id: 'hmo-1', org_id: 'org-1', name: 'Provider', is_active: true }],
      ledger_accounts: [],
      ledger_transactions: [
        {
          id: 'tx-1',
          org_id: 'org-1',
          ledger_account_id: null,
          client_profile_id: 'anchor-client',
          lesson_participant_id: 'part-1',
          hmo_provider_id: 'hmo-1',
          hmo_authorization_id: 'auth-1',
          source_type: 'lesson_charge',
          direction: 'DEBIT',
          amount: 2000,
          effective_at: '2025-03-01T00:00:00Z',
          reverses_transaction_id: null,
        },
      ],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    const result = await service.createHmoInvoiceBatch({
      hmoProviderId: 'hmo-1',
      ledgerTransactionIds: ['tx-1'],
      actorUserId: 'u1',
    });

    assert.deepEqual(result.ledgerTransactionIds, ['tx-1']);
    const hmoAccount = client._store.ledger_accounts.find((account) => account.account_type === 'hmo_provider' && account.hmo_provider_id === 'hmo-1');
    assert.ok(hmoAccount?.id, 'expected HMO ledger account to be created');
    const transaction = client._store.ledger_transactions.find((row) => row.id === 'tx-1');
    assert.equal(transaction?.ledger_account_id, hmoAccount.id);
  });

  it('issued HMO invoice batch — balance unchanged until payment is recorded', async () => {
    // Must seed ledger_account_id so getAccountBalance (which queries by ledger_account_id) can find the debit.
    const client = createMockClient({
      hmo_providers: [{ id: 'hmo-1', org_id: 'org-1', name: 'Provider', is_active: true }],
      ledger_accounts: [{ id: 'acct-hmo', org_id: 'org-1', account_type: 'hmo_provider', student_id: null, client_profile_id: null, hmo_provider_id: 'hmo-1', is_active: true, metadata: {} }],
      ledger_transactions: [
        { id: 'tx-1', org_id: 'org-1', ledger_account_id: 'acct-hmo', client_profile_id: 'anchor-client', hmo_provider_id: 'hmo-1', source_type: 'lesson_charge', direction: 'DEBIT', amount: 2000, effective_at: '2025-03-01T00:00:00Z', reverses_transaction_id: null },
      ],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    const { batchId } = await service.createHmoInvoiceBatch({ hmoProviderId: 'hmo-1', actorUserId: 'u1' });
    await service.submitHmoInvoiceBatch({ batchId, actorUserId: 'u1' });

    // Balance still -2000 (only debit, no payment yet)
    const { balance: balanceBefore } = await service.getAccountBalance({ accountType: 'hmo_provider', accountRefId: 'hmo-1' });
    assert.equal(balanceBefore, -2000);

    // Record payment
    await service.recordHmoInvoiceBatchPayment({
      batchId,
      amount: 2000,
      effectiveAt: FIXED_DATE,
      actorUserId: 'u1',
    });

    const { balance: balanceAfter } = await service.getAccountBalance({ accountType: 'hmo_provider', accountRefId: 'hmo-1' });
    assert.equal(balanceAfter, 0, 'balance resolves after payment');

    const batch = client._store.hmo_invoice_batches.find((b) => b.id === batchId);
    assert.equal(batch.status, 'paid');
    assert.equal(batch.paid_amount, 2000);
  });

  it('requires payment reference when provider policy requires it', async () => {
    const client = createMockClient({
      hmo_providers: [{ id: 'hmo-1', org_id: 'org-1', name: 'Provider', is_active: true, claim_reference_required: true }],
      ledger_accounts: [{ id: 'acct-hmo', org_id: 'org-1', account_type: 'hmo_provider', student_id: null, client_profile_id: null, hmo_provider_id: 'hmo-1', is_active: true, metadata: {} }],
      ledger_transactions: [
        { id: 'tx-1', org_id: 'org-1', ledger_account_id: 'acct-hmo', client_profile_id: 'anchor-client', hmo_provider_id: 'hmo-1', source_type: 'lesson_charge', direction: 'DEBIT', amount: 2000, effective_at: '2025-03-01T00:00:00Z', reverses_transaction_id: null },
      ],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    const { batchId } = await service.createHmoInvoiceBatch({ hmoProviderId: 'hmo-1', actorUserId: 'u1' });
    await service.submitHmoInvoiceBatch({ batchId, actorUserId: 'u1' });

    await assert.rejects(
      () => service.recordHmoInvoiceBatchPayment({
        batchId,
        amount: 2000,
        effectiveAt: FIXED_DATE,
        actorUserId: 'u1',
      }),
      /hmo_payment_reference_required/,
    );
  });

  it('blocks payment above open batch balance', async () => {
    const client = createMockClient({
      hmo_providers: [{ id: 'hmo-1', org_id: 'org-1', name: 'Provider', is_active: true }],
      ledger_accounts: [{ id: 'acct-hmo', org_id: 'org-1', account_type: 'hmo_provider', student_id: null, client_profile_id: null, hmo_provider_id: 'hmo-1', is_active: true, metadata: {} }],
      ledger_transactions: [
        { id: 'tx-1', org_id: 'org-1', ledger_account_id: 'acct-hmo', client_profile_id: 'anchor-client', hmo_provider_id: 'hmo-1', source_type: 'lesson_charge', direction: 'DEBIT', amount: 2000, effective_at: '2025-03-01T00:00:00Z', reverses_transaction_id: null },
      ],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    const { batchId } = await service.createHmoInvoiceBatch({ hmoProviderId: 'hmo-1', actorUserId: 'u1' });
    await service.submitHmoInvoiceBatch({ batchId, actorUserId: 'u1' });

    await assert.rejects(
      () => service.recordHmoInvoiceBatchPayment({
        batchId,
        amount: 2001,
        effectiveAt: FIXED_DATE,
        actorUserId: 'u1',
      }),
      /hmo_payment_exceeds_batch_balance/,
    );
  });

  it('cancels unpaid batch and releases participant locks', async () => {
    const client = createMockClient({
      hmo_providers: [{ id: 'hmo-1', org_id: 'org-1', name: 'Provider', is_active: true }],
      ledger_accounts: [{ id: 'acct-hmo', org_id: 'org-1', account_type: 'hmo_provider', student_id: null, client_profile_id: null, hmo_provider_id: 'hmo-1', is_active: true, metadata: {} }],
      ledger_transactions: [
        { id: 'tx-1', org_id: 'org-1', ledger_account_id: 'acct-hmo', client_profile_id: 'anchor-client', lesson_participant_id: 'part-1', hmo_provider_id: 'hmo-1', source_type: 'lesson_charge', direction: 'DEBIT', amount: 2000, effective_at: '2025-03-01T00:00:00Z', reverses_transaction_id: null },
      ],
      participant_locks: [],
      dashboard_tasks: [],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    const { batchId } = await service.createHmoInvoiceBatch({ hmoProviderId: 'hmo-1', actorUserId: 'u1' });
    await service.submitHmoInvoiceBatch({ batchId, actorUserId: 'u1' });
    assert.equal(client._store.participant_locks.length, 1);

    await service.cancelHmoInvoiceBatch({ batchId, actorUserId: 'u1', reason: 'test' });
    const batch = client._store.hmo_invoice_batches.find((row) => row.id === batchId);
    assert.equal(batch.status, 'cancelled');
    assert.equal(batch.metadata?.cancelled_item_count, 1);
    assert.equal(client._store.hmo_invoice_batch_items.length, 1);
    assert.equal(client._store.hmo_invoice_batch_items[0].status, 'cancelled');
    assert.equal(client._store.participant_locks.length, 0);
    const restoredTask = client._store.dashboard_tasks.find((row) => row.task_type === 'hmo_claim_submission' && row.resource_id === 'part-1' && row.status === 'open');
    assert.ok(restoredTask?.id);
  });

  it('allows creating a new batch again after cancelling an unpaid batch', async () => {
    const client = createMockClient({
      hmo_providers: [{ id: 'hmo-1', org_id: 'org-1', name: 'Provider', is_active: true }],
      ledger_accounts: [{ id: 'acct-hmo', org_id: 'org-1', account_type: 'hmo_provider', student_id: null, client_profile_id: null, hmo_provider_id: 'hmo-1', is_active: true, metadata: {} }],
      ledger_transactions: [
        { id: 'tx-1', org_id: 'org-1', ledger_account_id: 'acct-hmo', lesson_participant_id: 'part-1', client_profile_id: 'anchor-client', hmo_provider_id: 'hmo-1', hmo_authorization_id: 'auth-1', source_type: 'lesson_charge', direction: 'DEBIT', amount: 2000, effective_at: '2025-03-01T00:00:00Z', reverses_transaction_id: null },
      ],
      participant_locks: [],
      dashboard_tasks: [],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    const firstBatch = await service.createHmoInvoiceBatch({ hmoProviderId: 'hmo-1', actorUserId: 'u1' });
    await service.cancelHmoInvoiceBatch({ batchId: firstBatch.batchId, actorUserId: 'u1', reason: 'retry' });

    const secondBatch = await service.createHmoInvoiceBatch({
      hmoProviderId: 'hmo-1',
      actorUserId: 'u1',
      ledgerTransactionIds: ['tx-1'],
    });

    assert.ok(secondBatch.batchId);
    assert.notEqual(secondBatch.batchId, firstBatch.batchId);
    assert.deepEqual(secondBatch.ledgerTransactionIds, ['tx-1']);
    assert.equal(client._store.hmo_invoice_batch_items.length, 2);
    const cancelledItem = client._store.hmo_invoice_batch_items.find((row) => row.batch_id === firstBatch.batchId);
    const replacementItem = client._store.hmo_invoice_batch_items.find((row) => row.batch_id === secondBatch.batchId);
    assert.equal(cancelledItem?.status, 'cancelled');
    assert.equal(replacementItem?.status, 'draft');
  });

  it('claim capacity ignores active batch items whose ledger charge was later reversed', async () => {
    const client = createMockClient({
      hmo_authorizations: [
        { id: 'auth-1', org_id: 'org-1', authorized_lessons: 1 },
      ],
      ledger_transactions: [
        { id: 'tx-reversed', org_id: 'org-1', hmo_authorization_id: 'auth-1', hmo_provider_id: 'hmo-1', lesson_participant_id: 'part-1', source_type: 'lesson_charge', direction: 'DEBIT', amount: 4500, reverses_transaction_id: null },
        { id: 'tx-reversal', org_id: 'org-1', hmo_authorization_id: 'auth-1', hmo_provider_id: 'hmo-1', lesson_participant_id: 'part-1', source_type: 'reversal', direction: 'CREDIT', amount: 4500, reverses_transaction_id: 'tx-reversed' },
        { id: 'tx-selected', org_id: 'org-1', hmo_authorization_id: 'auth-1', hmo_provider_id: 'hmo-1', lesson_participant_id: 'part-2', source_type: 'lesson_charge', direction: 'DEBIT', amount: 4500, reverses_transaction_id: null },
      ],
      hmo_invoice_batches: [
        { id: 'batch-1', org_id: 'org-1', status: 'submitted' },
      ],
      hmo_invoice_batch_items: [
        { id: 'item-1', org_id: 'org-1', batch_id: 'batch-1', ledger_transaction_id: 'tx-reversed', status: 'submitted' },
      ],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    await assert.doesNotReject(() => service.assertHmoAuthorizationClaimCapacity([
      { id: 'tx-selected', hmo_authorization_id: 'auth-1' },
    ]));
  });
});

// ---------------------------------------------------------------------------
// BillingLedgerService.inspectHmoClaimReadiness
// ---------------------------------------------------------------------------

describe('BillingLedgerService.inspectHmoClaimReadiness', () => {
  it('reports missing HMO ledger account and missing linkage for a participant', async () => {
    const client = createMockClient({
      Services: [makeService()],
      service_price_history: [makeServicePrice()],
      lesson_instances: [makeInstance()],
      lesson_participants: [makeParticipant()],
      finance_policies: makeFinancePolicies(),
      hmo_authorizations: [makeAuthorization()],
      hmo_providers: [{ id: 'hmo-1', org_id: 'org-1', name: 'Provider', is_active: true }],
      ledger_accounts: [
        { id: 'acct-student', org_id: 'org-1', account_type: 'student', student_id: 'student-1', client_profile_id: 'client-1', hmo_provider_id: null, is_active: true, metadata: {} },
      ],
      ledger_transactions: [
        {
          id: 'tx-hmo',
          org_id: 'org-1',
          ledger_account_id: null,
          lesson_participant_id: 'part-1',
          client_profile_id: 'client-1',
          student_id: null,
          hmo_provider_id: 'hmo-1',
          hmo_authorization_id: 'auth-1',
          service_id: 'svc-1',
          source_type: 'lesson_charge',
          direction: 'DEBIT',
          amount: 2000,
          effective_at: FIXED_DATE,
          posted_at: FIXED_DATE,
          reverses_transaction_id: null,
          metadata: {},
        },
      ],
      dashboard_tasks: [
        {
          id: 'task-1',
          org_id: 'org-1',
          task_type: 'hmo_claim_submission',
          title: 'Submit claim',
          status: 'open',
          priority: 'medium',
          resource_type: 'lesson_participant',
          resource_id: 'part-1',
          metadata: { authorization: { id: 'auth-1' } },
          created_at: FIXED_DATE,
          resolved_at: null,
        },
      ],
    });
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    const result = await service.inspectHmoClaimReadiness({
      lessonParticipantId: 'part-1',
      hmoProviderId: 'hmo-1',
    });

    assert.equal(result.summary.claim_ready, false);
    assert.equal(result.hmo_provider.missing_ledger_account, true);
    assert.deepEqual(result.ledger.missing_linked_ledger_account_ids, ['tx-hmo']);
    assert.ok(result.checks.some((check) => check.name === 'ledger_account' && check.status === 'error'));
  });
});

// ---------------------------------------------------------------------------
// resolveLedgerAccount — upsert idempotency
// ---------------------------------------------------------------------------

describe('resolveLedgerAccount (via appendManualCredit)', () => {
  it('does not create duplicate accounts on repeated calls', async () => {
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    await service.appendManualCredit({ accountType: 'student', accountRefId: 'student-1', amount: 1000, effectiveAt: FIXED_DATE, actorUserId: 'u1', sourceType: 'manual_payment' });
    await service.appendManualCredit({ accountType: 'student', accountRefId: 'student-1', amount: 2000, effectiveAt: FIXED_DATE, actorUserId: 'u1', sourceType: 'manual_payment' });

    const accounts = client._store.ledger_accounts.filter((a) => a.student_id === 'student-1');
    assert.equal(accounts.length, 1, 'only one account per student');
    assert.equal(client._store.ledger_transactions.length, 2);
  });
});

// ---------------------------------------------------------------------------
// Regression guards
// ---------------------------------------------------------------------------

describe('Regression guards', () => {
  it('no code references commitments.total_amount', async () => {
    const { readFile } = await import('node:fs/promises');
    const { resolve, dirname } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const dir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
    const content = await readFile(resolve(dir, 'api/_shared/BillingLedgerService.js'), 'utf8');
    assert.ok(!content.includes('commitments'), 'BillingLedgerService must not reference commitments');
    assert.ok(!content.includes('price_charged'), 'BillingLedgerService must not reference price_charged');
    assert.ok(!content.includes('pricing_breakdown'), 'BillingLedgerService must not reference pricing_breakdown');
    assert.ok(!content.includes('get_student_remaining_balance'), 'BillingLedgerService must not call legacy RPC');
  });

  it('manual_adjustment is not in MANUAL_CREDIT_SOURCE_TYPES', async () => {
    // appendManualCredit with manual_adjustment should throw
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    await assert.rejects(
      () => service.appendManualCredit({ accountType: 'student', accountRefId: 's1', amount: 100, effectiveAt: FIXED_DATE, actorUserId: 'u1', sourceType: 'manual_adjustment' }),
      /invalid_manual_credit_source_type/,
    );
  });
});
