import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { buildClientStatement, buildClientsOverview, toLessonLine } from '../api/_shared/client-wallet.js';

const charge = (overrides = {}) => ({
  lesson_participant_id: 'lp-1',
  lesson_instance_id: 'li-1',
  client_profile_id: 'cp-1',
  student_id: 's-1',
  service_id: 'svc',
  datetime_start: '2027-01-26T08:00:00Z',
  lesson_date: '2027-01-26',
  status: 'attended',
  counted: true,
  amount: 15000,
  price_source: 'personal',
  unmarked: false,
  waived: false,
  missing_price: false,
  blocked: null,
  hmo_authorization_id: null,
  ...overrides,
});

describe('the client statement', () => {
  it('lists lessons that ended and money rows, newest first; a reversal marks the row it cancels', () => {
    const facts = {
      clients: [{ id: 'cp-1', first_name: 'נועה', last_name: 'לוי', student_id: 's-1' }],
      participants: [
        { id: 'lp-1', service_name: 'רכיבה טיפולית', instructor_name: 'דנה כהן', participant_status: 'attended' },
        { id: 'lp-2', service_name: 'רכיבה טיפולית', participant_status: 'no_show', charge_waived_at: '2027-01-14T09:00:00Z', charge_waiver_reason: 'מחלה' },
      ],
      authorizations: [],
      moneyEvents: [
        { id: 'pay-1', client_profile_id: 'cp-1', direction: 'CREDIT', amount: 50000, source_type: 'manual_payment', effective_at: '2027-01-10T10:00:00Z', external_reference: '1043' },
        { id: 'pay-2', client_profile_id: 'cp-1', direction: 'CREDIT', amount: 10000, source_type: 'manual_payment', effective_at: '2027-01-11T10:00:00Z' },
        { id: 'rev-2', client_profile_id: 'cp-1', direction: 'DEBIT', amount: 10000, source_type: 'reversal', reverses_transaction_id: 'pay-2', effective_at: '2027-01-12T10:00:00Z' },
        { id: 'other', client_profile_id: 'cp-9', direction: 'CREDIT', amount: 1, source_type: 'manual_payment', effective_at: '2027-01-10T10:00:00Z' },
      ],
    };
    const charges = [
      charge(),
      charge({ lesson_participant_id: 'lp-2', lesson_date: '2027-01-12', datetime_start: '2027-01-12T08:00:00Z', status: 'no_show', counted: false, amount: 0, waived: true }),
      charge({ lesson_participant_id: 'lp-3', lesson_date: '2027-02-02', status: 'scheduled', counted: false }),
    ];
    const result = buildClientStatement({
      facts, charges, clientProfileId: 'cp-1',
      wallet: { balance: 35000, charges_total: 15000, payments_total: 50000, adjustments_total: 0, unmarked_amount: 0 },
    });

    assert.deepEqual(result.client, { id: 'cp-1', name: 'נועה לוי', student_id: 's-1' });
    assert.equal(result.wallet.balance, 35000);
    assert.deepEqual(result.lines.map((line) => line.id), ['lp-1', 'lp-2', 'pay-2', 'pay-1']);
    const [lesson, waived, cancelledPayment, payment] = result.lines;
    assert.equal(lesson.amount, -15000);
    assert.equal(lesson.service_name, 'רכיבה טיפולית');
    assert.equal(lesson.instructor_name, 'דנה כהן');
    assert.equal(waived.amount, 0);
    assert.equal(waived.waiver_reason, 'מחלה');
    assert.equal(waived.waived_on, '2027-01-14');
    assert.equal(cancelledPayment.cancelled_on, '2027-01-12');
    assert.equal(payment.kind, 'payment');
    assert.equal(payment.amount, 50000);
    assert.equal(payment.reference, '1043');
    assert.equal(payment.cancelled_on, null);
  });

  it('a lesson that has not ended is not a line', () => {
    assert.equal(toLessonLine(charge({ status: 'scheduled' })), null);
  });

  it('counts the unmarked lessons the balance includes', () => {
    const result = buildClientStatement({
      facts: { clients: [{ id: 'cp-1' }], participants: [], authorizations: [], moneyEvents: [] },
      charges: [charge({ unmarked: true }), charge({ lesson_participant_id: 'lp-9', unmarked: true })],
      wallet: { balance: -30000, unmarked_amount: 30000 },
      clientProfileId: 'cp-1',
    });
    assert.equal(result.wallet.unmarked_count, 2);
    assert.equal(result.wallet.unmarked_amount, 30000);
  });
});

describe('the clients overview', () => {
  it('sorts by the amount to collect, and the receivable total says how much comes from unmarked lessons', () => {
    const facts = {
      clients: [
        { id: 'a', first_name: 'אורי' },
        { id: 'b', first_name: 'נועה' },
        { id: 'c', first_name: 'מאיה' },
      ],
      moneyEvents: [
        { id: 'p1', client_profile_id: 'a', direction: 'CREDIT', amount: 45000, source_type: 'manual_payment', effective_at: '2027-01-01T10:00:00Z' },
        { id: 'p2', client_profile_id: 'b', direction: 'CREDIT', amount: 5000, source_type: 'manual_payment', effective_at: '2026-12-01T10:00:00Z' },
        { id: 'p3', client_profile_id: 'b', direction: 'CREDIT', amount: 9000, source_type: 'manual_payment', effective_at: '2027-01-15T10:00:00Z' },
        { id: 'r3', client_profile_id: 'b', direction: 'DEBIT', amount: 9000, source_type: 'reversal', reverses_transaction_id: 'p3', effective_at: '2027-01-16T10:00:00Z' },
      ],
    };
    const charges = [
      charge({ client_profile_id: 'b', lesson_date: '2027-01-05', amount: 15000 }),
      charge({ client_profile_id: 'b', lesson_date: '2027-01-19', amount: 15000, unmarked: true }),
      charge({ client_profile_id: 'c', lesson_date: '2027-01-20', amount: 3500, unmarked: true }),
      charge({ client_profile_id: 'a', lesson_date: '2026-12-20', amount: 10000 }),
    ];
    const wallets = new Map([
      ['a', { balance: 35000, unmarked_amount: 0 }],
      ['b', { balance: -25000, unmarked_amount: 15000 }],
      ['c', { balance: -3500, unmarked_amount: 3500 }],
    ]);
    const result = buildClientsOverview({ facts, charges, wallets, month: '2027-01' });

    assert.deepEqual(result.clients.map((row) => row.client_profile_id), ['b', 'c', 'a']);
    const [noa] = result.clients;
    assert.equal(noa.charged_in_month, 30000);
    assert.equal(noa.unmarked_count, 1);
    // The cancelled January payment is neither the last payment nor paid in the month.
    assert.equal(noa.last_payment_on, '2026-12-01');
    assert.equal(noa.paid_in_month, 0);
    assert.deepEqual(result.totals, {
      receivable: 28500,
      receivable_unmarked_amount: 18500,
      receivable_unmarked_count: 2,
      charged_in_month: 33500,
      paid_in_month: 45000,
    });
  });

  it('the unmarked part of a debt is never more than the debt', () => {
    const result = buildClientsOverview({
      facts: { clients: [{ id: 'x', first_name: 'א' }], moneyEvents: [] },
      charges: [charge({ client_profile_id: 'x', unmarked: true })],
      wallets: new Map([['x', { balance: -5000, unmarked_amount: 15000 }]]),
      month: '2027-01',
    });
    assert.equal(result.totals.receivable, 5000);
    assert.equal(result.totals.receivable_unmarked_amount, 5000);
  });
});
