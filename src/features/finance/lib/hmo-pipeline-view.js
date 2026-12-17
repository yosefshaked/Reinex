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
  rejected: 'נדחה',
  closed: 'נסגר ללא הגשה',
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
  if (['exception', 'unmarked', 'rejected'].includes(line?.stage)) return 'warning';
  if (line?.stage === 'closed') return 'muted';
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
    case 'not_attended': return 'השיעור כבר לא מסומן כ"נוכח".';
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
    case 'closed_with_gap': return { tone: 'ok', label: `נסגר עם הפרש ${formatCurrency(payment.closure?.gap_amount ?? payment.gap)}`, sums };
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

const plural = (count, one, many) => (count === 1 ? one : `${count} ${many}`);

/** The tone and text of a fund in the funds rail: its state and what comes next. */
export function describeRailStatus(fund) {
  const next = fund?.progress?.next || {};
  const payment = fund?.payment || {};
  switch (next.action) {
    case 'mark_unmarked': return { tone: 'action', text: `הבא: ${plural(next.count, 'שיעור אחד לא סומן', 'שיעורים לא סומנו')} ביומן` };
    case 'submit_ready': return { tone: 'action', text: `הבא: ${plural(next.count, 'שורה אחת מוכנה', 'מוכנות')} להגשה` };
    case 'handle_rejections': {
      const prefix = payment.status === 'partly_paid' ? 'שולם חלקית · ' : '';
      return { tone: 'action', text: `${prefix}${plural(next.count, 'שורה אחת נדחתה', 'נדחו')}, לא טופלו` };
    }
    case 'record_payment': return { tone: 'waiting', text: 'הוגש · ממתין לתשלום' };
    case 'payment_gap': return { tone: 'action', text: `שולם חלקית · חסר ${formatCurrency(next.amount || 0)}` };
    case 'done':
      return { tone: 'done', text: payment.status === 'closed_with_gap' ? 'נסגר עם הפרש ✓' : (payment.status === 'paid' ? 'שולם במלואו ✓' : 'אין מה להגיש ✓') };
    default: return { tone: 'waiting', text: '' };
  }
}

export const STEP_TITLES = { prepare: 'הכנה', submit: 'הגשה', payment: 'תשלום', closed: 'סגור' };

/** The line under each of the four steps at the top of a fund's month. */
export function describeStepDetail(key, month) {
  const totals = month?.totals || {};
  const payment = month?.payment || {};
  if (key === 'prepare') {
    return totals.unmarked > 0 ? `${plural(totals.unmarked, 'שיעור אחד לא סומן', 'שיעורים לא סומנו')}` : 'כל השיעורים סומנו';
  }
  if (key === 'submit') {
    const parts = [`${totals.submitted?.count || 0} הוגשו`];
    if (totals.ready?.count) parts.push(plural(totals.ready.count, 'אחת מוכנה', 'מוכנות'));
    if (totals.exceptions) parts.push(plural(totals.exceptions, 'חריג אחד', 'חריגים'));
    return parts.join(' · ');
  }
  if (key === 'payment') {
    if (payment.status === 'nothing_submitted') return 'אין סכום צפוי';
    if (payment.status === 'not_paid') return `צפוי ${formatCurrency(payment.expected)} · לא התקבל`;
    if (payment.status === 'paid') return `התקבל ${formatCurrency(payment.received)}`;
    const rejected = totals.rejected?.count ? ` · ${plural(totals.rejected.count, 'נדחתה אחת', 'נדחו')}` : '';
    return `התקבל ${formatCurrency(payment.received)} מתוך ${formatCurrency(payment.expected)}${rejected}`;
  }
  if (payment.status === 'closed_with_gap') return `נסגר עם הפרש ${formatCurrency(payment.closure?.gap_amount || 0)}`;
  if (month?.progress?.next?.action === 'done') return 'החודש סגור';
  return 'אחרי תשלום מלא, או סגירה עם הפרש';
}

function firstExceptionReason(lines) {
  const line = (lines || []).find((candidate) => candidate.stage === 'exception');
  return line ? describeReason(line.reasons?.[0], line).replace(/\.$/, '') : '';
}

/**
 * The next step of a fund's month: one sentence and the one action it leads to (`action` is
 * 'submit', 'show_attention', 'show_rejected', 'payment', or null). `secondary` is
 * 'close_with_gap' when the month can also be closed with its gap.
 */
