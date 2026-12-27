import { toAgorot } from '../../../lib/currency.js';

/**
 * A personal price typed in shekels, in agorot; null when the field is empty ("no personal price").
 * toAgorot(null) is 0, which would be saved as a personal price of 0.
 */
export function personalPriceToAgorot(value) {
  return value === '' || value === null || value === undefined ? null : toAgorot(value);
}
import { createStudentFormState } from './form-state.js';
import { normalizeTagIdsForWrite } from './tags.js';

/**
 * The student edit form's values in the shape the API takes. Prices are agorot; an empty optional
 * field is null.
 */
export function studentFormToPayload(values) {
  const text = (value) => (typeof value === 'string' ? value.trim() : '') || null;
  const hasGuardian = Boolean(values.guardianId);
  return {
    firstName: text(values.firstName),
    middleName: text(values.middleName),
    lastName: text(values.lastName),
    identityNumber: text(values.identityNumber),
    dateOfBirth: values.dateOfBirth || null,
    phone: text(values.phone),
    email: text(values.email),
    safetyNote: text(values.safetyNote),
    medicalProvider: text(values.medicalProvider),
    notificationMethod: values.notificationMethod || 'whatsapp',
    specialRate: personalPriceToAgorot(values.specialRate),
    notesInternal: text(values.notesInternal),
    tags: normalizeTagIdsForWrite(values.tags),
    isActive: values.isActive !== false,
    guardianId: values.guardianId || null,
    guardianRelationship: hasGuardian ? values.guardianRelationship || null : null,
  };
}

/**
 * Only the fields that differ between the edit form and the student it was opened with. An old open
 * form must not write back what somebody else changed meanwhile: the status, the price, the notes.
 * The guardian and the relationship are one link, so they are sent together.
 */
export function studentFormChanges(values, loadedStudent) {
  const before = studentFormToPayload(createStudentFormState(loadedStudent));
  const after = studentFormToPayload(values);
  const changes = {};
  for (const key of Object.keys(after)) {
    if (JSON.stringify(after[key]) !== JSON.stringify(before[key])) changes[key] = after[key];
  }
  if ('guardianId' in changes || 'guardianRelationship' in changes) {
    changes.guardianId = after.guardianId;
    changes.guardianRelationship = after.guardianRelationship;
  }
  if ('specialRate' in changes && values.specialRateEffectiveDate) {
    changes.specialRateEffectiveDate = values.specialRateEffectiveDate;
  }
  return changes;
}

/**
 * The body of the student PUT, or null when nothing changed (no request is needed).
 * `expected_updated_at` is the version the form was opened with: the server refuses the save with
 * 409 when the student was saved by somebody else since.
 */
export function buildStudentUpdateBody({ changes, loadedStudent }, { orgId, withoutStatus = false } = {}) {
  const fields = { ...changes };
  if (withoutStatus) delete fields.isActive;
  if (Object.keys(fields).length === 0) return null;
  return {
    org_id: orgId,
    ...(loadedStudent?.updated_at ? { expected_updated_at: loadedStudent.updated_at } : {}),
    ...fields,
  };
}

const SAVE_ERROR_MESSAGES = {
  duplicate_identity_number: 'מספר הזהות כבר קיים במערכת.',
  'invalid identity number': 'מספר הזהות אינו תקין. יש להזין 5–12 ספרות.',
  'invalid phone': 'מספר הטלפון אינו תקין.',
  'invalid email': 'כתובת האימייל אינה תקינה.',
  'invalid safety note': 'הטקסט ב"חשוב לדעת בשיעור" ארוך מדי (עד 200 תווים).',
  guardian_not_found: 'האפוטרופוס שנבחר כבר לא קיים. יש לבחור אפוטרופוס מחדש.',
};

export const STUDENT_CHANGED_MESSAGE = 'פרטי התלמיד עודכנו בינתיים במקום אחר, ולכן השמירה לא בוצעה. יש לסגור את הטופס, לפתוח אותו מחדש ולערוך שוב.';

/** The Hebrew message of a refused student save, or '' for an error shown the general way. */
export function studentSaveErrorMessage(error) {
  const code = String(error?.data?.message || error?.data?.error || '').trim();
  if (SAVE_ERROR_MESSAGES[code]) return SAVE_ERROR_MESSAGES[code];
  return error?.status === 409 ? STUDENT_CHANGED_MESSAGE : '';
}
