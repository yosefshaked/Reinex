/* eslint-env node */
/**
 * Lesson history mapping (pure: no DB access).
 *
 * Turns history_log rows of a lesson (the lesson's own rows, and the participant rows whose
 * related_ids name it) and calendar_instance_corrections rows into the typed event list returned by
 * `GET /api/lesson-instances/{id}?view=history` for the lesson dialog history tab.
 *
 * history_log is written by triggers, one row per changed row, so there are no duplicates to merge.
 * The rows one request wrote share a request_id: a participant cancelled by the same request that
 * cancelled the lesson gets the note "בעקבות ביטול השיעור", one cancelled by a request that
 * cancelled the client's lessons in several lessons gets the bulk note, and the participants the
 * lesson was created with are part of its creation entry.
 */
import { normalizeLessonInstanceStatus } from './lesson-instance-status.js';
import { formatLocalDateTime } from './local-time.js';

export const LESSON_HISTORY_EVENT_LIMIT = 200;

const EMPTY_VALUE = '—';
const FALLBACK_PARTICIPANT_NAME = 'משתתף/ת';
const SYSTEM_ACTOR_LABEL = 'מערכת';

export const PARTICIPANT_STATUS_LABELS = Object.freeze({
  scheduled: 'מתוכנן',
  attended: 'נכח/ה',
  no_show: 'לא הגיע/ה',
  cancelled_student: 'ביטול ע"י הלקוח',
  cancelled_clinic: 'ביטול ע"י המכון',
});

const LESSON_STATUS_LABELS = Object.freeze({
  scheduled: 'מתוכנן',
  completed: 'הושלם',
  cancelled: 'בוטל',
});

const LESSON_STATUS_TEXT = Object.freeze({
  cancelled: 'השיעור בוטל',
  completed: 'השיעור הושלם',
  scheduled: 'השיעור הוחזר למצב מתוכנן',
});

const LESSON_FIELD_LABELS = Object.freeze({
  datetime_start: 'מועד',
  duration_minutes: 'משך',
  instructor_employee_id: 'מדריך/ה',
  service_id: 'שירות',
  status: 'סטטוס השיעור',
});

const LESSON_EDIT_FIELDS = ['datetime_start', 'duration_minutes', 'instructor_employee_id', 'service_id'];

const CORRECTION_APPLIED_TEXT = 'בוצע תיקון לשיעור';
const CORRECTION_BLOCKED_TEXT = 'תיקון לשיעור נחסם בגלל תביעה ששולמה';

const NOTE_LESSON_CANCELLED = 'בעקבות ביטול השיעור';
const NOTE_LESSON_COMPLETED = 'בעקבות סימון השיעור כהושלם';
const NOTE_BULK_CANCEL = 'במסגרת ביטול מרוכז של שיעורי הלקוח';

const CREATED_SOURCE_NOTES = Object.freeze({
  weekly_generation: 'נוצר ביצירה שבועית מתבניות',
  manual_reschedule: 'נוצר במסגרת הזזת שיעור',
  migration: 'יובא ממערכת קודמת',
});

function text(value) {
  if (value == null) return '';
  return String(value).trim();
}

function plainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function createLookup(source) {
  const map = new Map();
  const entries = source instanceof Map ? source.entries() : Object.entries(plainObject(source));
  for (const [key, value] of entries) {
    const normalizedKey = text(key);
    const normalizedValue = text(value);
    if (normalizedKey && normalizedValue) {
      map.set(normalizedKey, normalizedValue);
    }
  }
  return map;
}

function joinPersonName(person) {
  const row = plainObject(person);
  return [row.first_name, row.last_name].map(text).filter(Boolean).join(' ');
}

export function resolveParticipantDisplayName(participant) {
  const row = plainObject(participant);
  return joinPersonName(row.client_profile)
    || joinPersonName(row.student)
    || text(row.display_name)
    || text(row.full_name)
    || text(row.name);
}

// 'DD/MM/YYYY HH:mm' in the org's zone.
function formatDateTime(value) {
  if (!Number.isFinite(Date.parse(value))) return '';
  return formatLocalDateTime(value);
}

