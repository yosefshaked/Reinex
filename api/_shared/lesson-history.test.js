/* eslint-env node */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLessonHistoryEvents,
  collectLessonHistoryReferenceIds,
  LESSON_HISTORY_EVENT_LIMIT,
} from './lesson-history.js';

const LESSON_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_LESSON_ID = '66666666-6666-4666-8666-666666666666';
const YAEL = '22222222-2222-4222-8222-222222222222';
const ITAI = '33333333-3333-4333-8333-333333333333';
const NOA = '77777777-7777-4777-8777-777777777777';
const NOA_CLIENT = '88888888-8888-4888-8888-888888888888';
const ADMIN_USER = '44444444-4444-4444-8444-444444444444';

const PARTICIPANTS = [
  { id: YAEL, participant_status: 'scheduled', client_profile: { first_name: 'יעל', last_name: 'מזרחי' } },
  { id: ITAI, participant_status: 'scheduled', client_profile: { first_name: 'איתי', last_name: 'ברק' } },
];

const INSTANCE = {
  id: LESSON_ID,
  datetime_start: '2026-09-14T07:00:00.000Z',
  duration_minutes: 45,
  instructor_employee_id: 'emp-1',
  service_id: 'svc-1',
  status: 'scheduled',
  created_source: 'weekly_generation',
  created_at: '2026-09-01T06:00:00.000Z',
  created_by: ADMIN_USER,
};

const ACTOR_NAMES = { [ADMIN_USER]: 'דנה כהן' };

let rowSeq = 0;
function historyRow({ table, entityId, operation = 'update', before = null, after = null, at, requestId = null, system = null }) {
  rowSeq += 1;
  const changed = operation === 'update'
    ? Object.keys({ ...before, ...after }).filter((key) => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]))
    : Object.keys(after || before || {});
  return {
    id: `row-${String(rowSeq).padStart(4, '0')}`,
    entity_table: table,
    entity_id: entityId,
    operation,
    changed_fields: changed,
    old_values: before,
    new_values: after,
    changed_by: system ? null : ADMIN_USER,
    changed_by_system: system,
    request_id: requestId,
    changed_at: at ?? '2026-09-14T08:00:00.000Z',
  };
}

const participant = (entityId, options) => historyRow({ table: 'lesson_participants', entityId, ...options });
const lesson = (options) => historyRow({ table: 'lesson_instances', entityId: LESSON_ID, ...options });
const status = (value) => ({ participant_status: value, lesson_instance_id: LESSON_ID });

function build(extra = {}) {
  return buildLessonHistoryEvents({
    instance: INSTANCE,
    participants: PARTICIPANTS,
    actorNamesByUserId: ACTOR_NAMES,
    ...extra,
  });
}

function assertCleanText(event) {
  assert.doesNotMatch(event.text, /[a-z]+_[a-z]+|[0-9a-f]{8}-[0-9a-f]{4}/i, `raw code leaked into text: ${event.text}`);
  assert.doesNotMatch(event.text, /[„”]/, 'history text must use straight quotes');
}

test('a participant marked attended: attendance, the name, the status change and who did it', () => {
  const [event] = build({ historyRows: [participant(YAEL, { before: status('scheduled'), after: status('attended') })] })
    .filter((entry) => entry.type !== 'create');
  assert.equal(event.type, 'attendance');
  assert.equal(event.text, 'יעל מזרחי סומן/ה כנוכח/ת');
  assert.equal(event.participant_id, YAEL);
  assert.equal(event.participant_name, 'יעל מזרחי');
  assert.equal(event.actor, 'דנה כהן');
  assert.deepEqual(event.changes, [{ label: 'סטטוס השתתפות', before: 'מתוכנן', after: 'נכח/ה' }]);
  assertCleanText(event);
});

