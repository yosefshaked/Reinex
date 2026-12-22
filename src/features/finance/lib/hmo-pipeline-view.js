/**
 * The HMO pipeline month as rows to show (stage 7 S7). Pure: it only groups and words what
 * `GET /api/billing?view=hmo_month` returned (api/_shared/hmo-pipeline.js). It never decides a stage
 * or an amount.
 */
import { DAY_OPTIONS } from '../../../lib/day-of-week.js';
import { formatCurrency, toShekel } from '../../../lib/currency.js';
import { localDateKey, weekdayOfDateKey } from '../../../lib/local-time.js';
import { formatDayMonth } from './pay-summary.js';
import { describeParticipantStatus } from './wallet-statement.js';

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

/** The slot part of the authorization cell: "3/12", "—" for a rejected or closed line with a reference, or "". */
export function describeAuthorizationSlot(line) {
  const slot = line?.slot && line?.authorized_lessons ? `${line.slot}/${line.authorized_lessons}` : '';
  // A rejected or closed line has no slot: the authorization is shown with a dash in its place.
  if (line?.authorization_reference && !slot && ['rejected', 'closed'].includes(line?.stage)) return '—';
  return slot;
}

/** "#88231 · 3/12", "#88231" or "—". */
export function describeAuthorization(line) {
  const reference = line?.authorization_reference ? `#${line.authorization_reference}` : '';
  return [reference, describeAuthorizationSlot(line)].filter(Boolean).join(' · ') || '—';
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
    case 'missing_identity_number': return 'חסר מספר זהות.';
    case 'not_attended': return 'השיעור כבר לא מסומן כ"נוכח".';
    default: return '';
  }
}