function normalizeLessonStatusValue(value) {
  return normalizeLessonInstanceStatus(text(value));
}

function normalizeParticipantStatus(value) {
  return text(value).toLowerCase();
}

function readOverrideReason(metadata) {
  return text(plainObject(plainObject(metadata).scheduling_override).reason);
}

function sameLessonFieldValue(field, left, right) {
  if (field === 'datetime_start') {
    const leftTime = Date.parse(left);
    const rightTime = Date.parse(right);
    if (Number.isFinite(leftTime) && Number.isFinite(rightTime)) {
      return leftTime === rightTime;
    }
  }
  if (field === 'duration_minutes') {
    return Number(left) === Number(right);
  }
  if (field === 'status') {
    return normalizeLessonStatusValue(left) === normalizeLessonStatusValue(right);
  }
  return text(left) === text(right);
}

function formatLessonFieldValue(field, value, ctx) {
  if (value == null || text(value) === '') return EMPTY_VALUE;
  switch (field) {
    case 'datetime_start':
      return formatDateTime(value) || EMPTY_VALUE;
    case 'duration_minutes': {
      const minutes = Math.round(Number(value));
      return Number.isFinite(minutes) && minutes > 0 ? `${minutes} דק'` : EMPTY_VALUE;
    }
    case 'instructor_employee_id':
      return ctx.instructorNames.get(text(value)) || 'מדריך/ה לא מזוהה';
    case 'service_id':
      return ctx.serviceNames.get(text(value)) || 'שירות לא מזוהה';
    case 'status':
      return LESSON_STATUS_LABELS[normalizeLessonStatusValue(value)] || EMPTY_VALUE;
    default:
      return EMPTY_VALUE;
  }
}

// Changes keep an internal `field` key for headline selection; it is stripped from the response.
function diffLessonFields(before, after, fields, ctx) {
  const changes = [];
  for (const field of fields) {
    if (!hasOwn(after, field)) continue;
    if (sameLessonFieldValue(field, before[field], after[field])) continue;
    changes.push({
      field,
      label: LESSON_FIELD_LABELS[field],
      before: formatLessonFieldValue(field, before[field], ctx),
      after: formatLessonFieldValue(field, after[field], ctx),
    });
  }
  return changes;
}

function describeLessonEdit(fields) {
  const changed = new Set(fields);
  if (changed.has('service_id') && [...changed].every((field) => field === 'service_id' || field === 'duration_minutes')) {
    return 'השירות בשיעור עודכן';
  }
  if (changed.size === 1) {
    if (changed.has('datetime_start')) return 'מועד השיעור עודכן';
    if (changed.has('instructor_employee_id')) return 'המדריך/ה בשיעור הוחלף/ה';
    if (changed.has('duration_minutes')) return 'משך השיעור עודכן';
  }
  return 'פרטי השיעור עודכנו';
}

function describeReminder(before, after, name) {
  const wasSeen = before.reminder_seen === true;
  const isSeen = after.reminder_seen === true;
  const wasSent = before.reminder_sent === true;
  const isSent = after.reminder_sent === true;
  if (!wasSeen && isSeen) return `${name} אישר/ה את התזכורת`;
  if (!wasSent && isSent) return `נשלחה תזכורת ל${name}`;
  if (wasSeen && hasOwn(after, 'reminder_seen') && !isSeen) return `סימון אישור התזכורת של ${name} בוטל`;
  if (wasSent && hasOwn(after, 'reminder_sent') && !isSent) return `סימון שליחת התזכורת ל${name} בוטל`;
  return `סטטוס התזכורת של ${name} עודכן`;
}

function describeParticipantStatus(status, name) {
  switch (status) {
    case 'attended':
      return { type: 'attendance', text: `${name} סומן/ה כנוכח/ת` };
    case 'no_show':
      return { type: 'absence', text: `${name} סומן/ה כלא הגיע/ה` };
    case 'cancelled_student':
      return { type: 'absence', text: `נרשם ביטול ע"י הלקוח עבור ${name}` };
    case 'cancelled_clinic':
      return { type: 'absence', text: `נרשם ביטול ע"י המכון עבור ${name}` };
    case 'scheduled':
      return { type: 'status', text: `ההשתתפות של ${name} הוחזרה למצב מתוכנן` };
    default:
      return null;
  }
}

