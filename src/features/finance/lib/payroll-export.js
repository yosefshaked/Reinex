/**
 * The month's pay as an Excel file for the accountant (PAY-J2 in docs/product/payroll.md): a sheet with
 * one row per employee and a sheet with every line behind it. Pure: it arranges what `GET /api/payroll`
 * with `details=1` returned. The lines of an employee add up to the employee's total.
 */
import { toShekel } from '../../../lib/currency.js';
import { roundTo2 } from '../../../lib/round.js';
import { HALF_LEAVE_NO_HOURS_LABEL, describeCorrectionKind, describeLessonState, formatLessonCount, formatMinutes } from './pay-summary.js';

export const PAYROLL_DISCLAIMER = 'החישובים מבוססים על כללי דיני העבודה כפי שהיו ידועים במועד העדכון האחרון של Reinex, ועל ההגדרות שקבע הארגון. הכללים והתעריפים משתנים מעת לעת, ו-Reinex אינה יועצת שכר או גורם מוסמך בתחום. יש לאמת את החישובים מול רואה החשבון או יועץ השכר של הארגון לפני תשלום השכר.';
const NOT_INCLUDED = 'לא כלול בקובץ: דמי מחלה, דמי חגים, הבראה, נסיעות, מס, פנסיה ושכר נטו.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PER_HOUR = 'לשעה';
const PER_LESSON = 'למפגש';

const agorot = (value) => Math.round(Number(value) || 0);
const hours = (minutes) => roundTo2((Number(minutes) || 0) / 60);

/** The employee's number in the farm; a card created from an account holds the account's id instead. */
function employeeNumber(pay) {
  const value = String(pay?.employee_number || '');
  return UUID.test(value) ? '' : value;
}

/** What the office should settle before paying, in words. */
function describeOpenPoints(pay) {
  const points = [];
  const missingRate = Number(pay.missing_rate_lesson_count) || 0;
  const unmarked = Number(pay.unmarked_lesson_count) || 0;
  const halfLeave = Number(pay.half_leave_without_hours_count) || 0;
  if (missingRate > 0) points.push(`חסר תעריף: ${formatLessonCount(missingRate)}, לא בסכום`);
  if (unmarked > 0) points.push(`נוכחות לא סומנה: ${formatLessonCount(unmarked)}, חושב כהגעה`);
  // Under a monthly salary the hours are already paid; without one they add nothing until a rate is set.
  const unpaidMinutes = agorot(pay.monthly_salary_amount) !== 0 ? 0 : (pay.details?.attendance || [])
    .filter((row) => !row.rate_used)
    .reduce((sum, row) => sum + (Number(row.other_minutes) || 0), 0);
  if (unpaidMinutes > 0) points.push(`אין תעריף שעתי: ${formatMinutes(unpaidMinutes)} שעות עבודה, לא בסכום`);
  if (halfLeave > 0) points.push(`${HALF_LEAVE_NO_HOURS_LABEL}: ${halfLeave}`);
  if (pay.is_active === false) points.push('עובד מושבת');
  return points.join(' · ');
}

const SUMMARY_COLUMNS = [
  { header: 'מספר עובד', key: 'number', width: 14 },
  { header: 'שם', key: 'name', width: 22 },
  { header: 'ימי עבודה', key: 'worked_days', type: 'number' },
  { header: 'מפגשים', key: 'lessons', type: 'number' },
  { header: 'שעות מפגשים', key: 'lesson_hours', type: 'number' },
  { header: 'שכר מפגשים', key: 'lesson_amount', type: 'money' },
  { header: 'שעות עבודה', key: 'office_hours', type: 'number' },
  { header: 'שכר שעות', key: 'office_amount', type: 'money' },
  { header: 'שכר חודשי', key: 'salary_amount', type: 'money' },
  { header: 'ימי חופשה בתשלום', key: 'paid_leave_days', type: 'number' },
  { header: 'שכר חופשה', key: 'leave_amount', type: 'money' },
  { header: 'ימי חופשה ללא תשלום', key: 'unpaid_leave_days', type: 'number' },
  { header: 'בונוסים וניכויים', key: 'correction_amount', type: 'money' },
  { header: 'סה"כ ברוטו', key: 'total', type: 'money' },
  { header: 'לבדיקה', key: 'open_points', width: 50 },
];

const DETAIL_COLUMNS = [
  { header: 'מספר עובד', key: 'number', width: 14 },
  { header: 'שם', key: 'name', width: 22 },
  { header: 'תאריך', key: 'date', type: 'date', width: 12 },
  { header: 'סוג', key: 'kind', width: 14 },
  { header: 'פירוט', key: 'description', width: 26 },
  { header: 'שעות', key: 'hours', type: 'number' },
  { header: 'תעריף', key: 'rate', type: 'money', width: 12 },
  { header: 'תעריף לפי', key: 'rate_unit', width: 12 },
  { header: 'סכום', key: 'amount', type: 'money', width: 14 },
  { header: 'הערה', key: 'note', width: 40 },
];

/** Whether the employee has anything in the month: an amount, work, leave or a point to settle. */
function hasMonth(pay) {
  const leave = pay.leave_breakdown || {};
  return agorot(pay.total_amount) !== 0
    || Number(pay.lesson_count) > 0
    || Number(pay.attendance_minutes) > 0
    || Number(leave.paid_days) > 0
    || Number(leave.salary_covered_days) > 0
    || Number(leave.unpaid_days) > 0
    || (pay.corrections || []).length > 0;
}

