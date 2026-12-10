// The lesson billing policies as the settings screens edit them. Three dated settings (read as of the
// lesson's date on the server, api/_shared/dated-settings.js) saved together from one date:
//   * billing_consumption_policy        - which participant outcomes charge the student;
//   * instructor_earnings_policy        - which participant outcomes pay the instructor;
//   * hmo_non_attendance_billing_policy - what an HMO student who did not attend pays.
// A save adds a version only for a key whose value differs from the version in force on that date.
// Keep it free of React and '@/...' path aliases so node:test can import it directly.
import { versionInForce } from '../../settings/lib/dated-setting.js';

export const BILLING_POLICY_KEY = 'billing_consumption_policy';
export const INSTRUCTOR_EARNINGS_POLICY_KEY = 'instructor_earnings_policy';
export const HMO_NON_ATTENDANCE_POLICY_KEY = 'hmo_non_attendance_billing_policy';

export const BILLING_POLICY_KEYS = Object.freeze([
  BILLING_POLICY_KEY,
  INSTRUCTOR_EARNINGS_POLICY_KEY,
  HMO_NON_ATTENDANCE_POLICY_KEY,
]);

export const PARTICIPANT_OUTCOMES = Object.freeze(['attended', 'no_show', 'cancelled_student', 'cancelled_clinic']);

export const DEFAULT_BILLING_POLICY = Object.freeze({
  attended: true,
  no_show: false,
  cancelled_student: false,
  cancelled_clinic: false,
});

export const DEFAULT_INSTRUCTOR_EARNINGS_POLICY = Object.freeze({
  attended: true,
  no_show: true,
  cancelled_student: false,
  cancelled_clinic: false,
});

export const HMO_NON_ATTENDANCE_POLICIES = Object.freeze(['student_private_rate', 'hmo_coverage']);
export const DEFAULT_HMO_NON_ATTENDANCE_POLICY = 'student_private_rate';

const DEFAULTS = Object.freeze({
  [BILLING_POLICY_KEY]: DEFAULT_BILLING_POLICY,
  [INSTRUCTOR_EARNINGS_POLICY_KEY]: DEFAULT_INSTRUCTOR_EARNINGS_POLICY,
  [HMO_NON_ATTENDANCE_POLICY_KEY]: DEFAULT_HMO_NON_ATTENDANCE_POLICY,
});

function readOutcomePolicy(value, defaults) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : defaults;
  return Object.fromEntries(PARTICIPANT_OUTCOMES.map((status) => [status, Boolean(source[status] ?? defaults[status])]));
}

function readHmoPolicy(value) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return HMO_NON_ATTENDANCE_POLICIES.includes(text) ? text : DEFAULT_HMO_NON_ATTENDANCE_POLICY;
}

/** A stored value of one of the keys as the screen edits it (defaults fill what is missing). */
export function readPolicyValue(key, value) {
  if (key === HMO_NON_ATTENDANCE_POLICY_KEY) return readHmoPolicy(value);
  return readOutcomePolicy(value, DEFAULTS[key] || DEFAULT_BILLING_POLICY);
}

function samePolicyValue(key, left, right) {
  if (key === HMO_NON_ATTENDANCE_POLICY_KEY) return readHmoPolicy(left) === readHmoPolicy(right);
  return PARTICIPANT_OUTCOMES.every((status) => Boolean(left?.[status]) === Boolean(right?.[status]));
}

/**
 * Which keys get a new version when the screen saves from `effectiveDate`: those whose edited value
 * differs from the version in force on that date (or from the default when there is none).
 *
 * @param {{ values: Record<string, any>, versions: Record<string, any[]>, effectiveDate: string }} params
 * @returns {string[]}
 */
export function changedPolicyKeys({ values = {}, versions = {}, effectiveDate }) {
  if (!effectiveDate) return [];
  return BILLING_POLICY_KEYS.filter((key) => {
    const baseline = readPolicyValue(key, versionInForce(versions[key], effectiveDate)?.settings_value ?? null);
    return !samePolicyValue(key, readPolicyValue(key, values[key]), baseline);
  });
}

/** The versions a save writes: [{ key, value }] for each changed key. */
export function buildPolicyVersions({ values = {}, versions = {}, effectiveDate }) {
  return changedPolicyKeys({ values, versions, effectiveDate })
    .map((key) => ({ key, value: readPolicyValue(key, values[key]) }));
}

/** One stored outcome policy in a few words, with the outcome labels the screen uses. */
export function describeOutcomePolicyVersion(version, labels, { yes, none }) {
  const policy = readOutcomePolicy(version?.settings_value, DEFAULT_BILLING_POLICY);
  const listed = PARTICIPANT_OUTCOMES.filter((status) => policy[status]).map((status) => labels?.[status] || status);
  return listed.length ? `${yes}: ${listed.join(', ')}` : none;
}

export const HMO_NON_ATTENDANCE_LABELS = Object.freeze({
  student_private_rate: 'חיוב פרטי לתלמיד',
  hmo_coverage: 'לפי פיצול גורם מממן',
});