function createActorResolver(actorNamesByUserId) {
  const names = createLookup(actorNamesByUserId);
  return {
    forRow(row) {
      if (text(row?.changed_by_system)) return SYSTEM_ACTOR_LABEL;
      return names.get(text(row?.changed_by)) || null;
    },
    forUserId(userId) {
      return names.get(text(userId)) || null;
    },
  };
}

function buildContext({ instance, participants, historyRows, corrections, actorNamesByUserId, instructorNamesById, serviceNamesById, clientNamesById, lessonsByRequest }) {
  const lesson = plainObject(instance);
  const participantRows = asArray(participants).length > 0 ? asArray(participants) : asArray(lesson.participants);

  const participantNames = new Map();
  const participantStatuses = new Map();
  for (const participant of participantRows) {
    const participantId = text(participant?.id);
    if (!participantId) continue;
    const name = resolveParticipantDisplayName(participant);
    if (name) participantNames.set(participantId, name);
    participantStatuses.set(participantId, normalizeParticipantStatus(participant?.participant_status));
  }

  const instructorNames = createLookup(instructorNamesById);
  const lessonInstructor = plainObject(lesson.instructor);
  if (text(lessonInstructor.id) && joinPersonName(lessonInstructor) && !instructorNames.has(text(lessonInstructor.id))) {
    instructorNames.set(text(lessonInstructor.id), joinPersonName(lessonInstructor));
  }

  const serviceNames = createLookup(serviceNamesById);
  const lessonService = plainObject(lesson.service);
  if (text(lessonService.id) && text(lessonService.name) && !serviceNames.has(text(lessonService.id))) {
    serviceNames.set(text(lessonService.id), text(lessonService.name));
  }

  // What each request did to this lesson, for the notes of the participant rows it also wrote.
  const lessonStatusByRequest = new Map();
  let createRequestId = '';
  for (const row of asArray(historyRows)) {
    const requestId = text(row?.request_id);
    if (!requestId || text(row?.entity_table) !== 'lesson_instances' || text(row?.entity_id) !== text(lesson.id)) continue;
    if (text(row.operation) === 'insert') createRequestId = requestId;
    if (!asArray(row.changed_fields).includes('status')) continue;
    lessonStatusByRequest.set(requestId, normalizeLessonStatusValue(plainObject(row.new_values).status));
  }

  const clientNames = createLookup(clientNamesById);
  return {
    instance: lesson,
    participantNames,
    participantStatuses,
    participantName(participantId, values = {}) {
      return participantNames.get(text(participantId))
        || clientNames.get(text(values.client_profile_id))
        || FALLBACK_PARTICIPANT_NAME;
    },
    instructorNames,
    serviceNames,
    lessonStatusByRequest,
    createRequestId,
    lessonsByRequest: lessonsByRequest instanceof Map ? lessonsByRequest : new Map(Object.entries(plainObject(lessonsByRequest))),
    correctionIds: new Set(asArray(corrections).map((row) => text(row?.id)).filter(Boolean)),
    actors: createActorResolver(actorNamesByUserId),
  };
}

function baseEvent(row, ctx) {
  const time = Date.parse(row?.changed_at);
  return {
    id: `history:${text(row?.id)}`,
    time,
    occurred_at: new Date(time).toISOString(),
    actor: ctx.actors.forRow(row),
    participant_id: null,
    participant_name: null,
  };
}

