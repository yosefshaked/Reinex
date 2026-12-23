import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildCoverageWarningFromDecision } from '../api/calendar-generate/hmo-warning.js';
import { decideAuthorizationCoverage } from '../api/_shared/calendar-hmo-coverage.js';

// The generation warning is built from the live engine's coverage decision, as calendar-generate does.
const AUTH = {
  id: 'auth-1',
  student_id: 'st-1',
  service_id: 'svc-1',
  status: 'active',
  valid_from: '2026-04-01',
  expires_at: '2026-04-30',
  authorized_lessons: 2,
  post_coverage_policy: 'service_default',
};

const CANDIDATE = {
  student_id: 'st-1',
  student_name: 'דנה כהן',
  client_profile_id: 'cp-1',
  service_id: 'svc-1',
  service_name: 'רכיבה',
  template_id: 'tpl-1',
  datetime_start: '2026-04-20T07:00:00.000Z',
};

function warningFor(authorizations, { used = 0, candidate = CANDIDATE } = {}) {
  const decision = decideAuthorizationCoverage({
    authorizations,
    usedById: new Map([['auth-1', used]]),
    studentId: candidate.student_id,
    serviceId: candidate.service_id,
    lessonDate: candidate.datetime_start,
  });
  return buildCoverageWarningFromDecision(candidate, decision);
}

describe('generation HMO warning: when there is none', () => {
  it('a covered lesson has no warning', () => {
    assert.equal(warningFor([AUTH]), null);
  });

  it('a student with no authorization for the service is a private student: no warning', () => {
    assert.equal(warningFor([{ ...AUTH, service_id: 'other' }]), null);
    assert.equal(warningFor([]), null);
  });

  it('no decision, no warning', () => {
    assert.equal(buildCoverageWarningFromDecision(CANDIDATE, null), null);
  });
});

describe('generation HMO warning: the gaps', () => {
  it('an authorization that is not active warns that the lesson is charged as a regular lesson', () => {
    const warning = warningFor([{ ...AUTH, status: 'cancelled' }]);
    assert.equal(warning.reason, 'no_active_authorization');
    assert.equal(warning.severity, 'warning');
    assert.equal(warning.message, 'קיימת הרשאה לשירות אך היא אינה פעילה. החיוב יתבצע כחיוב רגיל.');
  });

  it('an active authorization whose dates miss the lesson warns', () => {
    const warning = warningFor([{ ...AUTH, valid_from: '2026-05-01', expires_at: '2026-05-31' }]);
    assert.equal(warning.reason, 'no_active_authorization_for_date');
    assert.equal(warning.severity, 'warning');
  });

  it('two overlapping authorizations block the charge (severity error)', () => {
    const warning = warningFor([AUTH, { ...AUTH, id: 'auth-2' }]);
    assert.equal(warning.reason, 'authorization_conflict');
    assert.equal(warning.severity, 'error');
    assert.equal(warning.authorization_id, null);
  });

  it('an exhausted authorization says the next lesson moves to the post-coverage policy', () => {
    const warning = warningFor([AUTH], { used: 2 });
    assert.equal(warning.reason, 'authorization_exhausted');
    assert.equal(warning.authorization_id, 'auth-1');
    assert.equal(warning.message, 'מכסת ההרשאה נוצלה במלואה, והשיעור הבא יעבור אוטומטית למדיניות המשך.');
  });

  it('an exhausted authorization with a manual block says billing stops', () => {
    const warning = warningFor([{ ...AUTH, post_coverage_policy: 'manual_block' }], { used: 2 });
    assert.equal(warning.message, 'מכסת ההרשאה נוצלה במלואה והמסלול מוגדר לחסימה ידנית אחרי מיצוי הזכאות.');
  });
});

describe('generation HMO warning: what the review list shows', () => {
  it('carries the lesson, the student and the links to fix it', () => {
    const warning = warningFor([{ ...AUTH, status: 'cancelled' }]);
    assert.equal(warning.type, 'hmo_authorization_gap');
    assert.equal(warning.student_name, 'דנה כהן');
    assert.equal(warning.service_name, 'רכיבה');
    assert.equal(warning.template_id, 'tpl-1');
    assert.deepEqual(warning.repair_targets.map((target) => target.path), [
      '/students/st-1/financial',
      '/calendar/templates?edit_template_id=tpl-1',
    ]);
  });

  it('reads the date and time of a UTC instant in Israel time (00:30 on 20.04 is 21:30Z on 19.04)', () => {
    const warning = warningFor([{ ...AUTH, status: 'cancelled' }], {
      candidate: { ...CANDIDATE, datetime_start: '2026-04-19T21:30:00.000Z' },
    });
    assert.equal(warning.target_date, '2026-04-20');
    assert.equal(warning.time_of_day, '00:30:00');
  });

  it('prefers the candidate\'s own target date and time when it has them', () => {
    const warning = warningFor([{ ...AUTH, status: 'cancelled' }], {
      candidate: { ...CANDIDATE, target_date: '2026-04-21', time_of_day: '09:15:00' },
    });
    assert.equal(warning.target_date, '2026-04-21');
    assert.equal(warning.time_of_day, '09:15:00');
  });

  it('a lesson with no template links only to the student', () => {
    const warning = warningFor([{ ...AUTH, status: 'cancelled' }], { candidate: { ...CANDIDATE, template_id: null } });
    assert.deepEqual(warning.repair_targets.map((target) => target.type), ['student_profile']);
  });
});