test('absences and a return to scheduled use the Hebrew labels and straight quotes', () => {
  const events = build({
    historyRows: [
      participant(YAEL, { before: status('scheduled'), after: status('no_show'), at: '2026-09-14T08:00:00.000Z' }),
      participant(ITAI, { before: status('scheduled'), after: status('cancelled_student'), at: '2026-09-14T08:01:00.000Z' }),
      participant(YAEL, { before: status('no_show'), after: status('scheduled'), at: '2026-09-14T08:02:00.000Z' }),
    ],
  }).filter((entry) => entry.type !== 'create');
  assert.deepEqual(events.map((entry) => [entry.type, entry.text]), [
    ['status', 'ההשתתפות של יעל מזרחי הוחזרה למצב מתוכנן'],
    ['absence', 'נרשם ביטול ע"י הלקוח עבור איתי ברק'],
    ['absence', 'יעל מזרחי סומן/ה כלא הגיע/ה'],
  ]);
  events.forEach(assertCleanText);
});

test('joining, leaving and moving between lessons are participant events', () => {
  const events = build({
    clientNamesById: { [NOA_CLIENT]: 'נועה לוי' },
    historyRows: [
      participant(NOA, { operation: 'insert', after: { ...status('scheduled'), client_profile_id: NOA_CLIENT }, at: '2026-09-14T08:00:00.000Z' }),
      participant(NOA, { operation: 'delete', before: { ...status('scheduled'), client_profile_id: NOA_CLIENT }, at: '2026-09-14T08:01:00.000Z' }),
      participant(ITAI, { before: { lesson_instance_id: LESSON_ID }, after: { lesson_instance_id: OTHER_LESSON_ID }, at: '2026-09-14T08:02:00.000Z' }),
      participant(YAEL, { before: { lesson_instance_id: OTHER_LESSON_ID }, after: { lesson_instance_id: LESSON_ID }, at: '2026-09-14T08:03:00.000Z' }),
    ],
  }).filter((entry) => entry.type !== 'create');
  assert.deepEqual(events.map((entry) => entry.text), [
    'יעל מזרחי הועבר/ה לשיעור הזה',
    'איתי ברק הועבר/ה לשיעור אחר',
    'נועה לוי הוסר/ה מהשיעור',
    'נועה לוי נוסף/ה לשיעור',
  ]);
  assert.ok(events.every((entry) => entry.type === 'participant'));
  assert.equal(events[3].participant_name, 'נועה לוי', 'a participant who left is named from the client profile');
});

test('a reminder sent and confirmed, and the "לא לחייב" mark set and removed', () => {
  const events = build({
    historyRows: [
      participant(YAEL, { before: { reminder_sent: false }, after: { reminder_sent: true }, at: '2026-09-14T08:00:00.000Z' }),
      participant(YAEL, { before: { reminder_seen: false }, after: { reminder_seen: true }, at: '2026-09-14T08:01:00.000Z' }),
      participant(ITAI, { before: { charge_waived_at: null }, after: { charge_waived_at: '2026-09-14T08:02:00.000Z', charge_waiver_reason: 'חולה' }, at: '2026-09-14T08:02:00.000Z' }),
      participant(ITAI, { before: { charge_waived_at: '2026-09-14T08:02:00.000Z' }, after: { charge_waived_at: null }, at: '2026-09-14T08:03:00.000Z' }),
    ],
  }).filter((entry) => entry.type !== 'create');
  assert.deepEqual(events.map((entry) => [entry.type, entry.text, entry.note]), [
    ['other', 'הסימון "לא לחייב" עבור איתי ברק בוטל', null],
    ['other', 'סומן "לא לחייב" עבור איתי ברק', 'סיבה: חולה'],
    ['reminder', 'יעל מזרחי אישר/ה את התזכורת', null],
    ['reminder', 'נשלחה תזכורת ליעל מזרחי', null],
  ]);
});

test('a lesson moved: an edit with before and after; single-field edits get a specific headline', () => {
  const ctx = { instructorNamesById: { 'emp-1': 'רון', 'emp-2': 'מיכל' }, serviceNamesById: { 'svc-1': 'רכיבה' } };
  const [moved] = build({
    ...ctx,
    historyRows: [lesson({ before: { datetime_start: '2026-09-14T07:00:00.000Z' }, after: { datetime_start: '2026-09-15T08:30:00.000Z' } })],
  }).filter((entry) => entry.type === 'edit');
  assert.equal(moved.text, 'מועד השיעור עודכן');
  assert.equal(moved.changes.length, 1);
  assert.equal(moved.changes[0].label, 'מועד');

  const [instructor] = build({
    ...ctx,
    historyRows: [lesson({ before: { instructor_employee_id: 'emp-1' }, after: { instructor_employee_id: 'emp-2' } })],
  }).filter((entry) => entry.type === 'edit');
  assert.equal(instructor.text, 'המדריך/ה בשיעור הוחלף/ה');
  assert.deepEqual(instructor.changes, [{ label: 'מדריך/ה', before: 'רון', after: 'מיכל' }]);
});