function mapLessonRow(row, base, ctx) {
  const operation = text(row.operation);
  const before = plainObject(row.old_values);
  const after = plainObject(row.new_values);

  if (operation === 'insert') {
    const reason = readOverrideReason(after.metadata);
    return {
      ...base,
      type: 'create',
      text: 'השיעור נוצר',
      note: reason ? `סיבת החריגה: ${reason}` : (CREATED_SOURCE_NOTES[text(after.created_source)] || null),
      changes: [],
    };
  }
  if (operation === 'delete') {
    return { ...base, type: 'other', text: 'השיעור נמחק', note: null, changes: [] };
  }

  const changes = diffLessonFields(before, after, LESSON_EDIT_FIELDS, ctx);
  const beforeStatus = normalizeLessonStatusValue(before.status);
  const afterStatus = normalizeLessonStatusValue(after.status);
  const statusChanged = Boolean(afterStatus) && afterStatus !== beforeStatus;
  const overrideReason = readOverrideReason(after.metadata);
  const overrideChanged = Boolean(overrideReason) && overrideReason !== readOverrideReason(before.metadata);
  if (!statusChanged && changes.length === 0 && !overrideChanged) return null;

  return {
    ...base,
    type: statusChanged ? 'status' : 'edit',
    text: statusChanged
      ? (LESSON_STATUS_TEXT[afterStatus] || 'סטטוס השיעור עודכן')
      : (changes.length > 0 ? describeLessonEdit(changes.map((change) => change.field)) : 'פרטי השיעור עודכנו'),
    note: overrideChanged ? `סיבת החריגה: ${overrideReason}` : null,
    changes,
  };
}

function statusNote(row, status, ctx) {
  const requestId = text(row.request_id);
  if (!requestId) return null;
  const lessonStatus = ctx.lessonStatusByRequest.get(requestId);
  if (lessonStatus === 'cancelled' && status.startsWith('cancelled')) return NOTE_LESSON_CANCELLED;
  if (lessonStatus === 'completed' && status === 'attended') return NOTE_LESSON_COMPLETED;
  if (status === 'cancelled_student' && (ctx.lessonsByRequest.get(requestId) || 0) > 1) return NOTE_BULK_CANCEL;
  return null;
}

function mapParticipantRow(row, base, ctx) {
  const lessonId = text(ctx.instance.id);
  const participantId = text(row.entity_id);
  const before = plainObject(row.old_values);
  const after = plainObject(row.new_values);
  const name = ctx.participantName(participantId, { ...before, ...after });
  const event = {
    ...base,
    participant_id: participantId || null,
    participant_name: name === FALLBACK_PARTICIPANT_NAME ? null : name,
    note: null,
    changes: [],
  };
  const operation = text(row.operation);
  const fields = new Set(asArray(row.changed_fields));

  if (operation === 'insert') {
    // The participants the lesson was created with are part of its creation.
    if (ctx.createRequestId && text(row.request_id) === ctx.createRequestId) return null;
    return { ...event, type: 'participant', text: `${name} נוסף/ה לשיעור` };
  }
  if (operation === 'delete') return { ...event, type: 'participant', text: `${name} הוסר/ה מהשיעור` };

  if (fields.has('lesson_instance_id')) {
    const movedIn = text(after.lesson_instance_id) === lessonId;
    return { ...event, type: 'participant', text: movedIn ? `${name} הועבר/ה לשיעור הזה` : `${name} הועבר/ה לשיעור אחר` };
  }

  if (fields.has('participant_status')) {
    const beforeStatus = normalizeParticipantStatus(before.participant_status);
    const afterStatus = normalizeParticipantStatus(after.participant_status);
    const headline = describeParticipantStatus(afterStatus, name);
    if (headline) {
      return {
        ...event,
        ...headline,
        note: statusNote(row, afterStatus, ctx),
        changes: PARTICIPANT_STATUS_LABELS[beforeStatus]
          ? [{ label: 'סטטוס השתתפות', before: PARTICIPANT_STATUS_LABELS[beforeStatus], after: PARTICIPANT_STATUS_LABELS[afterStatus] }]
          : [],
      };
    }
  }

  if (fields.has('charge_waived_at')) {
    if (text(after.charge_waived_at)) {
      const reason = text(after.charge_waiver_reason);
      return { ...event, type: 'other', text: `סומן "לא לחייב" עבור ${name}`, note: reason ? `סיבה: ${reason}` : null };
    }
    return { ...event, type: 'other', text: `הסימון "לא לחייב" עבור ${name} בוטל` };
  }

  if (fields.has('reminder_sent') || fields.has('reminder_seen')) {
    return { ...event, type: 'reminder', text: describeReminder(before, after, name) };
  }

  return { ...event, type: 'other', text: `פרטי ההשתתפות של ${name} עודכנו` };
}

