/**
 * The HMO pipeline screen's wording and grouping (stage 7 S7): src/features/finance/lib/hmo-pipeline-view.js.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { formatCurrency } from '../src/lib/currency.js';

import {
  describeAuthorization,
  describeLineNote,
  describePayment,
  describeStage,
  exportRows,
  groupLines,
  maskIdentityNumber,
  paymentAfter,
  readyLineIds,
  stageTone,
} from '../src/features/finance/lib/hmo-pipeline-view.js';

function line(id, overrides = {}) {
  return {
    lesson_participant_id: id, lesson_instance_id: `li-${id}`, client_profile_id: 'cp-1', client_name: 'נועה לוי',
    identity_number: '012344521', lesson_date: '2027-01-05', datetime_start: '2027-01-05T08:00:00Z',
    service_name: 'רכיבה טיפולית', instructor_name: 'יוסי מזרחי', stage: 'ready', reasons: [], anomaly: null,
    claim_amount: 28000, authorization_reference: '88231', authorized_lessons: 12, slot: 3, submission: null,
    ...overrides,
  };
}

test('the identity number is masked on screen and whole in the export', () => {
  assert.equal(maskIdentityNumber('012344521'), '0••••4521');
  assert.equal(maskIdentityNumber(''), '');
  const [row] = exportRows([line('a')]);
  assert.equal(row['ת.ז.'], '012344521');
  assert.equal(row['סכום'], 280);
  assert.equal(row['מספר אישור'], '88231');
});

test('the export holds the ready and submitted lines only', () => {
  const rows = exportRows([line('a'), line('b', { stage: 'submitted' }), line('c', { stage: 'exception' }), line('d', { stage: 'unmarked' })]);
  assert.deepEqual(rows.map((row) => row['מצב']), ['מוכן', 'הוגש']);
});

test('the authorization column: number and slot, the number alone, or a dash', () => {
  assert.equal(describeAuthorization(line('a')), '#88231 · 3/12');
  assert.equal(describeAuthorization(line('a', { slot: null })), '#88231');
  assert.equal(describeAuthorization(line('a', { slot: null, authorization_reference: null })), '—');
});

test('stages, tones and notes', () => {
  assert.equal(describeStage(line('a')), 'מוכן');
  assert.equal(stageTone(line('a')), 'ok');
  const quota = line('b', { stage: 'exception', reasons: ['quota_used', 'missing_identity_number'] });
  assert.equal(stageTone(quota), 'warning');
  assert.equal(describeLineNote(quota), 'האישור נוצל במלואו (12/12). חסר מספר תעודת זהות.');
  const changed = line('c', {
    stage: 'submitted', anomaly: { reason: 'status_changed', participant_status: 'no_show' },
    submission: { id: 's', submitted_at: '2027-02-02T08:00:00Z' },
  });
  assert.equal(describeStage(changed), 'הוגש · השתנה');
  assert.equal(stageTone(changed), 'alert');
  assert.equal(describeLineNote(changed), 'הוגש ב-02.02, ואחר כך סומן "היעדרות". יש לעדכן את הקופה.');
  assert.equal(describeLineNote(line('d', { stage: 'unmarked' })), '');
});

test('grouping by student, date and weekday', () => {
  const lines = [
    line('a'),
    line('b', { lesson_date: '2027-01-12', datetime_start: '2027-01-12T08:00:00Z', stage: 'unmarked' }),
    line('c', { client_profile_id: 'cp-2', client_name: 'איתי שרון', identity_number: '', lesson_date: '2027-01-07', datetime_start: '2027-01-07T08:00:00Z' }),
  ];
  const byStudent = groupLines(lines, 'student');
  assert.deepEqual(byStudent.map((group) => group.title), ['נועה לוי', 'איתי שרון']);
  // An unmarked lesson is counted but not summed: it is not claimed until it is marked.
  assert.equal(byStudent[0].subtitle, `ת.ז. 0••••4521 · 2 שיעורים · ${formatCurrency(28000)}`);
  assert.equal(byStudent[1].subtitle, `שיעור אחד · ${formatCurrency(28000)}`);

  const byDate = groupLines(lines, 'date');
  assert.deepEqual(byDate.map((group) => group.key), ['2027-01-05', '2027-01-07', '2027-01-12']);

  // 5.1.2027 and 12.1.2027 are Tuesdays, 7.1.2027 a Thursday.
  const byWeekday = groupLines(lines, 'weekday');
  assert.deepEqual(byWeekday.map((group) => group.title), ['יום שלישי', 'יום חמישי']);
  assert.deepEqual(byWeekday[0].lines.map((item) => item.lesson_participant_id), ['a', 'b']);
});

test('the ready lines are the ones a bulk mark submits', () => {
  assert.deepEqual(readyLineIds([line('a'), line('b', { stage: 'submitted' }), line('c')]), ['a', 'c']);
});

test('the payment: before any submission nothing, then not paid, partly paid with the gap, paid', () => {
  assert.equal(describePayment({ status: 'nothing_submitted' }), null);
  assert.equal(describePayment(paymentAfter({ expected: 56000, received: 0 })).label, 'טרם שולם');
  const partly = describePayment(paymentAfter({ expected: 56000, received: 0 }, 28000));
  assert.equal(partly.tone, 'warning');
  assert.ok(partly.label.startsWith('שולם חלקית · חסרים '));
  assert.equal(paymentAfter({ expected: 56000, received: 28000 }, 28000).status, 'paid');
  assert.equal(paymentAfter({ expected: 0, received: 0 }).status, 'nothing_submitted');
});
