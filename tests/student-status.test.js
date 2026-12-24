import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeStudentStatus, splitTemplateParticipants, validateSuspensionDates } from '../src/features/students/utils/student-status.js';

describe('how a student status reads on screen', () => {
  it('active, with no change ahead', () => {
    assert.deepEqual(describeStudentStatus({ is_active: true }), { state: 'active', label: 'פעיל', changesOn: null });
  });

  it('active today with a suspension from a later date', () => {
    const status = describeStudentStatus({ is_active: true, status_next: 'inactive', status_next_on: '2027-01-31' });
    assert.equal(status.state, 'suspension_scheduled');
    assert.equal(status.label, 'פעיל · השהיה מ-31.01.2027');
  });

  it('suspended with a return date says when the student comes back', () => {
    const status = describeStudentStatus({ is_active: false, status_next: 'active', status_next_on: '2027-03-02' });
    assert.equal(status.state, 'suspended');
    assert.equal(status.label, 'מושהה, חוזר ב-02.03.2027');
  });

  it('inactive with no return date', () => {
    assert.equal(describeStudentStatus({ is_active: false }).state, 'inactive');
    assert.equal(describeStudentStatus({ is_active: false }).label, 'לא פעיל');
  });
});

describe('the suspension dialog dates', () => {
  it('needs a start date', () => {
    assert.equal(validateSuspensionDates({ fromDate: '', returnDate: '' }), 'יש לבחור תאריך התחלה');
  });

  it('accepts no return date, or one after the start', () => {
    assert.equal(validateSuspensionDates({ fromDate: '2027-01-31', returnDate: '' }), '');
    assert.equal(validateSuspensionDates({ fromDate: '2027-01-31', returnDate: '2027-03-02' }), '');
  });

  it('refuses a return date on or before the start', () => {
    assert.match(validateSuspensionDates({ fromDate: '2027-01-31', returnDate: '2027-01-31' }), /אחרי/);
    assert.match(validateSuspensionDates({ fromDate: '2027-01-31', returnDate: '2027-01-20' }), /אחרי/);
  });
});

describe('the participants a template shows', () => {
  it('shows active and suspended students, and hides inactive ones with no return date', () => {
    const { shown, hidden } = splitTemplateParticipants([
      { id: 'a', student: { is_active: true } },
      { id: 's', student: { is_active: false, status_next: 'active', status_next_on: '2027-03-02' } },
      { id: 'i', student: { is_active: false } },
    ]);
    assert.deepEqual(shown.map((p) => p.id), ['a', 's']);
    assert.equal(shown[1].statusView.state, 'suspended');
    assert.deepEqual(hidden.map((p) => p.id), ['i']);
  });

  it('treats a participant with no status as active', () => {
    const { shown, hidden } = splitTemplateParticipants([{ id: 'x', student: { first_name: 'דנה' } }]);
    assert.deepEqual([shown.length, hidden.length], [1, 0]);
  });
});