function summaryRow(pay) {
  const leave = pay.leave_breakdown || {};
  return {
    number: employeeNumber(pay),
    name: pay.employee_name || '',
    worked_days: Number(pay.worked_day_count) || 0,
    lessons: Number(pay.lesson_count) || 0,
    lesson_hours: hours(pay.lesson_minutes),
    lesson_amount: toShekel(agorot(pay.lesson_amount)),
    office_hours: hours(pay.attendance_minutes),
    office_amount: toShekel(agorot(pay.attendance_amount)),
    salary_amount: toShekel(agorot(pay.monthly_salary_amount)),
    paid_leave_days: roundTo2((Number(leave.paid_days) || 0) + (Number(leave.salary_covered_days) || 0)),
    leave_amount: toShekel(agorot(pay.paid_leave_amount)),
    unpaid_leave_days: Number(leave.unpaid_days) || 0,
    correction_amount: toShekel(agorot(pay.correction_amount)),
    total: toShekel(agorot(pay.total_amount)),
    open_points: describeOpenPoints(pay),
  };
}

function lessonNote(lesson) {
  if (lesson.missing_rate) return 'חסר תעריף, לא בסכום';
  const riders = lesson.service_payment_model === 'per_student' && Number(lesson.paid_participant_count) > 1
    ? `לפי ${lesson.paid_participant_count} משתתפים`
    : '';
  return [describeLessonState(lesson.participant_states), riders].filter(Boolean).join(' · ');
}

function leaveNote(day) {
  if (day.half_leave_without_hours) return `${HALF_LEAVE_NO_HOURS_LABEL}, חצי יום לא שולם`;
  return day.covered_by_salary && Number(day.pay_fraction) > 0 ? 'כלול במשכורת' : '';
}

/** Every line behind one employee's total, amounts in agorot. */
function payLines(pay) {
  const details = pay.details || {};
  const lines = [
    ...(details.lessons || []).map((lesson) => ({
      date: lesson.lesson_date,
      kind: 'מפגש',
      description: [lesson.service_name, lesson.start_time].filter(Boolean).join(' '),
      hours: hours(lesson.duration_minutes),
      rate: lesson.rate_used,
      rate_unit: lesson.pay_basis === 'lesson_hourly' ? PER_HOUR : PER_LESSON,
      amount: agorot(lesson.payout_amount),
      note: lessonNote(lesson),
    })),
    ...(details.attendance || []).filter((row) => Number(row.other_minutes) > 0).map((row) => ({
      date: row.attendance_date,
      kind: 'שעות עבודה',
      hours: hours(row.other_minutes),
      rate: row.rate_used,
      rate_unit: PER_HOUR,
      amount: agorot(row.amount),
      note: row.rate_used ? '' : 'אין תעריף שעתי',
    })),
    ...(details.leave || []).map((day) => ({
      date: day.leave_date,
      kind: 'חופשה',
      description: `${Number(day.pay_fraction) > 0 ? 'בתשלום' : 'ללא תשלום'}${day.day_portion && day.day_portion !== 'full_day' ? ', חצי יום' : ''}`,
      amount: agorot(day.amount),
      note: leaveNote(day),
    })),
    ...(pay.corrections || []).map((row) => ({
      date: row.effective_date,
      kind: describeCorrectionKind(row.correction_type),
      amount: agorot(row.amount),
      note: row.notes || '',
    })),
  ].sort((left, right) => String(left.date).localeCompare(String(right.date)));
  if (agorot(pay.monthly_salary_amount) !== 0) {
    lines.unshift({ kind: 'שכר חודשי', amount: agorot(pay.monthly_salary_amount) });
  }
  // Hours are priced per day and the month is rounded once, so the days can differ from it by agorot.
  const rounding = agorot(pay.total_amount) - lines.reduce((sum, line) => sum + line.amount, 0);
  if (rounding !== 0) lines.push({ kind: 'עיגול', amount: rounding });
  return lines;
}

const sumOf = (rows, key) => roundTo2(rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0));

/** The two sheets of the file (see fillWorkbook in src/lib/excel-download.js). */
export function buildPayrollSheets(payroll, { orgName = '', monthLabel = '' } = {}) {
  const employees = (payroll?.employees || []).filter(hasMonth);
  const summary = employees.map(summaryRow);
  const details = employees.flatMap((pay) => payLines(pay).map((line) => ({
    ...line,
    number: employeeNumber(pay),
    name: pay.employee_name || '',
    rate: line.rate ? toShekel(line.rate) : null,
    rate_unit: line.rate ? line.rate_unit : '',
    amount: toShekel(line.amount),
  })));
  const summed = SUMMARY_COLUMNS.filter((column) => column.type).map(({ key }) => [key, sumOf(summary, key)]);
  return [
    {
      name: 'סיכום',
      columns: SUMMARY_COLUMNS,
      rows: summary,
      totalRow: { name: 'סה"כ', ...Object.fromEntries(summed) },
      notes: [[orgName, monthLabel].filter(Boolean).join(' · '), NOT_INCLUDED, PAYROLL_DISCLAIMER].filter(Boolean),
    },
    {
      name: 'פירוט',
      columns: DETAIL_COLUMNS,
      rows: details,
      totalRow: { name: 'סה"כ', amount: sumOf(details, 'amount') },
    },
  ];
}
