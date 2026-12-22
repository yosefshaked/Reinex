/**
 * The wallet statement as rows to show (stage 7 S6). Pure: it only arranges and words what
 * `GET /api/billing?view=wallet` returned (api/_shared/client-wallet.js). It never computes a charge
 * or a balance; the month sums add the amounts of the lines the server returned.
 */
import { DAY_OPTIONS } from '../../../lib/day-of-week.js';
import { formatCurrency } from '../../../lib/currency.js';
import { weekdayOfDateKey } from '../../../lib/local-time.js';
import { formatDayMonth, formatMonthKey } from './pay-summary.js';

/** Sent on window after a wallet change, so a header showing the balance reloads it. */
export const WALLET_CHANGED_EVENT = 'reinex:wallet-changed';

const STATUS_LABELS = {
  attended: 'נוכחות',
  no_show: 'היעדרות',
  cancelled_student: 'ביטול מראש',
  cancelled_clinic: 'ביטול על ידי הארגון',
};

const BLOCKED_LABELS = {
  authorization_conflict: 'שני אישורי קופה פעילים באותו תאריך',
  post_coverage_manual_block: 'האישור נוצל, וחיוב אחרי המכסה חסום',
  missing_post_coverage_amount: 'האישור נוצל, ולא הוגדר מחיר אחרי המכסה',
  missing_authorization_pricing: 'לאישור ולמסלול אין מחיר בתאריך השיעור',
};

/** "2027-01-26" → "26.01 ג׳". */
export function formatLineDate(dateKey) {
  const day = weekdayOfDateKey(dateKey);
  const letter = DAY_OPTIONS.find((option) => option.jsDay === day)?.labelShort || '';
  return [formatDayMonth(dateKey), letter].filter(Boolean).join(' ');
}

export function describeParticipantStatus(status) {
  return STATUS_LABELS[status] || '';
}

/**
 * The small tag of a lesson line, and the sentence its hover shows.
 * Returns null when the lesson has no charge to explain.
 */
export function describePriceSource(line) {
  if (!line || line.kind !== 'lesson') return null;
  if (line.blocked) {
    return { label: 'חסום', tone: 'warning', hint: BLOCKED_LABELS[line.blocked] || 'החיוב חסום' };
  }
  if (line.missing_price) {
    return { label: 'חסר מחיר', tone: 'warning', hint: 'לשירות אין מחיר בתאריך השיעור, ואין מחיר אישי.' };
  }
  if (!line.counted) return null;
  const provider = line.hmo_provider_name || 'קופה';
  switch (line.price_source) {
    case 'personal':
      return { label: 'אישי', tone: 'personal', hint: 'המחיר האישי של הלקוח בתאריך השיעור.' };
    case 'service':
      return { label: 'מחירון', tone: 'neutral', hint: 'מחיר השירות בתאריך השיעור; אין מחיר אישי בתאריך זה.' };
    case 'hmo_copay':
      return { label: provider, tone: 'hmo', hint: `השתתפות עצמית לפי מסלול ${provider}.` };
    case 'hmo_post_coverage':
      return { label: `${provider} · אחרי מכסה`, tone: 'hmo', hint: 'האישור נוצל; המחיר שהוגדר על האישור לאחר המכסה.' };
    default:
      return null;
  }
}

/** The grey line under a lesson that was not charged by a decision ("לא לחייב"). */
export function describeWaiver(line) {
  if (!line?.waived) return '';
  const status = describeParticipantStatus(line.participant_status);
  const parts = [
    status ? `סומן ״${status}״, ללא חיוב` : 'ללא חיוב',
    line.waiver_reason ? `(${line.waiver_reason})` : '',
  ].filter(Boolean).join(' ');
  return line.waived_on ? `${parts} · ${formatDayMonth(line.waived_on)}` : parts;
}

/** The main text of a money line. */
export function describeMoneyLine(line) {
  if (line.kind === 'payment') {
    return ['תשלום', line.reference ? `אסמכתא ${line.reference}` : ''].filter(Boolean).join(' · ');
  }
  if (line.source_type === 'opening_balance') return 'יתרת פתיחה';
  return line.amount >= 0 ? 'התאמה ידנית (זיכוי)' : 'התאמה ידנית (חיוב)';
}

