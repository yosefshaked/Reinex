/**
 * The HMO pipeline month as rows to show (stage 7 S7). Pure: it only groups and words what
 * `GET /api/billing?view=hmo_month` returned (api/_shared/hmo-pipeline.js). It never decides a stage
 * or an amount.
 */
import { DAY_OPTIONS } from '../../../lib/day-of-week.js';
import { formatCurrency, toShekel } from '../../../lib/currency.js';
import { weekdayOfDateKey } from '../../../lib/local-time.js';
import { formatDayMonth } from './pay-summary.js';
import { describeParticipantStatus, formatLineDate } from './wallet-statement.js';

export const GROUPINGS = [
  { value: 'student', label: 'תלמיד' },
  { value: 'date', label: 'תאריך' },
  { value: 'weekday', label: 'יום בשבוע' },
];

const STAGE_LABELS = {
  ready: 'מוכן',
  submitted: 'הוגש',
  exception: 'חריג',
  unmarked: 'לא סומן',
};

const LESSON_COUNT = (count) => (count === 1 ? 'שיעור אחד' : `${count} שיעורים`);

/** "012344521" → "0••••4521": enough to tell two clients apart on screen. */
export function maskIdentityNumber(value) {
  const digits = `${value || ''}`.trim();
  if (digits.length < 6) return digits;
  return `${digits[0]}••••${digits.slice(-4)}`;
}

/** "#88231 · 3/12", "#88231" or "—". */
export function describeAuthorization(line) {
  const reference = line?.authorization_reference ? `#${line.authorization_reference}` : '';
  const slot = line?.slot && line?.authorized_lessons ? `${line.slot}/${line.authorized_lessons}` : '';
  return [reference, slot].filter(Boolean).join(' · ') || '—';
}

export function describeStage(line) {
  if (line?.stage === 'submitted' && line?.anomaly) return 'הוגש · השתנה';
  return STAGE_LABELS[line?.stage] || '';
}

/** The tone of the row: 'ok', 'warning' (exception or unmarked) or 'alert' (changed after submission). */
export function stageTone(line) {
  if (line?.anomaly) return 'alert';
  if (line?.stage === 'exception' || line?.stage === 'unmarked') return 'warning';
  return 'ok';
}

function describeReason(reason, line) {
  switch (reason) {
    case 'quota_used':
      return line?.authorized_lessons
        ? `האישור נוצל במלואו (${line.authorized_lessons}/${line.authorized_lessons}).`
        : 'האישור נוצל במלואו.';
    case 'not_yet_valid': return 'האישור עדיין לא בתוקף בתאריך השיעור.';
    case 'expired': return 'תוקף האישור הסתיים לפני השיעור.';
    case 'authorization_inactive': return 'אין אישור פעיל בתאריך השיעור.';
    case 'authorization_conflict': return 'שני אישורי קופה פעילים באותו תאריך.';
    case 'missing_authorization_reference': return 'חסר מספר אישור, והקופה דורשת אותו.';
    case 'missing_identity_number': return 'חסר מספר תעודת זהות.';
    default: return '';
  }
}

/** The sentence under a row: why it cannot be submitted, or what changed after its submission. */
export function describeLineNote(line) {
  if (line?.anomaly) {
    const submittedOn = line.submission?.submitted_at ? ` ב-${formatDayMonth(line.submission.submitted_at.slice(0, 10))}` : '';
    switch (line.anomaly.reason) {
      case 'status_changed':
        return `הוגש${submittedOn}, ואחר כך סומן "${describeParticipantStatus(line.anomaly.participant_status) || 'ללא נוכחות'}". יש לעדכן את הקופה.`;
      case 'coverage_changed':
        return `הוגש${submittedOn}, ומאז השיעור כבר לא מכוסה באישור. יש לבדוק מול הקופה.`;
      default:
        return `הוגש${submittedOn} על אישור אחר מזה שחל עליו היום. יש לבדוק מול הקופה.`;
    }
  }
  if (line?.stage === 'exception') return (line.reasons || []).map((reason) => describeReason(reason, line)).filter(Boolean).join(' ');
  return '';
}