function mapHistoryRow(row, ctx) {
  if (!Number.isFinite(Date.parse(row?.changed_at))) return null;
  const base = baseEvent(row, ctx);
  const entityTable = text(row.entity_table);
  if (entityTable === 'lesson_instances') {
    return text(row.entity_id) === text(ctx.instance.id) ? mapLessonRow(row, base, ctx) : null;
  }
  if (entityTable === 'lesson_participants') return mapParticipantRow(row, base, ctx);
  return null;
}

function buildCorrectionEvents(corrections, ctx) {
  const rows = asArray(corrections)
    .filter((row) => text(row?.id) && Number.isFinite(Date.parse(row?.created_at)))
    .filter((row) => text(row.status).toLowerCase() !== 'previewed')
    .sort((left, right) => Date.parse(left.created_at) - Date.parse(right.created_at));

  // Corrections never mutate the base lesson rows; each applied correction layers on the previous one.
  let currentInstance = { ...ctx.instance };
  const currentStatuses = new Map(ctx.participantStatuses);
  const events = [];

  for (const row of rows) {
    const blocked = text(row.status).toLowerCase() === 'blocked';
    const instancePatch = plainObject(row.instance_patch);
    const nextInstance = { ...currentInstance, ...instancePatch };
    const changes = diffLessonFields(currentInstance, nextInstance, [...LESSON_EDIT_FIELDS, 'status'], ctx)
      .filter((change) => hasOwn(instancePatch, change.field));

    const patchedParticipantIds = [];
    for (const patch of asArray(row.participant_patches)) {
      const participantId = text(patch?.participant_id || patch?.participantId || patch?.id);
      if (!participantId || !hasOwn(plainObject(patch), 'participant_status')) continue;
      const nextStatus = normalizeParticipantStatus(patch.participant_status);
      const previousStatus = currentStatuses.get(participantId) || '';
      if (!PARTICIPANT_STATUS_LABELS[nextStatus] || nextStatus === previousStatus) continue;
      patchedParticipantIds.push(participantId);
      changes.push({
        label: `סטטוס ${ctx.participantName(participantId)}`,
        before: PARTICIPANT_STATUS_LABELS[previousStatus] || EMPTY_VALUE,
        after: PARTICIPANT_STATUS_LABELS[nextStatus],
      });
      if (!blocked) currentStatuses.set(participantId, nextStatus);
    }

    const singleParticipantId = patchedParticipantIds.length === 1 && changes.length === 1
      ? patchedParticipantIds[0]
      : null;
    const time = Date.parse(row.created_at);
    events.push({
      id: `correction:${text(row.id)}`,
      time,
      occurred_at: new Date(time).toISOString(),
      origin: 'correction',
      actor: ctx.actors.forUserId(row.created_by),
      participant_id: singleParticipantId,
      participant_name: singleParticipantId ? ctx.participantNames.get(singleParticipantId) || null : null,
      type: 'correction',
      text: blocked ? CORRECTION_BLOCKED_TEXT : CORRECTION_APPLIED_TEXT,
      note: text(row.reason_text) || null,
      changes,
    });

    if (!blocked) currentInstance = nextInstance;
  }

  return events;
}

function buildSyntheticCreateEvent(ctx) {
  const lesson = ctx.instance;
  const time = Date.parse(lesson.created_at);
  if (!text(lesson.id) || !Number.isFinite(time)) return null;
  return {
    id: `lesson-created:${text(lesson.id)}`,
    time,
    occurred_at: new Date(time).toISOString(),
    actor: ctx.actors.forUserId(lesson.created_by),
    participant_id: null,
    participant_name: null,
    type: 'create',
    text: 'השיעור נוצר',
    note: CREATED_SOURCE_NOTES[text(lesson.created_source)] || null,
    changes: [],
  };
}

