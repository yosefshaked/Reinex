// The accountant's Excel file (src/features/finance/lib/payroll-export.js) and the shared Excel writer
// (src/lib/excel-download.js): the file is written with exceljs and read back, as the accountant opens it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import ExcelJS from 'exceljs';

import { buildClaimSheets } from '../src/features/finance/lib/hmo-pipeline-view.js';
import { PAYROLL_DISCLAIMER, buildPayrollSheets } from '../src/features/finance/lib/payroll-export.js';
import { fillWorkbook } from '../src/lib/excel-download.js';
import { utcDateKey } from '../src/lib/local-time.js';

async function writeAndRead(sheets) {
  const buffer = await fillWorkbook(new ExcelJS.Workbook(), sheets).xlsx.writeBuffer();
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return workbook;
}

/** The rows of a sheet as objects by header, the header row left out. */
function readRows(sheet) {
  const headers = sheet.getRow(1).values;
  const rows = [];
  sheet.eachRow((row, index) => {
    if (index === 1) return;
    rows.push(Object.fromEntries(headers.map((header, column) => [header, row.getCell(column || 1).value]).slice(1)));
  });
  return rows;
}

const EMPTY = {
  is_active: true, lesson_amount: 0, lesson_count: 0, lesson_minutes: 0, attendance_amount: 0, attendance_minutes: 0,
  monthly_salary_amount: 0, paid_leave_amount: 0, correction_amount: 0, total_amount: 0, worked_day_count: 0,
  unmarked_lesson_count: 0, missing_rate_lesson_count: 0, half_leave_without_hours_count: 0,
  leave_breakdown: { paid_days: 0, salary_covered_days: 0, unpaid_days: 0 }, corrections: [],
  details: { lessons: [], attendance: [], leave: [] },
};

const SHIRA = {
  ...EMPTY,
  employee_id: 'shira', employee_name: 'שירה לוי', employee_number: '0042', is_active: false,
  lesson_amount: 15000, lesson_count: 3, lesson_minutes: 135, attendance_amount: 7501, attendance_minutes: 100,
  paid_leave_amount: 20000, correction_amount: -5000, total_amount: 37501, worked_day_count: 3,
  unmarked_lesson_count: 1, missing_rate_lesson_count: 1,
  leave_breakdown: { paid_days: 1, salary_covered_days: 0, unpaid_days: 1 },
  corrections: [{ id: 'c1', effective_date: '2026-12-20', correction_type: 'deduction', amount: -5000, notes: '=1+1' }],
  details: {
    lessons: [
      { lesson_date: '2026-12-01', start_time: '16:00', service_name: 'רכיבה', duration_minutes: 45, rate_used: 10000, pay_basis: 'lesson_hourly', payout_amount: 7500, participant_states: { attended: 1 } },
      { lesson_date: '2026-12-02', start_time: '16:00', service_name: 'רכיבה', duration_minutes: 45, rate_used: 10000, pay_basis: 'lesson_hourly', payout_amount: 7500, unmarked: true, participant_states: { unmarked: 1 } },
      { lesson_date: '2026-12-03', start_time: '16:00', service_name: 'קבוצה', duration_minutes: 45, rate_used: null, payout_amount: 0, missing_rate: true, participant_states: { attended: 1 } },
    ],
    // 50 minutes at ₪45 an hour is 3750.33 agorot a day: two days are 7500, the month is 7501.
    attendance: [
      { attendance_date: '2026-12-06', other_minutes: 50, rate_used: 4500, amount: 3750 },
      { attendance_date: '2026-12-07', other_minutes: 50, rate_used: 4500, amount: 3750 },
      { attendance_date: '2026-12-08', other_minutes: 0, rate_used: 4500, amount: 0 },
    ],
    leave: [
      { leave_date: '2026-12-10', leave_type: 'employee_paid', day_portion: 'full_day', pay_fraction: 1, amount: 20000 },
      { leave_date: '2026-12-11', leave_type: 'unpaid', day_portion: 'full_day', pay_fraction: 0, amount: 0 },
    ],
  },
};
const YOSEF = { ...EMPTY, employee_id: 'yosef', employee_name: 'יוסף כהן', employee_number: '6d0b7b34-93b7-4c61-9b7c-0a3c8a1d5b11', monthly_salary_amount: 800000, total_amount: 800000 };
const IDLE = { ...EMPTY, employee_id: 'idle', employee_name: 'בלי פעילות', employee_number: '7' };

const sheetsOf = (employees) => buildPayrollSheets({ employees }, { orgName: 'חוות אורן', monthLabel: 'דצמבר 2026' });