/** When and by whom the change behind an anomaly was made: " (05.02, מיכל)", " (05.02)" or "". */
function describeChange(anomaly) {
  const parts = [shortDate(anomaly?.changed_at), anomaly?.changed_by_name].filter(Boolean);
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

/** The sentence under a row: why it cannot be submitted, or what changed after its submission, when and by whom. */
export function describeLineNote(line) {
  if (line?.anomaly) {
    const submittedOn = line.submission?.submitted_at ? ` ב-${shortDate(line.submission.submitted_at)}` : '';
    const change = describeChange(line.anomaly);
    switch (line.anomaly.reason) {
      case 'status_changed':
        return `הוגש${submittedOn}, ואחר כך סומן "${describeParticipantStatus(line.anomaly.participant_status) || 'ללא נוכחות'}"${change}. יש לעדכן את הקופה.`;
      case 'date_changed':
        return `השיעור הוגש לתאריך ${formatDayMonth(line.anomaly.submitted_date)} והועבר אחר כך ל-${formatDayMonth(line.anomaly.lesson_date)}${change}. יש לעדכן את הקופה.`;
      case 'amount_changed':
        return `הוגש${submittedOn}, ומאז השתנה הסכום שהקופה משלמת על השיעור${change}. יש לבדוק מול הקופה.`;
      case 'coverage_changed':
        return `הוגש${submittedOn}, ומאז השיעור כבר לא מכוסה באישור${change}. יש לבדוק מול הקופה.`;
      default:
        return `הוגש${submittedOn} על אישור אחר מזה שחל עליו היום${change}. יש לבדוק מול הקופה.`;
    }
  }
  if (line?.stage === 'exception') return (line.reasons || []).map((reason) => describeReason(reason, line)).filter(Boolean).join(' ');
  return '';
}

const byTime = (left, right) => `${left.datetime_start || ''}`.localeCompare(`${right.datetime_start || ''}`);
const byName = (left, right) => `${left.client_name || ''}`.localeCompare(`${right.client_name || ''}`, 'he');
const weekdayOrder = (line) => DAY_OPTIONS.find((option) => option.jsDay === weekdayOfDateKey(line.lesson_date))?.order || 0;

/**
 * The lines in one flat list, in the order the grouping asks: by student (name, then date), by date,
 * or by weekday (then date). Every row keeps its lesson date.
 */
export function sortLines(lines = [], grouping = 'student') {
  const list = [...(lines || [])];
  if (grouping === 'date') return list.sort((left, right) => byTime(left, right) || byName(left, right));
  if (grouping === 'weekday') return list.sort((left, right) => weekdayOrder(left) - weekdayOrder(right) || byTime(left, right) || byName(left, right));
  return list.sort((left, right) => byName(left, right) || `${left.client_profile_id || ''}`.localeCompare(`${right.client_profile_id || ''}`) || byTime(left, right));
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
    if (totals.exceptions) parts.push(`${totals.exceptions} ${totals.exceptions === 1 ? 'חריג' : 'חריגים'}`);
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
 * 'close_with_gap' when the month can also be closed with its gap. `lead` ("הצעד הבא:") is shown in bold
 * before the text, when there is a step to take.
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
      return { lead: 'הצעד הבא:', text: `לסמן ביומן ${plural(next.count, 'שיעור אחד שעבר', 'שיעורים שעברו')}.${exceptions}`, action: 'show_attention', label: 'הצגת השיעורים' };
    case 'submit_ready':
      return {
        lead: 'הצעד הבא:', text: `לסמן ${plural(next.count, 'שורה אחת', 'שורות')} כהוגשו (${formatCurrency(next.amount || 0)}).${exceptions}`,
        action: 'submit',
        label: `סימון ${next.count} כהוגשו`,
      };
    case 'handle_rejections':
      return {
        lead: 'הצעד הבא:', text: `לטפל ב${plural(next.count, 'שורה שנדחתה', 'שורות שנדחו')}: להגיש מחדש או לסגור.${exceptions}`,
        action: 'show_rejected',
        label: 'הצגת השורות שנדחו',
      };
    case 'record_payment':
      return { lead: 'הצעד הבא:', text: `לרשום את התשלום מ${fund} כשהוא מגיע (צפוי ${formatCurrency(next.amount || 0)}).${exceptions}`, action: 'payment', label: 'רישום תשלום' };
    case 'payment_gap':
      return {
        text: `חסרים ${formatCurrency(next.amount || 0)}. אפשר לרשום תשלום נוסף, או לסגור את החודש עם הפרש.${exceptions}`,
        action: 'payment',
        label: 'רישום תשלום',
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

/** "12.01": the day of a moment in the organisation's zone. */
function shortDate(value) {
  const day = value ? localDateKey(value) : '';
  return day ? formatDayMonth(day) : '';
}

/** What the client pays for a rejected or closed line: "השתתפות עצמית ₪45" or "חיוב מלא ₪180". */
export function describeRejectionCharge(line) {
  const full = line?.rejection?.client_charge === 'full';
  return `${full ? 'חיוב מלא' : 'השתתפות עצמית'} ${formatCurrency(line?.client_amount || 0)}`;
}

const by = (name) => (name ? ` (${name})` : '');

/**
 * The sentence under a rejected or closed line, with who did it:
 * "נדחה ב-12.01 (מיכל): "חסר מספר הפניה". הלקוח משלם השתתפות עצמית ₪45" or
 * "נדחה "קנס", נסגר ב-15.01 (מיכל). הלקוח משלם השתתפות עצמית ₪45."
 */
export function describeRejection(line) {
  const rejection = line?.rejection;
  if (!rejection) return '';
  if (line.stage === 'closed') {
    const reason = rejection.reason ? ` "${rejection.reason}"` : '';
    const closedOn = rejection.resolved_at ? ` ב-${shortDate(rejection.resolved_at)}` : '';
    const note = rejection.resolution_note ? `: "${rejection.resolution_note}"` : '';
    return `נדחה${reason}, נסגר${closedOn}${by(rejection.resolved_by_name)}${note}. הלקוח משלם ${describeRejectionCharge(line)}.`;
  }
  const reason = rejection.reason ? `: "${rejection.reason}"` : '';
  return `נדחה ב-${shortDate(rejection.rejected_at)}${by(rejection.rejected_by_name)}${reason}. הלקוח משלם ${describeRejectionCharge(line)}`;
}

/**
 * The hint under the lines while they are filtered on what needs attention: where the submitted
 * lines are, and what comes after submitting. '' when there is nothing to say.
 */
export function describeTableHint(month, filter) {
  if (filter !== 'attention') return '';
  const submitted = month?.totals?.submitted?.count || 0;
  const parts = [];
  if (submitted > 0) parts.push(`השורות שהוגשו ב"הוגש · ${submitted}".`);
  if (month?.progress?.next?.action === 'submit_ready') parts.push('אחרי ההגשה, הצעד הבא יהיה רישום התשלום מהקופה.');
  return parts.join(' ');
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
