import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createStudentFormState } from '../src/features/students/utils/form-state.js';
import {
  buildStudentUpdateBody,
  STUDENT_CHANGED_MESSAGE,
  studentFormChanges,
  studentSaveErrorMessage,
  personalPriceToAgorot,
} from '../src/features/students/utils/student-update.js';

const student = {
  id: 'student-1',
  first_name: 'נועה',
  middle_name: null,
  last_name: 'כהן',
  identity_number: '123456789',
  phone: '0501234567',
  email: null,
  default_notification_method: null,
  special_rate: 12050,
  notes_internal: 'הערה',
  tags: ['tag-1'],
  is_active: true,
  updated_at: '2026-12-01T10:00:00+00:00',
  guardian: { id: 'guardian-1', relationship: 'mother' },
};

function edit(overrides, loaded = student) {
  return studentFormChanges({ ...createStudentFormState(loaded), ...overrides }, loaded);
}

describe('a student edit sends only what was edited', () => {
  it('a phone-only change has no status, price, notes, tags or guardian', () => {
    const changes = edit({ phone: '0507654321' });
    assert.deepEqual(changes, { phone: '0507654321' });
    assert.deepEqual(buildStudentUpdateBody({ changes, loadedStudent: student }, { orgId: 'org-1' }), {
      org_id: 'org-1',
      expected_updated_at: '2026-12-01T10:00:00+00:00',
      phone: '0507654321',
    });
  });

  it('an untouched form, or only added spaces, sends nothing', () => {
    assert.deepEqual(edit({}), {});
    assert.deepEqual(edit({ lastName: ' כהן ' }), {});
    assert.equal(buildStudentUpdateBody({ changes: {}, loadedStudent: student }, { orgId: 'org-1' }), null);
  });

  it('a price change carries agorot and its date; the same price typed again is no change', () => {
    assert.deepEqual(edit({ specialRate: '99.90', specialRateEffectiveDate: '2027-01-01' }), {
      specialRate: 9990,
      specialRateEffectiveDate: '2027-01-01',
    });
    assert.deepEqual(edit({ specialRate: '120.50' }), {});
    assert.equal(edit({ specialRate: '' }).specialRate, null);
  });

  it('the guardian and the relationship travel together, and removing the guardian clears both', () => {
    assert.deepEqual(edit({ guardianRelationship: 'father' }), { guardianId: 'guardian-1', guardianRelationship: 'father' });
    assert.deepEqual(edit({ guardianId: '', guardianRelationship: '' }), { guardianId: null, guardianRelationship: null });
  });

  it('a cleared field is sent as null', () => {
    assert.deepEqual(edit({ notesInternal: '', tags: [] }), { notesInternal: null, tags: null });
  });

  it('the status is sent only when it was changed, and never with the other fields of a suspension', () => {
    const changes = edit({ isActive: false, phone: '0507654321' });
    assert.equal(changes.isActive, false);
    const body = buildStudentUpdateBody({ changes, loadedStudent: student }, { orgId: 'org-1', withoutStatus: true });
    assert.equal('isActive' in body, false);
    assert.equal(body.phone, '0507654321');
    assert.equal(buildStudentUpdateBody({ changes: { isActive: false }, loadedStudent: student }, { orgId: 'org-1', withoutStatus: true }), null);
  });

  it('without a known version no version is sent', () => {
    const body = buildStudentUpdateBody({ changes: { phone: '0507654321' }, loadedStudent: { id: 'x' } }, { orgId: 'org-1' });
    assert.equal('expected_updated_at' in body, false);
  });
});

describe('the message of a refused student save', () => {
  it('tells a changed student apart from an identity number that is taken', () => {
    assert.equal(studentSaveErrorMessage({ status: 409, data: { message: 'any_conflict_code' } }), STUDENT_CHANGED_MESSAGE);
    assert.equal(studentSaveErrorMessage({ status: 409, data: { message: 'duplicate_identity_number' } }), 'מספר הזהות כבר קיים במערכת.');
    assert.equal(studentSaveErrorMessage({ status: 500, data: { message: 'failed_to_update_student' } }), '');
  });
});

it('an empty personal price is no price, and a typed 0 is a price of 0', () => {
  for (const empty of ['', null, undefined]) assert.equal(personalPriceToAgorot(empty), null);
  assert.equal(personalPriceToAgorot(0), 0);
  assert.equal(personalPriceToAgorot('149.9'), 14990);
});