test('one row per employee who has something in the month, in shekels, with a total row', async () => {
  const workbook = await writeAndRead(sheetsOf([SHIRA, YOSEF, IDLE]));
  const rows = readRows(workbook.getWorksheet('סיכום'));
  assert.deepEqual(rows.slice(0, 3).map((row) => row['שם']), ['שירה לוי', 'יוסף כהן', 'סה"כ']);
  const [shira, yosef, total] = rows;
  assert.equal(shira['מספר עובד'], '0042', 'a leading zero stays');
  assert.equal(yosef['מספר עובד'], null, 'an account id is not an employee number');
  assert.equal(shira['ימי עבודה'], 3);
  assert.equal(shira['שעות מפגשים'], 2.25);
  assert.equal(shira['שעות עבודה'], 1.67);
  assert.equal(shira['ימי חופשה ללא תשלום'], 1);
  assert.equal(shira['בונוסים וניכויים'], -50);
  assert.equal(shira['סה"כ ברוטו'], 375.01);
  assert.equal(total['סה"כ ברוטו'], 8375.01);
  assert.match(shira['לבדיקה'], /חסר תעריף: 1 מפגש, לא בסכום · נוכחות לא סומנה: 1 מפגש, חושב כהגעה · עובד מושבת/);
});

test('the lines of an employee add up to the employee total, to the agora', async () => {
  const workbook = await writeAndRead(sheetsOf([SHIRA, YOSEF, IDLE]));
  const lines = readRows(workbook.getWorksheet('פירוט'));
  const ofShira = lines.filter((row) => row['שם'] === 'שירה לוי');
  assert.equal(Math.round(ofShira.reduce((sum, row) => sum + row['סכום'], 0) * 100), 37501);
  assert.equal(ofShira.find((row) => row['סוג'] === 'עיגול')['סכום'], 0.01);
  assert.equal(ofShira.filter((row) => row['סוג'] === 'שעות עבודה').length, 2, 'a day with no office minutes is not a line');
  assert.ok(ofShira[0]['תאריך'] instanceof Date);
  assert.equal(utcDateKey(ofShira[0]['תאריך']), '2026-12-01');
  assert.equal(ofShira.find((row) => row['פירוט']?.startsWith('קבוצה'))['הערה'], 'חסר תעריף, לא בסכום');
  assert.equal(ofShira.find((row) => row['סוג'] === 'ניכוי')['הערה'], '=1+1', 'typed text is text, never a formula');
  assert.equal(lines.at(-1)['סכום'], 8375.01);
});

test('work hours without an hourly rate are a point to settle, unless a monthly salary covers them', () => {
  const hours = { attendance_minutes: 120, worked_day_count: 1, details: { lessons: [], leave: [], attendance: [{ attendance_date: '2026-12-07', other_minutes: 120, rate_used: null, amount: 0 }] } };
  const [summary] = buildPayrollSheets({ employees: [
    { ...EMPTY, ...hours, employee_id: 'a', employee_name: 'א' },
    { ...EMPTY, ...hours, employee_id: 'b', employee_name: 'ב', monthly_salary_amount: 500000, total_amount: 500000 },
  ] });
  assert.deepEqual(summary.rows.slice(0, 2).map((row) => row.open_points), ['אין תעריף שעתי: 2:00 שעות עבודה, לא בסכום', '']);
});

test('the file says what it leaves out and carries the disclaimer', async () => {
  const workbook = await writeAndRead(sheetsOf([YOSEF]));
  const text = [];
  workbook.getWorksheet('סיכום').eachRow((row) => text.push(String(row.getCell(1).value ?? '')));
  assert.ok(text.includes('חוות אורן · דצמבר 2026'));
  assert.ok(text.some((line) => line.startsWith('לא כלול בקובץ: דמי מחלה')));
  assert.ok(text.includes(PAYROLL_DISCLAIMER));
});

test('the claims file of a fund has full dates, amounts as numbers and a total', async () => {
  const row = (amount) => ({ 'שם': 'נועה', 'ת.ז.': '012', 'תאריך': '2026-12-05', 'שירות': 'רכיבה', 'מדריך': 'יוסי', 'מספר אישור': '55', 'סכום': amount, 'מצב': 'מוכן' });
  const workbook = await writeAndRead(buildClaimSheets([row(155.1), row(155.2)]));
  const [first, , total] = readRows(workbook.getWorksheet('הגשה'));
  assert.equal(utcDateKey(first['תאריך']), '2026-12-05');
  assert.equal(first['ת.ז.'], '012');
  assert.equal(total['סכום'], 310.3);
});
