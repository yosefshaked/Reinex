/**
 * "פתוחים מחודשים קודמים" (stage 7 S7): src/features/finance/lib/hmo-open-months.js puts together the
 * candidate months and each month's balances as they arrive.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { formatCurrency } from '../src/lib/currency.js';
import {
  checkProgress,
  describeOpenFund,
  describeOpenMonth,
  describeProgress,
  summarizeOpenFund,
} from '../src/features/finance/lib/hmo-open-months.js';

const fund = {
  provider: { id: 'clalit', name: 'כללית' },
  months: [
    { month: '2026-10', first_submitted_at: '2026-11-02T08:00:00Z', age_days: 45 },
    { month: '2026-11', first_submitted_at: '2026-12-02T08:00:00Z', age_days: 15 },
  ],
};
const balances = (rows) => ({ funds: rows });

test('a fund waits for all its months, then lists only the open ones', () => {
  const results = new Map([['2026-10', balances([{ provider_id: 'clalit', open: true, status: 'partly_paid', missing: 12000, open_rejections: 0 }])]]);
  assert.deepEqual(summarizeOpenFund(fund, results), { state: 'pending' });

  results.set('2026-11', balances([{ provider_id: 'clalit', open: false, status: 'paid', missing: 0, open_rejections: 0 }]));
  const summary = summarizeOpenFund(fund, results);
  assert.equal(summary.state, 'done');
  assert.deepEqual(summary.months.map((item) => item.month), ['2026-10']);
  assert.equal(summary.missing, 12000);
  assert.equal(summary.oldestAge, 45);
  assert.deepEqual(describeOpenFund(summary), { missing: `חסר ${formatCurrency(12000)}`, months: 'חודש פתוח אחד', oldest: 'הישן ביותר: 45 יום', overdue: false });
});

test('a fund with nothing open is done with no months; a failed month fails the fund', () => {
  const paid = balances([{ provider_id: 'clalit', open: false, status: 'paid', missing: 0, open_rejections: 0 }]);
  assert.deepEqual(summarizeOpenFund(fund, new Map([['2026-10', paid], ['2026-11', paid]])).months, []);
  assert.deepEqual(summarizeOpenFund(fund, new Map([['2026-10', 'error'], ['2026-11', paid]])), { state: 'failed' });
  assert.deepEqual(summarizeOpenFund(fund, new Map([['2026-10', 'error']])), { state: 'pending' }, 'still loading another month');
});

test('the progress counts real months checked', () => {
  const candidates = { months: ['2026-10', '2026-11', '2026-12'] };
  assert.equal(checkProgress({ months: [] }, new Map()), null);
  const progress = checkProgress(candidates, new Map([['2026-10', {}], ['2026-11', 'error']]));
  assert.deepEqual(progress, { done: 2, total: 3, finished: false });
  assert.equal(describeProgress(progress), 'נבדקו 2 מתוך 3 חודשים');
});

test('a month in the popover says how it stands, how old it is and what is missing; 60 days is overdue', () => {
  assert.deepEqual(describeOpenMonth({ month: '2026-09', status: 'partly_paid', age_days: 62, missing: 108000, open_rejections: 1 }), {
    title: 'ספטמבר 2026', detail: 'שולם חלקית · 1 נדחתה · 62 יום', missing: `חסר ${formatCurrency(108000)}`, overdue: true,
  });
  assert.deepEqual(describeOpenMonth({ month: '2026-10', status: 'not_paid', age_days: 0, missing: 500, open_rejections: 0 }), {
    title: 'אוקטובר 2026', detail: 'לא שולם · היום', missing: `חסר ${formatCurrency(500)}`, overdue: false,
  });
  assert.equal(describeOpenMonth({ month: '2026-10', status: 'paid', age_days: 59, missing: 0, open_rejections: 2 }).detail, '2 נדחו · 59 יום');
  assert.equal(describeOpenFund({ months: [{}], missing: 0, oldestAge: 60 }).overdue, true);
});
