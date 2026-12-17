/**
 * "פתוחים מחודשים קודמים" in the funds rail (stage 7 S7): what each fund still has open in the months
 * before this one, put together from the candidate months (billing?view=hmo_open_months) and each
 * month's balances (billing?view=hmo_month_balances) as they arrive. Pure: it never computes an amount.
 */
import { formatCurrency } from '../../../lib/currency.js';
import { formatMonthKey } from './pay-summary.js';

/**
 * One fund's line once its months are in. `results` maps a month to its balances payload, or to
 * 'error' when that month failed. Returns:
 *   - `{ state: 'pending' }` while a month of the fund is still loading;
 *   - `{ state: 'failed' }` when a month of the fund failed and none is pending;
 *   - `{ state: 'done', months, missing, oldestAge }`: the open months oldest first; no months means
 *     nothing is open.
 */
export function summarizeOpenFund(fund, results) {
  const months = fund?.months || [];
  let failed = false;
  const open = [];
  for (const item of months) {
    const result = results.get(item.month);
    if (result === undefined) return { state: 'pending' };
    if (result === 'error') {
      failed = true;
      continue;
    }
    const balance = (result?.funds || []).find((row) => row.provider_id === fund.provider.id);
    if (!balance?.open) continue;
    open.push({ ...item, status: balance.status, missing: balance.missing, open_rejections: balance.open_rejections });
  }
  if (failed) return { state: 'failed' };
  return {
    state: 'done',
    months: open,
    missing: open.reduce((total, item) => total + (item.missing || 0), 0),
    oldestAge: open.length > 0 ? open[0].age_days : null,
  };
}

/** How far the check is: done and total months, or null before there is anything to count. */
export function checkProgress(candidates, results) {
  const total = candidates?.months?.length || 0;
  if (total === 0) return null;
  const done = candidates.months.filter((month) => results.has(month)).length;
  return { done, total, finished: done === total };
}

export function describeProgress({ done, total }) {
  return total === 1 ? 'בודק חודש אחד' : `נבדקו ${done} מתוך ${total} חודשים`;
}

// A month not paid this long after its first submission is overdue (the plan's 60-day reminder).
export const OVERDUE_DAYS = 60;

const monthsText = (count) => (count === 1 ? 'חודש פתוח אחד' : `${count} חודשים פתוחים`);
const daysText = (days) => {
  if (days === 0) return 'היום';
  return days === 1 ? 'יום אחד' : `${days} יום`;
};
const isOverdue = (days) => Number.isFinite(days) && days >= OVERDUE_DAYS;

/** A fund's line: `{ missing: 'חסר ₪4,120' | null, months: '3 חודשים פתוחים', oldest: 'הישן ביותר: 62 יום' | null, overdue }`. */
export function describeOpenFund(summary) {
  return {
    missing: summary.missing > 0 ? `חסר ${formatCurrency(summary.missing)}` : null,
    months: monthsText(summary.months.length),
    oldest: Number.isFinite(summary.oldestAge) ? `הישן ביותר: ${daysText(summary.oldestAge)}` : null,
    overdue: isOverdue(summary.oldestAge),
  };
}

function statusParts(item) {
  const parts = [];
  if (item.status === 'not_paid') parts.push('לא שולם');
  else if (item.status === 'partly_paid') parts.push('שולם חלקית');
  if (item.open_rejections > 0) parts.push(item.open_rejections === 1 ? '1 נדחתה' : `${item.open_rejections} נדחו`);
  return parts;
}

/** A month in the fund's popover: `{ title: 'ספטמבר 2026', detail: 'שולם חלקית · 1 נדחתה · 62 יום', missing, overdue }`. */
export function describeOpenMonth(item) {
  const parts = statusParts(item);
  if (Number.isFinite(item.age_days)) parts.push(daysText(item.age_days));
  return {
    title: formatMonthKey(item.month),
    detail: parts.join(' · '),
    missing: item.missing > 0 ? `חסר ${formatCurrency(item.missing)}` : null,
    overdue: isOverdue(item.age_days),
  };
}