test('a cancelled lesson: the participants it cancelled carry the note of the same request', () => {
  const events = build({
    historyRows: [
      lesson({ before: { status: 'scheduled' }, after: { status: 'cancelled' }, requestId: 'req-1', at: '2026-09-14T08:00:00.000Z' }),
      participant(YAEL, { before: status('scheduled'), after: status('cancelled_clinic'), requestId: 'req-1', at: '2026-09-14T08:00:00.000Z' }),
      participant(ITAI, { before: status('scheduled'), after: status('cancelled_clinic'), requestId: 'req-2', at: '2026-09-14T08:05:00.000Z' }),
    ],
  }).filter((entry) => entry.type !== 'create');
  const lessonEvent = events.find((entry) => entry.type === 'status');
  assert.equal(lessonEvent.text, 'השיעור בוטל');
  assert.equal(events.find((entry) => entry.participant_id === YAEL).note, 'בעקבות ביטול השיעור');
  assert.equal(events.find((entry) => entry.participant_id === ITAI).note, null, 'another request is not caused by the cancellation');
});

test('a completed lesson notes the participants it marked; a client cancellation over several lessons gets the bulk note', () => {
  const events = build({
    lessonsByRequest: { 'req-bulk': 3 },
    historyRows: [
      lesson({ before: { status: 'scheduled' }, after: { status: 'completed' }, requestId: 'req-done' }),
      participant(YAEL, { before: status('scheduled'), after: status('attended'), requestId: 'req-done' }),
      participant(ITAI, { before: status('scheduled'), after: status('cancelled_student'), requestId: 'req-bulk', at: '2026-09-14T09:00:00.000Z' }),
    ],
  });
  assert.equal(events.find((entry) => entry.participant_id === YAEL).note, 'בעקבות סימון השיעור כהושלם');
  assert.equal(events.find((entry) => entry.participant_id === ITAI).note, 'במסגרת ביטול מרוכז של שיעורי הלקוח');
});

test('the lesson\'s insert row is its creation; a lesson from before the history gets one from its own row', () => {
  const created = build({
    historyRows: [lesson({ operation: 'insert', after: { created_source: 'manual_reschedule', metadata: null }, at: '2026-09-01T06:00:00.000Z' })],
  });
  assert.equal(created.length, 1);
  assert.equal(created[0].type, 'create');
  assert.equal(created[0].note, 'נוצר במסגרת הזזת שיעור');
  assert.equal(created[0].id.startsWith('history:'), true);

  const synthetic = build({ historyRows: [] });
  assert.equal(synthetic.length, 1);
  assert.equal(synthetic[0].id, `lesson-created:${LESSON_ID}`);
  assert.equal(synthetic[0].note, 'נוצר ביצירה שבועית מתבניות');
  assert.equal(synthetic[0].actor, 'דנה כהן');
});

test('the participants a lesson was created with are part of the creation; one added later is an event', () => {
  const events = build({
    historyRows: [
      lesson({ operation: 'insert', after: { created_source: 'one_time' }, requestId: 'req-create', at: '2026-09-01T06:00:00.000Z' }),
      participant(YAEL, { operation: 'insert', after: status('scheduled'), requestId: 'req-create', at: '2026-09-01T06:00:00.000Z' }),
      participant(ITAI, { operation: 'insert', after: status('scheduled'), requestId: 'req-later', at: '2026-09-02T06:00:00.000Z' }),
    ],
  });
  assert.deepEqual(events.map((entry) => entry.text), ['איתי ברק נוסף/ה לשיעור', 'השיעור נוצר']);
});