/**
 * The lines grouped by the month of their date, newest month first, with the month's sums:
 * the lessons charged and the payments received (a cancelled payment counts in neither).
 */
export function groupStatementByMonth(lines = []) {
  const months = new Map();
  for (const line of lines || []) {
    const monthKey = String(line?.date || '').slice(0, 7);
    if (!monthKey) continue;
    if (!months.has(monthKey)) {
      months.set(monthKey, { monthKey, label: formatMonthKey(monthKey), lessonCount: 0, charged: 0, paid: 0, lines: [] });
    }
    const month = months.get(monthKey);
    month.lines.push(line);
    if (line.kind === 'lesson' && line.counted) {
      month.lessonCount += 1;
      month.charged += -line.amount;
    }
    if (line.kind === 'payment' && !line.cancelled_on) month.paid += line.amount;
  }
  return Array.from(months.values()).sort((left, right) => (left.monthKey < right.monthKey ? 1 : -1));
}

/** "כולל ₪100.00 משיעור אחד שלא סומן" / "כולל ₪300.00 מ-3 שיעורים שלא סומנו". */
export function describeUnmarkedIncluded(amount, count) {
  const number = Math.max(0, Number(count) || 0);
  if (number === 0) return '';
  return number === 1
    ? `כולל ${formatCurrency(amount)} משיעור אחד שלא סומן`
    : `כולל ${formatCurrency(amount)} מ-${number} שיעורים שלא סומנו`;
}

/**
 * Whether not charging this lesson also gives its slot back to the HMO authorization: only a lesson
 * the fund covers (the copay) that took a slot, i.e. attended or unmarked. A no-show at the copay and
 * a lesson after the quota never took one.
 */
export function returnsHmoSlot(line) {
  if (line?.price_source !== 'hmo_copay') return false;
  return Boolean(line.unmarked) || line.participant_status === 'attended';
}

/** A month's sums: "2 שיעורים ₪300.00 · שולם ₪500.00"; a month with no lesson shows only what was paid. */
export function describeMonthSums(month) {
  const paid = `שולם ${formatCurrency(month?.paid || 0)}`;
  const count = Number(month?.lessonCount) || 0;
  if (count === 0) return paid;
  return `${count === 1 ? 'שיעור אחד' : `${count} שיעורים`} ${formatCurrency(month.charged)} · ${paid}`;
}

/** The unmarked lessons the balance includes, oldest first (the order to mark them in). */
export function listUnmarkedLessons(lines = []) {
  return (lines || [])
    .filter((line) => line.kind === 'lesson' && line.counted && line.unmarked)
    .sort((left, right) => (left.date < right.date ? -1 : left.date > right.date ? 1 : 0));
}

/** Which actions a statement line offers. */
export function lineActions(line, { canMutate = false } = {}) {
  if (!line) return [];
  if (line.kind === 'lesson') {
    const actions = [];
    if (canMutate && !line.waived && line.counted && line.amount < 0) actions.push('not_charge');
    actions.push('open_in_calendar');
    return actions;
  }
  if (canMutate && !line.cancelled_on && ['manual_payment', 'manual_adjustment'].includes(line.source_type)) {
    return [line.kind === 'payment' ? 'cancel_payment' : 'cancel_adjustment'];
  }
  return [];
}

/** Where a row opens: the student's "כספים" tab, or the one-time customer's. */
export function walletPath(row) {
  return row.student_id
    ? `/students/${row.student_id}/financial`
    : `/one-time-customers/${row.client_profile_id}/financial`;
}

/** Filters the overview rows by name and by the chosen filter; keeps the server's order. */
export function filterOverviewRows(rows = [], { search = '', filter = 'all' } = {}) {
  const term = search.trim().toLowerCase();
  return (rows || []).filter((row) => {
    if (term && !String(row.name || '').toLowerCase().includes(term)) return false;
    if (filter === 'receivable') return row.balance < 0;
    if (filter === 'unmarked') return row.unmarked_count > 0;
    return true;
  });
}
