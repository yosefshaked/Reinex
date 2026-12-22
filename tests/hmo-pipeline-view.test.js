/**
 * The HMO pipeline screen's wording and grouping (stage 7 S7): src/features/finance/lib/hmo-pipeline-view.js.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { formatCurrency } from '../src/lib/currency.js';

import {
  defaultFilter,
  describeAuthorization,
  describeAuthorizationSlot,
  describeCloseGapWait,
  describeLineNote,
  describeNextStep,
  describeRailStatus,
  describeRejection,
  describeResubmitBlock,
  describeStepDetail,
  describeTableHint,
  filterCounts,
  filterLines,
  describePayment,
  describeStage,
  exportRows,
  paymentAfter,
  readyLineIds,
  sortLines,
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

test('the export has the whole identity number', () => {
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
  assert.equal(describeAuthorizationSlot(line('a')), '3/12', 'the cell copies the reference alone and shows the slot beside it');
  assert.equal(describeAuthorizationSlot(line('a', { slot: null })), '');
});

test('stages, tones and notes', () => {
  assert.equal(describeStage(line('a')), 'מוכן');
  assert.equal(stageTone(line('a')), 'ok');
  const quota = line('b', { stage: 'exception', reasons: ['quota_used', 'missing_identity_number'] });
  assert.equal(stageTone(quota), 'warning');
  assert.equal(describeLineNote(quota), 'האישור נוצל במלואו (12/12). חסר מספר זהות.');
  const changed = line('c', {
    stage: 'submitted', anomaly: { reason: 'status_changed', participant_status: 'no_show' },
    submission: { id: 's', submitted_at: '2027-02-02T08:00:00Z' },
  });
  assert.equal(describeStage(changed), 'הוגש · השתנה');
  assert.equal(stageTone(changed), 'alert');
  assert.equal(describeLineNote(changed), 'הוגש ב-02.02, ואחר כך סומן "היעדרות". יש לעדכן את הקופה.');
  assert.equal(describeLineNote(line('d', { stage: 'unmarked' })), '');
});

test('an anomaly says when and by whom it changed, in the organisation\'s days (S7e)', () => {
  const submission = { id: 's', submitted_at: '2027-02-01T22:30:00Z' };
  const absent = line('c', {
    stage: 'submitted', submission,
    anomaly: { reason: 'status_changed', participant_status: 'no_show', changed_at: '2027-02-05T10:00:00Z', changed_by_name: 'מיכל' },
  });
  assert.equal(describeLineNote(absent), 'הוגש ב-02.02, ואחר כך סומן "היעדרות" (05.02, מיכל). יש לעדכן את הקופה.', '22:30 UTC is the next day in Israel');
  const moved = line('m', {
    stage: 'submitted', submission, anomaly: { reason: 'date_changed', submitted_date: '2027-01-20', lesson_date: '2027-02-10', changed_at: '2027-02-06T10:00:00Z', changed_by_name: 'דנה' },
  });
  assert.equal(describeLineNote(moved), 'השיעור הוגש לתאריך 20.01 והועבר אחר כך ל-10.02 (06.02, דנה). יש לעדכן את הקופה.');
  const uncovered = line('u', { stage: 'submitted', submission, anomaly: { reason: 'coverage_changed', changed_at: null } });
  assert.equal(describeLineNote(uncovered), 'הוגש ב-02.02, ומאז השיעור כבר לא מכוסה באישור. יש לבדוק מול הקופה.');
  const amount = line('p', { stage: 'submitted', submission, anomaly: { reason: 'amount_changed', changed_at: '2027-02-10T09:00:00Z', changed_by_name: 'מיכל' } });
  assert.equal(describeLineNote(amount), 'הוגש ב-02.02, ומאז השתנה הסכום שהקופה משלמת על השיעור (10.02, מיכל). יש לבדוק מול הקופה.');
});

test('the lines in one list, ordered by student, date or weekday', () => {
  const lines = [
    line('a'),
    line('b', { lesson_date: '2027-01-12', datetime_start: '2027-01-12T08:00:00Z', stage: 'unmarked' }),
    line('c', { client_profile_id: 'cp-2', client_name: 'איתי שרון', identity_number: '', lesson_date: '2027-01-07', datetime_start: '2027-01-07T08:00:00Z' }),
  ];
  const ids = (list) => list.map((item) => item.lesson_participant_id);
  assert.deepEqual(ids(sortLines(lines, 'student')), ['c', 'a', 'b'], 'by name, then date');
  assert.deepEqual(ids(sortLines(lines, 'date')), ['a', 'c', 'b']);
  // 5.1.2027 and 12.1.2027 are Tuesdays, 7.1.2027 a Thursday.
  assert.deepEqual(ids(sortLines(lines, 'weekday')), ['a', 'b', 'c']);
  assert.deepEqual(ids(lines), ['a', 'b', 'c'], 'the input is not reordered');
});

test('the hint under the lines that need attention', () => {
  const month = { totals: { submitted: { count: 39 } }, progress: { next: { action: 'submit_ready' } } };
  assert.equal(describeTableHint(month, 'attention'), 'השורות שהוגשו ב"הוגש · 39". אחרי ההגשה, הצעד הבא יהיה רישום התשלום מהקופה.');
  assert.equal(describeTableHint(month, 'all'), '');
  assert.equal(describeTableHint({ totals: { submitted: { count: 0 } }, progress: { next: { action: 'done' } } }, 'attention'), '');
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

const ils = (agorot) => formatCurrency(agorot);

test('the funds rail words each fund by its next action', () => {
  const fund = (next, payment = { status: 'not_paid' }) => ({ progress: { next }, payment });
  assert.deepEqual(describeRailStatus(fund({ action: 'submit_ready', count: 3 })), { tone: 'action', text: 'הבא: 3 מוכנות להגשה' });
  assert.deepEqual(describeRailStatus(fund({ action: 'handle_rejections', count: 2 }, { status: 'partly_paid' })), { tone: 'action', text: 'שולם חלקית · 2 נדחו, לא טופלו' });
  assert.deepEqual(describeRailStatus(fund({ action: 'record_payment', waiting: true })), { tone: 'waiting', text: 'הוגש · ממתין לתשלום' });
  assert.deepEqual(describeRailStatus(fund({ action: 'done' }, { status: 'paid' })), { tone: 'done', text: 'שולם במלואו ✓' });
  assert.equal(describeRailStatus(fund({ action: 'mark_unmarked', count: 1 })).text, 'הבא: שיעור אחד לא סומן ביומן');
});

test('the steps and the next step of a month', () => {
  const month = {
    provider: { name: 'כללית' },
    totals: { unmarked: 0, ready: { count: 3, amount: 84000 }, submitted: { count: 39 }, exceptions: 1, rejected: { count: 0 } },
    payment: { status: 'not_paid', expected: 1092000, received: 0 },
    progress: { next: { action: 'submit_ready', count: 3, amount: 84000, exceptions: 1 } },
    lines: [line('x', { stage: 'exception', reasons: ['missing_identity_number'] })],
  };
  assert.equal(describeStepDetail('prepare', month), 'כל השיעורים סומנו');
  assert.equal(describeStepDetail('submit', month), '39 הוגשו · 3 מוכנות · 1 חריג');
  assert.equal(describeStepDetail('payment', month), `צפוי ${ils(1092000)} · לא התקבל`);
  assert.equal(describeStepDetail('closed', month), 'אחרי תשלום מלא, או סגירה עם הפרש');
  assert.deepEqual(describeNextStep(month), {
    lead: 'הצעד הבא:',
    text: `לסמן 3 שורות כהוגשו (${ils(84000)}). חריג אחד מחכה לטיפול: חסר מספר זהות.`,
    action: 'submit',
    label: 'סימון 3 כהוגשו',
  });
  const gap = describeNextStep({ ...month, progress: { next: { action: 'payment_gap', amount: 28000, can_close_with_gap: true, exceptions: 0 } } });
  assert.equal(gap.action, 'payment');
  assert.equal(gap.label, 'רישום תשלום');
  assert.equal(gap.secondary, 'close_with_gap');
});

test('the filters: needs attention by default, everything when nothing needs it', () => {
  const lines = [
    line('r', { stage: 'ready' }),
    line('e', { stage: 'exception' }),
    line('s', { stage: 'submitted' }),
    line('a', { stage: 'submitted', anomaly: { reason: 'status_changed' } }),
    line('j', { stage: 'rejected' }),
    line('c', { stage: 'closed' }),
  ];
  assert.deepEqual(filterLines(lines, 'attention').map((item) => item.lesson_participant_id), ['r', 'e', 'a', 'j']);
  assert.deepEqual(filterCounts(lines), { attention: 4, submitted: 2, all: 6 });
  assert.deepEqual(filterLines(lines, 'rejected').map((item) => item.lesson_participant_id), ['j']);
  assert.equal(defaultFilter(lines), 'attention');
  assert.equal(defaultFilter([line('s', { stage: 'submitted' })]), 'all');
});

test('a rejected line: its note, what the client pays, and why it cannot be submitted again', () => {
  const rejected = line('j', {
    stage: 'rejected', reasons: ['quota_used'], authorization_reference: '90112', authorized_lessons: 12, client_amount: 18000,
    rejection: { rejected_at: '2027-01-12T08:00:00Z', reason: 'הוגש בטעות', client_charge: 'full' },
  });
  assert.equal(describeRejection(rejected), `נדחה ב-12.01: "הוגש בטעות". הלקוח משלם חיוב מלא ${ils(18000)}`);
  assert.equal(
    describeRejection({ ...rejected, rejection: { ...rejected.rejection, rejected_by_name: 'מיכל' } }),
    `נדחה ב-12.01 (מיכל): "הוגש בטעות". הלקוח משלם חיוב מלא ${ils(18000)}`,
  );
  assert.equal(describeAuthorization({ ...rejected, slot: null }), '#90112 · —', 'a rejected line has no slot');
  assert.equal(describeAuthorizationSlot({ ...rejected, slot: null }), '—');
  assert.equal(
    describeResubmitBlock(rejected),
    'אי אפשר להגיש מחדש: האישור #90112 נוצל במלואו (12/12). אם הקופה תגדיל את המכסה או תוציא אישור חדש לתאריך, השורה תיפתח להגשה.',
  );
  assert.equal(describeResubmitBlock({ ...rejected, reasons: [] }), '');
  const closed = {
    ...rejected, stage: 'closed', client_amount: 4500,
    rejection: { reason: 'קנס על איחור בהגשה', client_charge: 'copay', resolved_at: '2027-01-15T08:00:00Z', resolved_by_name: 'מיכל' },
  };
  assert.equal(describeRejection(closed), `נדחה "קנס על איחור בהגשה", נסגר ב-15.01 (מיכל). הלקוח משלם השתתפות עצמית ${ils(4500)}.`);
  assert.equal(
    describeCloseGapWait({ payment: { status: 'partly_paid' }, totals: { rejected: { count: 2 } } }),
    'סגירת החודש עם הפרש: אחרי טיפול ב-2 השורות שנדחו',
  );
  assert.equal(describeCloseGapWait({ payment: { status: 'partly_paid' }, totals: { rejected: { count: 0 } } }), '');
});
