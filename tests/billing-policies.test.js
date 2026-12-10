import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  BILLING_POLICY_KEY,
  DEFAULT_BILLING_POLICY,
  HMO_NON_ATTENDANCE_POLICY_KEY,
  INSTRUCTOR_EARNINGS_POLICY_KEY,
  buildPolicyVersions,
  changedPolicyKeys,
  readPolicyValue,
} from '../src/features/finance/lib/billing-policies.js';

const version = (effectiveDate, value) => ({ effective_date: effectiveDate, settings_value: value });

const VERSIONS = {
  [BILLING_POLICY_KEY]: [
    version('2000-01-01', { attended: true, no_show: false, cancelled_student: false, cancelled_clinic: false }),
    version('2026-12-01', { attended: true, no_show: true, cancelled_student: false, cancelled_clinic: false }),
  ],
  [INSTRUCTOR_EARNINGS_POLICY_KEY]: [
    version('2000-01-01', { attended: true, no_show: true, cancelled_student: false, cancelled_clinic: false }),
  ],
  [HMO_NON_ATTENDANCE_POLICY_KEY]: [],
};

const valuesOf = (overrides = {}) => ({
  [BILLING_POLICY_KEY]: { attended: true, no_show: true, cancelled_student: false, cancelled_clinic: false },
  [INSTRUCTOR_EARNINGS_POLICY_KEY]: { attended: true, no_show: true, cancelled_student: false, cancelled_clinic: false },
  [HMO_NON_ATTENDANCE_POLICY_KEY]: 'student_private_rate',
  ...overrides,
});

describe('the billing policies of the settings screens', () => {
  it('reads a missing value as the default', () => {
    assert.deepEqual(readPolicyValue(BILLING_POLICY_KEY, null), { ...DEFAULT_BILLING_POLICY });
    assert.equal(readPolicyValue(HMO_NON_ATTENDANCE_POLICY_KEY, null), 'student_private_rate');
    assert.equal(readPolicyValue(HMO_NON_ATTENDANCE_POLICY_KEY, 'HMO_COVERAGE'), 'hmo_coverage');
    assert.equal(readPolicyValue(HMO_NON_ATTENDANCE_POLICY_KEY, 'something else'), 'student_private_rate');
  });

  it('saves nothing when every policy equals the version in force on the date', () => {
    assert.deepEqual(changedPolicyKeys({ values: valuesOf(), versions: VERSIONS, effectiveDate: '2026-12-10' }), []);
    assert.deepEqual(buildPolicyVersions({ values: valuesOf(), versions: VERSIONS, effectiveDate: '2026-12-10' }), []);
  });

  it('compares with the version in force on the chosen date, not with today\'s', () => {
    // On 15.11 the student policy in force does not charge a no-show, so the edited value is a change.
    assert.deepEqual(changedPolicyKeys({ values: valuesOf(), versions: VERSIONS, effectiveDate: '2026-11-15' }), [BILLING_POLICY_KEY]);
  });

  it('writes a version only for the policy that changed', () => {
    const values = valuesOf({ [HMO_NON_ATTENDANCE_POLICY_KEY]: 'hmo_coverage' });
    assert.deepEqual(buildPolicyVersions({ values, versions: VERSIONS, effectiveDate: '2026-12-10' }), [
      { key: HMO_NON_ATTENDANCE_POLICY_KEY, value: 'hmo_coverage' },
    ]);
  });

  it('needs a date', () => {
    assert.deepEqual(changedPolicyKeys({ values: valuesOf({ [HMO_NON_ATTENDANCE_POLICY_KEY]: 'hmo_coverage' }), versions: VERSIONS, effectiveDate: '' }), []);
  });
});