function groupKeyOf(line, grouping) {
  if (grouping === 'date') return line.lesson_date || '';
  if (grouping === 'weekday') return String(weekdayOfDateKey(line.lesson_date));
  return line.client_profile_id || line.student_id || '';
}

function groupTitleOf(line, grouping) {
  if (grouping === 'date') return formatLineDate(line.lesson_date);
  if (grouping === 'weekday') return DAY_OPTIONS.find((option) => option.jsDay === weekdayOfDateKey(line.lesson_date))?.fullLabel || '';
  return line.client_name || 'ללא שם';
}

/**
 * The lines in groups, in the server's order inside each group. A group's subtitle names the
 * masked identity number (by student), the number of lessons and the amount to claim.
 */
export function groupLines(lines = [], grouping = 'student') {
  const groups = new Map();
  for (const line of lines || []) {
    const key = groupKeyOf(line, grouping);
    if (!groups.has(key)) groups.set(key, { key, title: groupTitleOf(line, grouping), lines: [], identity: line.identity_number || '' });
    groups.get(key).lines.push(line);
  }
  const list = [...groups.values()];
  if (grouping === 'date') list.sort((left, right) => left.key.localeCompare(right.key));
  if (grouping === 'weekday') {
    const order = (key) => DAY_OPTIONS.find((option) => String(option.jsDay) === key)?.order || 0;
    list.sort((left, right) => order(left.key) - order(right.key));
  }
  for (const group of list) {
    if (grouping !== 'student') {
      group.lines.sort((left, right) => `${left.datetime_start || ''}`.localeCompare(`${right.datetime_start || ''}`)
        || `${left.client_name || ''}`.localeCompare(`${right.client_name || ''}`, 'he'));
    }
    const amount = group.lines.reduce((total, line) => total + (line.stage === 'unmarked' ? 0 : line.claim_amount || 0), 0);
    group.subtitle = [
      grouping === 'student' && group.identity ? `ת.ז. ${maskIdentityNumber(group.identity)}` : '',
      LESSON_COUNT(group.lines.length),
      formatCurrency(amount),
    ].filter(Boolean).join(' · ');
  }
  return list;
}

/** The ready lines: the ones a bulk mark submits. */
export function readyLineIds(lines = []) {
  return (lines || []).filter((line) => line.stage === 'ready').map((line) => line.lesson_participant_id);
}

/** "₪1,120 הוגש · ₪560 התקבל" and the state of the month's payment, or null before any submission. */
export function describePayment(payment) {
  if (!payment || payment.status === 'nothing_submitted') return null;
  const sums = `הוגש ${formatCurrency(payment.expected)} · התקבל ${formatCurrency(payment.received)}`;
  switch (payment.status) {
    case 'paid': return { tone: 'ok', label: 'שולם במלואו', sums };
    case 'partly_paid': return { tone: 'warning', label: `שולם חלקית · חסרים ${formatCurrency(payment.gap)}`, sums };
    default: return { tone: 'warning', label: 'טרם שולם', sums };
  }
}

/**
 * The month's payment after `addedAgorot` more is received (the payment dialog's preview), by the
 * server's rule (api/_shared/hmo-pipeline.js): nothing received is not paid, the expected amount or
 * more is paid, anything between is partly paid.
 */
export function paymentAfter(payment, addedAgorot = 0) {
  const expected = payment?.expected || 0;
  const received = (payment?.received || 0) + (addedAgorot || 0);
  let status = 'nothing_submitted';
  if (expected > 0 || received > 0) {
    if (received <= 0) status = 'not_paid';
    else if (received >= expected) status = 'paid';
    else status = 'partly_paid';
  }
  return { expected, received, gap: expected - received, status };
}

/** The rows of the Excel export: the lines that can be submitted to the fund, with the full identity number. */
export function exportRows(lines = []) {
  return (lines || [])
    .filter((line) => line.stage === 'ready' || line.stage === 'submitted')
    .map((line) => ({
      'שם': line.client_name || '',
      'ת.ז.': line.identity_number || '',
      'תאריך': formatDayMonth(line.lesson_date),
      'שירות': line.service_name || '',
      'מדריך': line.instructor_name || '',
      'מספר אישור': line.authorization_reference || '',
      'סכום': toShekel(line.claim_amount || 0),
      'מצב': describeStage(line),
    }));
}