function toResponseEvent(event) {
  return {
    id: event.id,
    occurred_at: event.occurred_at,
    type: event.type,
    actor: event.actor || null,
    participant_id: event.participant_id || null,
    participant_name: event.participant_name || null,
    text: event.text,
    note: event.note || null,
    changes: asArray(event.changes).map(({ label, before, after }) => ({ label, before, after })),
  };
}

/**
 * The ids the endpoint resolves to names before calling buildLessonHistoryEvents: instructors and
 * services named by the lesson's history and its corrections, the client profiles of its
 * participant rows (a participant who left is no longer on the lesson), and the users who changed it.
 */
export function collectLessonHistoryReferenceIds({ historyRows = [], corrections = [] } = {}) {
  const instructorIds = new Set();
  const serviceIds = new Set();
  const clientProfileIds = new Set();
  const actorIds = new Set();
  const collect = (source) => {
    const row = plainObject(source);
    if (text(row.instructor_employee_id)) instructorIds.add(text(row.instructor_employee_id));
    if (text(row.service_id)) serviceIds.add(text(row.service_id));
    if (text(row.client_profile_id)) clientProfileIds.add(text(row.client_profile_id));
  };

  for (const row of asArray(historyRows)) {
    collect(row?.old_values);
    collect(row?.new_values);
    if (text(row?.changed_by)) actorIds.add(text(row.changed_by));
  }
  for (const row of asArray(corrections)) {
    collect(row?.instance_patch);
    collect(plainObject(row?.effective_state).instance);
    if (text(row?.created_by)) actorIds.add(text(row.created_by));
  }

  return {
    instructorIds: [...instructorIds],
    serviceIds: [...serviceIds],
    clientProfileIds: [...clientProfileIds],
    actorIds: [...actorIds],
  };
}

/**
 * Build the lesson history response events (newest first, capped).
 *
 * @param {object} params
 * @param {object} [params.instance] lesson_instances row (the synthetic create entry and correction baselines)
 * @param {object[]} [params.participants] lesson participants with `client_profile` names (defaults to instance.participants)
 * @param {object[]} [params.historyRows] history_log rows of the lesson and of its participants
 * @param {object[]} [params.corrections] calendar_instance_corrections rows for the lesson
 * @param {Map|object} [params.actorNamesByUserId] user id -> display name
 * @param {Map|object} [params.instructorNamesById] employee id -> display name
 * @param {Map|object} [params.serviceNamesById] service id -> name
 * @param {Map|object} [params.clientNamesById] client profile id -> display name
 * @param {Map|object} [params.lessonsByRequest] request id -> how many lessons it changed
 * @param {number} [params.limit]
 */
export function buildLessonHistoryEvents({
  instance = null,
  participants = [],
  historyRows = [],
  corrections = [],
  actorNamesByUserId = null,
  instructorNamesById = null,
  serviceNamesById = null,
  clientNamesById = null,
  lessonsByRequest = null,
  limit = LESSON_HISTORY_EVENT_LIMIT,
} = {}) {
  const ctx = buildContext({
    instance, participants, historyRows, corrections, actorNamesByUserId, instructorNamesById, serviceNamesById, clientNamesById, lessonsByRequest,
  });

  const events = [
    ...asArray(historyRows).map((row) => mapHistoryRow(row, ctx)).filter(Boolean),
    ...buildCorrectionEvents(corrections, ctx),
  ];

  if (!events.some((event) => event.type === 'create')) {
    const createEvent = buildSyntheticCreateEvent(ctx);
    if (createEvent) events.push(createEvent);
  }

  return events
    .sort((left, right) => (right.time - left.time) || right.id.localeCompare(left.id))
    .slice(0, Math.max(0, Number(limit) || LESSON_HISTORY_EVENT_LIMIT))
    .map(toResponseEvent);
}
