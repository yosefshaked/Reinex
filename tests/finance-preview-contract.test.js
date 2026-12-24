import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildAttendanceTransitionAuditChanges } from '../api/_shared/attendance-audit.js';

describe('finance preview contract - attendance transition audit changes', () => {
  it('a restore to scheduled records the status, the lesson status, the charge returned and the pay removed', async () => {
    const preview = {
      participant_status_before: 'attended',
      participant_status_after: 'scheduled',
      lesson_status_before: 'completed',
      lesson_status_after: 'scheduled',
      impacts: [],
      projected: {
        billing_amount_reversed: 18000,
        billing_amount_added: 0,
        instructor_earning_removed: 9000,
        instructor_earning_added: 0,
        instructor_earning_before: 9000,
        instructor_earning_after: 0,
        instructor_attendance_worked_minutes_before: 45,
        instructor_attendance_worked_minutes: null,
      },
    };

    assert.deepEqual(await buildAttendanceTransitionAuditChanges(preview), [
      { field: 'participant_status', before: 'attended', after: 'scheduled' },
      { field: 'lesson_status', before: 'completed', after: 'scheduled' },
      { field: 'billing_amount_reversed', before: 0, after: 18000 },
      { field: 'instructor_earning_removed', before: 0, after: 9000 },
    ]);
  });
});