test('a scheduling override reason is the note of the creation', () => {
  const [created] = build({
    historyRows: [lesson({ operation: 'insert', after: { metadata: { scheduling_override: { reason: 'בקשת ההורה' } } } })],
  });
  assert.equal(created.note, 'סיבת החריגה: בקשת ההורה');
});

test('corrections map to correction with the reason and the patch diff', () => {
  const events = build({
    serviceNamesById: { 'svc-1': 'ריפוי בעיסוק', 'svc-2': 'קלינאות תקשורת' },
    corrections: [{
      id: 'corr-1',
      status: 'applied',
      reason_text: 'השירות נרשם בטעות',
      instance_patch: { service_id: 'svc-2' },
      participant_patches: [{ participant_id: YAEL, participant_status: 'attended' }],
      created_by: ADMIN_USER,
      created_at: '2026-09-20T10:00:00.000Z',
    }],
  }).filter((entry) => entry.type === 'correction');
  assert.equal(events.length, 1);
  assert.equal(events[0].text, 'בוצע תיקון לשיעור');
  assert.equal(events[0].note, 'השירות נרשם בטעות');
  assert.equal(events[0].actor, 'דנה כהן');
  assert.deepEqual(events[0].changes, [
    { label: 'שירות', before: 'ריפוי בעיסוק', after: 'קלינאות תקשורת' },
    { label: 'סטטוס יעל מזרחי', before: 'מתוכנן', after: 'נכח/ה' },
  ]);
});

test('the actor: the user\'s name, "מערכת" for a system change, null when the name is unknown', () => {
  const events = build({
    actorNamesByUserId: {},
    historyRows: [
      participant(YAEL, { before: status('scheduled'), after: status('attended'), system: 'restore', at: '2026-09-14T08:00:00.000Z' }),
      participant(ITAI, { before: status('scheduled'), after: status('attended'), at: '2026-09-14T08:01:00.000Z' }),
    ],
  }).filter((entry) => entry.type !== 'create');
  assert.deepEqual(events.map((entry) => entry.actor), [null, 'מערכת']);
});

test('a lesson row that changes nothing the dialog shows is left out', () => {
  const events = build({ historyRows: [lesson({ before: { template_id: 'a' }, after: { template_id: 'b' } })] });
  assert.deepEqual(events.map((entry) => entry.type), ['create']);
});

test('events are newest first, capped, and use the response contract shape', () => {
  const historyRows = Array.from({ length: LESSON_HISTORY_EVENT_LIMIT + 5 }, (_, index) => participant(YAEL, {
    before: { reminder_sent: false }, after: { reminder_sent: true },
    at: new Date(Date.UTC(2026, 8, 14, 8, index)).toISOString(),
  }));
  const events = build({ historyRows });
  assert.equal(events.length, LESSON_HISTORY_EVENT_LIMIT);
  assert.equal(events[0].id, `history:${historyRows.at(-1).id}`);
  for (let index = 1; index < events.length; index += 1) {
    assert.ok(events[index - 1].occurred_at >= events[index].occurred_at);
  }
  assert.deepEqual(Object.keys(events[0]).sort(), [
    'actor', 'changes', 'id', 'note', 'occurred_at', 'participant_id', 'participant_name', 'text', 'type',
  ]);
});

test('collectLessonHistoryReferenceIds gathers instructors, services, client profiles and actors', () => {
  const ids = collectLessonHistoryReferenceIds({
    historyRows: [
      { old_values: { instructor_employee_id: 'emp-1', service_id: 'svc-1' }, new_values: { instructor_employee_id: 'emp-2' }, changed_by: ADMIN_USER },
      { old_values: null, new_values: { client_profile_id: NOA_CLIENT }, changed_by: null },
    ],
    corrections: [{ instance_patch: { service_id: 'svc-2' }, created_by: 'user-2' }],
  });
  assert.deepEqual(ids.instructorIds.sort(), ['emp-1', 'emp-2']);
  assert.deepEqual(ids.serviceIds.sort(), ['svc-1', 'svc-2']);
  assert.deepEqual(ids.clientProfileIds, [NOA_CLIENT]);
  assert.deepEqual(ids.actorIds.sort(), [ADMIN_USER, 'user-2'].sort());
});
