import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  describeMoneyLine,
  describeMonthSums,
  returnsHmoSlot,
  describePriceSource,
  describeUnmarkedIncluded,
  describeWaiver,
  filterOverviewRows,
  formatLineDate,
  groupStatementByMonth,
  lineActions,
  listUnmarkedLessons,
  walletPath,
} from '../src/features/finance/lib/wallet-statement.js';

const lesson = (overrides = {}) => ({
  kind: 'lesson', id: 'lp', date: '2027-01-26', counted: true, amount: -15000, price_source: 'personal', unmarked: false, waived: false, ...overrides,
});

describe('the wallet statement on screen', () => {
  it('a line date shows the day, the month and the weekday letter', () => {
    assert.equal(formatLineDate('2027-01-26'), '26.01 ג׳');
  });

  it('the source tag says where the price came from; the HMO tag names the provider', () => {
    assert.equal(describePriceSource(lesson()).label, 'אישי');
    assert.equal(describePriceSource(lesson({ price_source: 'service' })).label, 'מחירון');
    assert.equal(describePriceSource(lesson({ price_source: 'hmo_copay', hmo_provider_name: 'כללית' })).label, 'כללית');
    assert.equal(describePriceSource(lesson({ missing_price: true, counted: true })).label, 'חסר מחיר');
    assert.equal(describePriceSource(lesson({ blocked: 'post_coverage_manual_block' })).label, 'חסום');
    assert.equal(describePriceSource(lesson({ counted: false, amount: 0 })), null);
  });

  it('the unmarked note agrees in number', () => {
    assert.equal(describeUnmarkedIncluded(10000, 1), 'כולל ₪100.00 משיעור אחד שלא סומן');
    assert.match(describeUnmarkedIncluded(30000, 3), /^כולל .*300\.00 מ-3 שיעורים שלא סומנו$/);
    assert.equal(describeUnmarkedIncluded(0, 0), '');
  });

  it('a waived lesson has a neutral explanation line', () => {
    assert.equal(
      describeWaiver(lesson({ waived: true, participant_status: 'no_show', waiver_reason: 'מחלה', waived_on: '2027-01-14' })),
      'סומן ״היעדרות״, ללא חיוב (מחלה) · 14.01',
    );
    assert.equal(describeWaiver(lesson()), '');
  });

  it('money lines read as a payment or an adjustment', () => {
    assert.equal(describeMoneyLine({ kind: 'payment', amount: 50000, reference: '1043' }), 'תשלום · אסמכתא 1043');
    assert.equal(describeMoneyLine({ kind: 'adjustment', amount: -2000 }), 'התאמה ידנית (חיוב)');
  });

  it('groups by month, newest first; a cancelled payment is not counted as paid', () => {
    const months = groupStatementByMonth([
      lesson({ id: 'a', date: '2027-01-26' }),
      { kind: 'payment', id: 'p', date: '2027-01-10', amount: 50000 },
      { kind: 'payment', id: 'q', date: '2027-01-11', amount: 10000, cancelled_on: '2027-01-12' },
      lesson({ id: 'b', date: '2026-12-29', unmarked: true }),
      lesson({ id: 'c', date: '2026-12-22', counted: false, amount: 0, waived: true }),
    ]);
    assert.deepEqual(months.map((month) => month.monthKey), ['2027-01', '2026-12']);
    assert.equal(months[0].label, 'ינואר 2027');
    assert.equal(months[0].charged, 15000);
    assert.equal(months[0].paid, 50000);
    assert.equal(months[1].lessonCount, 1);
    assert.match(describeMonthSums(months[0]), /^שיעור אחד .*150\.00 · שולם .*500\.00$/);
    assert.match(describeMonthSums({ lessonCount: 0, charged: 0, paid: 15000 }), /^שולם .*150\.00$/);
  });

  it('the unmarked list holds only charged unmarked lessons, oldest first', () => {
    const list = listUnmarkedLessons([
      lesson({ id: 'late', date: '2027-01-19', unmarked: true }),
      lesson({ id: 'early', date: '2026-12-29', unmarked: true }),
      lesson({ id: 'marked' }),
    ]);
    assert.deepEqual(list.map((line) => line.id), ['early', 'late']);
  });

  it('a charged lesson offers "not charge" to an admin; a manual payment offers its cancel once', () => {
    assert.deepEqual(lineActions(lesson(), { canMutate: true }), ['not_charge', 'open_in_calendar']);
    assert.deepEqual(lineActions(lesson(), { canMutate: false }), ['open_in_calendar']);
    assert.deepEqual(lineActions(lesson({ waived: true, counted: false, amount: 0 }), { canMutate: true }), ['open_in_calendar']);
    assert.deepEqual(lineActions({ kind: 'payment', source_type: 'manual_payment' }, { canMutate: true }), ['cancel_payment']);
    assert.deepEqual(lineActions({ kind: 'payment', source_type: 'manual_payment', cancelled_on: '2027-01-02' }, { canMutate: true }), []);
    assert.deepEqual(lineActions({ kind: 'adjustment', source_type: 'opening_balance' }, { canMutate: true }), []);
  });
});

describe('the clients overview on screen', () => {
  const rows = [
    { client_profile_id: 'a', student_id: 's-a', name: 'נועה לוי', balance: -42000, unmarked_count: 2 },
    { client_profile_id: 'b', student_id: null, name: 'אורי בן דוד', balance: 35000, unmarked_count: 0 },
  ];

  it('filters by name and by the chosen filter, keeping the order', () => {
    assert.deepEqual(filterOverviewRows(rows, { filter: 'receivable' }).map((row) => row.client_profile_id), ['a']);
    assert.deepEqual(filterOverviewRows(rows, { filter: 'unmarked' }).map((row) => row.client_profile_id), ['a']);
    assert.deepEqual(filterOverviewRows(rows, { search: 'אורי' }).map((row) => row.client_profile_id), ['b']);
  });

  it('a row opens the student page, or the one-time customer page', () => {
    assert.equal(walletPath(rows[0]), '/students/s-a/financial');
    assert.equal(walletPath(rows[1]), '/one-time-customers/b/financial');
  });

  it('only a covered lesson that took a slot gives it back', () => {
    assert.equal(returnsHmoSlot({ price_source: 'hmo_copay', participant_status: 'attended' }), true);
    assert.equal(returnsHmoSlot({ price_source: 'hmo_copay', participant_status: 'scheduled', unmarked: true }), true);
    assert.equal(returnsHmoSlot({ price_source: 'hmo_copay', participant_status: 'no_show' }), false);
    assert.equal(returnsHmoSlot({ price_source: 'hmo_post_coverage', participant_status: 'attended' }), false);
    assert.equal(returnsHmoSlot({ price_source: 'service', participant_status: 'attended' }), false);
  });
});
