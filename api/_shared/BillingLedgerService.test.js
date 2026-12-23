// @ts-check
/* eslint-env node */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import BillingLedgerService from './BillingLedgerService.js';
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

function makeStudent(overrides = {}) {
  return {
    id: 'student-1',
    org_id: 'org-1',
    client_profile_id: 'client-1',
    client_profile: { id: 'client-1', first_name: 'Avi', middle_name: null, last_name: 'Cohen' },
    ...overrides,
  };
}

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

  it('refuses an amount above what the ledger stores, for a credit and a debit', async () => {
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });
    await assert.rejects(
      () => service.appendManualCredit({ accountType: 'hmo_provider', accountRefId: 'p1', amount: 2_000_000_001, effectiveAt: FIXED_DATE, actorUserId: 'u1', sourceType: 'hmo_invoice_payment', serviceMonth: '2027-01-01' }),
      /amount_too_large/,
    );
    await assert.rejects(
      () => service.appendManualDebit({ accountType: 'student', accountRefId: 's1', amount: 2_000_000_001, effectiveAt: FIXED_DATE, actorUserId: 'u1', sourceType: 'manual_adjustment' }),
      /amount_too_large/,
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

  it('a payment and a manual debit go to the same student account with their directions', async () => {
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    await service.appendManualCredit({
      accountType: 'student', accountRefId: 'student-1', amount: 10000, effectiveAt: FIXED_DATE, actorUserId: 'user-1', sourceType: 'manual_payment',
    });
    await service.appendManualDebit({
      accountType: 'student', accountRefId: 'student-1', amount: 3000, effectiveAt: FIXED_DATE, actorUserId: 'user-1', sourceType: 'manual_adjustment',
    });

    assert.deepEqual((client._store.ledger_transactions || []).map((row) => [row.source_type, row.direction, row.amount, row.student_id]), [
      ['manual_payment', 'CREDIT', 10000, 'student-1'],
      ['manual_adjustment', 'DEBIT', 3000, 'student-1'],
    ]);
    assert.equal(new Set(client._store.ledger_transactions.map((row) => row.account_id)).size, 1, 'one account');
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

  it('a debit can come before any payment', async () => {
    const client = createMockClient();
    const service = new BillingLedgerService({ tenantClient: client, orgId: 'org-1', clock: FIXED_CLOCK });

    await service.appendManualDebit({
      accountType: 'student', accountRefId: 'student-1', amount: 5000, effectiveAt: FIXED_DATE, actorUserId: 'user-1', sourceType: 'manual_adjustment',
    });

    assert.deepEqual((client._store.ledger_transactions || []).map((row) => [row.source_type, row.direction, row.amount, row.student_id]), [['manual_adjustment', 'DEBIT', 5000, 'student-1']]);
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