export function describeNextStep(month) {
  const next = month?.progress?.next;
  if (!next) return null;
  const fund = month?.provider?.name || 'הקופה';
  const exceptions = next.exceptions > 0
    ? ` ${plural(next.exceptions, 'חריג אחד מחכה', 'חריגים מחכים')} לטיפול${next.exceptions === 1 && firstExceptionReason(month.lines) ? `: ${firstExceptionReason(month.lines)}` : ''}.`
    : '';
  switch (next.action) {
    case 'mark_unmarked':
      return { text: `הצעד הבא: לסמן ביומן ${plural(next.count, 'שיעור אחד שעבר', 'שיעורים שעברו')}.${exceptions}`, action: 'show_attention', label: 'הצגת השיעורים' };
    case 'submit_ready':
      return {
        text: `הצעד הבא: לסמן ${plural(next.count, 'שורה אחת', 'שורות')} כהוגשו (${formatCurrency(next.amount || 0)}).${exceptions}`,
        action: 'submit',
        label: `סימון ${next.count} כהוגשו`,
      };
    case 'handle_rejections':
      return {
        text: `הצעד הבא: לטפל ב${plural(next.count, 'שורה שנדחתה', 'שורות שנדחו')}: להגיש מחדש או לסגור.${exceptions}`,
        action: 'show_rejected',
        label: 'הצגת השורות שנדחו',
      };
    case 'record_payment':
      return { text: `הצעד הבא: לרשום את התשלום מ${fund} כשהוא מגיע (צפוי ${formatCurrency(next.amount || 0)}).${exceptions}`, action: 'payment', label: `התקבל מ${fund}` };
    case 'payment_gap':
      return {
        text: `חסרים ${formatCurrency(next.amount || 0)}. אפשר לרשום תשלום נוסף, או לסגור את החודש עם הפרש.${exceptions}`,
        action: 'payment',
        label: `התקבל מ${fund}`,
        secondary: next.can_close_with_gap ? 'close_with_gap' : null,
      };
    default:
      return { text: `החודש סגור.${exceptions}`, action: null, label: '' };
  }
}

export const LINE_FILTERS = [
  { value: 'attention', label: 'דורש טיפול' },
  { value: 'submitted', label: 'הוגש' },
  { value: 'all', label: 'הכול' },
];

/** Lines the office has to act on: ready, exception, unmarked, rejected, or changed after submission. */
export function needsAttention(line) {
  return ['ready', 'exception', 'unmarked', 'rejected'].includes(line?.stage) || Boolean(line?.anomaly);
}

export function filterLines(lines = [], filter = 'attention') {
  if (filter === 'submitted') return (lines || []).filter((line) => line.stage === 'submitted');
  if (filter === 'rejected') return (lines || []).filter((line) => line.stage === 'rejected');
  if (filter === 'attention') return (lines || []).filter(needsAttention);
  return lines || [];
}

export function filterCounts(lines = []) {
  return {
    attention: filterLines(lines, 'attention').length,
    submitted: filterLines(lines, 'submitted').length,
    all: (lines || []).length,
  };
}

/** The filter a month opens on: what needs attention, or everything when nothing does. */
export function defaultFilter(lines = []) {
  return filterLines(lines, 'attention').length > 0 ? 'attention' : 'all';
}

function shortDate(value) {
  return value ? formatDayMonth(`${value}`.slice(0, 10)) : '';
}

/** What the client pays for a rejected or closed line: "השתתפות עצמית ₪45" or "חיוב מלא ₪180". */
export function describeRejectionCharge(line) {
  const full = line?.rejection?.client_charge === 'full';
  return `${full ? 'חיוב מלא' : 'השתתפות עצמית'} ${formatCurrency(line?.client_amount || 0)}`;
}

/** The sentence under a rejected or closed line. */
export function describeRejection(line) {
  const rejection = line?.rejection;
  if (!rejection) return '';
  const reason = rejection.reason ? `: "${rejection.reason}"` : '';
  if (line.stage === 'closed') {
    const closedOn = rejection.resolution_note ? ` ("${rejection.resolution_note}")` : '';
    return `נדחה${reason}. נסגר ללא הגשה${closedOn}. הלקוח משלם ${describeRejectionCharge(line)}.`;
  }
  return `נדחה ב-${shortDate(rejection.rejected_at)}${reason}. הלקוח משלם ${describeRejectionCharge(line)}`;
}

const OPENS_LATER = new Set(['quota_used', 'not_yet_valid', 'expired', 'authorization_inactive']);

/** Why a rejected line cannot be submitted again now; '' when it can. */
export function describeResubmitBlock(line) {
  const reasons = line?.stage === 'rejected' ? line.reasons || [] : [];
  if (reasons.length === 0) return '';
  const words = reasons.map((reason) => {
    if (reason === 'quota_used') {
      const reference = line.authorization_reference ? ` #${line.authorization_reference}` : '';
      const quota = line.authorized_lessons ? ` (${line.authorized_lessons}/${line.authorized_lessons})` : '';
      return `האישור${reference} נוצל במלואו${quota}.`;
    }
    return describeReason(reason, line);
  }).filter(Boolean).join(' ');
  const later = reasons.some((reason) => OPENS_LATER.has(reason))
    ? ' אם הקופה תגדיל את המכסה או תוציא אישור חדש לתאריך, השורה תיפתח להגשה.'
    : '';
  return `אי אפשר להגיש מחדש: ${words}${later}`;
}

/** "סגירת החודש עם הפרש: אחרי טיפול ב-2 השורות שנדחו", or '' when it does not apply. */
export function describeCloseGapWait(month) {
  const payment = month?.payment || {};
  const open = month?.totals?.rejected?.count || 0;
  if (payment.closure || payment.status !== 'partly_paid' || open === 0) return '';
  return `סגירת החודש עם הפרש: אחרי טיפול ב${open === 1 ? 'שורה שנדחתה' : `-${open} השורות שנדחו`}`;
}
