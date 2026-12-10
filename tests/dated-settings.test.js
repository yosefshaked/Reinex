// Dated settings (api/_shared/dated-settings.js): the registry, the "as of a date" resolver, the
// finance policies built on it, and the warnings a settings screen shows before saving a version.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import {
  DATED_SETTING_KEYS,
  SINCE_THE_BEGINNING,
  cancelDatedSettingVersion,
  cancelEmployeeSettingVersion,
  isEmployeeSettingKey,
  listEmployeeSettingVersions,
  normalizeSettingVersion,
  resolveEmployeeSettingOnDate,
  checkCancelableVersion,
  isDatedSettingKey,
  listSettingVersions,
  normalizeSettingsHistoryRestoreRow,
  resolveSettingOnDate,
  validateSettingEffectiveDate,
} from '../api/_shared/dated-settings.js';
import {
  DEFAULT_INSTRUCTOR_EARNINGS_POLICY,
  DEFAULT_LEAVE_PAY_POLICY,
  buildFinancePolicies,
  financePoliciesOnDate,
  loadFinancePolicies,
  loadSettingsMap,
  resolveLeavePayMethod,
  validateInstructorEarningsPolicyInput,
  validateBillingConsumptionPolicyInput,
  validateHmoNonAttendanceBillingPolicyInput,
} from '../api/_shared/employee-finance.js';
import { validateLeavePayMethodVersion } from '../api/_shared/leave-pay-method-version.js';
import {
  SINCE_THE_BEGINNING as SCREEN_SINCE_THE_BEGINNING,
  buildDatedSettingWarnings,
  buildDatedSettingsWarnings,
  futureChangeNote,
  mergeVersionHistory,
  nextFutureVersion,
  versionFromLabel,
  versionInForce,
} from '../src/features/settings/lib/dated-setting.js';

const version = (key, effectiveDate, value, createdAt = '2026-01-01T00:00:00Z') => ({
  key, effective_date: effectiveDate, settings_value: value, created_at: createdAt,
});

const ROWS = [
  version('instructor_earnings_policy', '2000-01-01', { no_show: true }),
  version('instructor_earnings_policy', '2026-12-01', { no_show: false }),
  version('leave_pay_policy', '2026-06-01', { default_method: 'legal' }),
];

describe('the registry of dated settings', () => {
  it('names every setting that affects pay or a student charge, and only those', () => {
    assert.deepEqual([...DATED_SETTING_KEYS].sort(), [
      'billing_consumption_policy',
      'hmo_non_attendance_billing_policy',
      'instructor_earnings_policy',
      'leave_entitlement_policy',
      'leave_pay_policy',
    ]);
    assert.equal(isDatedSettingKey('leave_entitlement_policy'), true);
    assert.equal(isDatedSettingKey('leave_pay_policy'), true);
    assert.equal(isDatedSettingKey(' instructor_earnings_policy '), true);
    assert.equal(isDatedSettingKey('billing_consumption_policy'), true);
    assert.equal(isDatedSettingKey('hmo_non_attendance_billing_policy'), true);
    assert.equal(isDatedSettingKey('leave_policy'), false, 'the holiday rules are not dated');
    assert.equal(isDatedSettingKey('session_form_config'), false);
  });

  it('starts first versions on the same date as rates carried over from before rate history', () => {
    assert.equal(SINCE_THE_BEGINNING, '2000-01-01');
    assert.equal(SCREEN_SINCE_THE_BEGINNING, SINCE_THE_BEGINNING);
  });

  it('a dated setting cannot be read from "Settings"', async () => {
    await assert.rejects(() => loadSettingsMap({}, 'org', ['leave_policy', 'leave_pay_policy']), /dated settings/);
  });
});

describe('cancelling a future version', () => {
  const TODAY = '2026-11-18';

  it('only a version that has not started yet can be cancelled, for every dated key', () => {
    for (const key of DATED_SETTING_KEYS) {
      assert.deepEqual(checkCancelableVersion({ key, effectiveDate: '2026-11-19', today: TODAY }), { value: { key, effectiveDate: '2026-11-19' } });
      assert.equal(checkCancelableVersion({ key, effectiveDate: TODAY, today: TODAY }).error, 'dated_version_not_in_future', 'today is in force');
      assert.equal(checkCancelableVersion({ key, effectiveDate: '2026-11-17', today: TODAY }).error, 'dated_version_not_in_future');
      assert.equal(checkCancelableVersion({ key, effectiveDate: SINCE_THE_BEGINNING, today: TODAY }).error, 'dated_version_not_in_future');
    }
  });

  it('refuses a key that is not dated and a missing or bad date', () => {
    assert.equal(checkCancelableVersion({ key: 'session_form_config', effectiveDate: '2027-01-01', today: TODAY }).error, 'invalid_setting_key');
    assert.equal(checkCancelableVersion({ key: 'leave_pay_policy', effectiveDate: '', today: TODAY }).error, 'missing_effective_date');
    assert.equal(checkCancelableVersion({ key: 'leave_pay_policy', effectiveDate: '1.1.2027', today: TODAY }).error, 'invalid_effective_date');
  });

  // A table of SettingsHistory rows behind the chain withOrgScope(...).delete().eq().eq().eq().select().
  function fakeClient(rows) {
    const calls = [];
    return {
      calls,
      from(table) {
        const filters = {};
        const chain = {
          delete() { calls.push(['delete', table]); return chain; },
          eq(column, value) { filters[column] = value; return chain; },
          is(column, value) { filters[column] = value; return chain; },
          select() {
            const hit = rows.filter((row) => Object.entries(filters).every(([column, value]) => row[column] === value));
            for (const row of hit) rows.splice(rows.indexOf(row), 1);
            calls.push(['filters', { ...filters }]);
            return Promise.resolve({ data: hit.map((row) => ({ id: row.id })), error: null });
          },
        };
        return chain;
      },
    };
  }
  const row = (id, key, effectiveDate, orgId = 'org-1') => ({ id, org_id: orgId, key, employee_id: null, effective_date: effectiveDate });

  it('deletes only the future version of that key in that org, through the org scope', async () => {
    const rows = [
      row('past', 'leave_pay_policy', '2026-06-01'),
      row('future', 'leave_pay_policy', '2026-12-01'),
      row('other-key', 'leave_entitlement_policy', '2026-12-01'),
      row('other-org', 'leave_pay_policy', '2026-12-01', 'org-2'),
    ];
    const client = fakeClient(rows);
    const result = await cancelDatedSettingVersion(client, 'org-1', { key: 'leave_pay_policy', effectiveDate: '2026-12-01', today: TODAY });
    assert.equal(result.deleted, 1);
    assert.deepEqual(rows.map((entry) => entry.id), ['past', 'other-key', 'other-org']);
    assert.deepEqual(client.calls.find(([name]) => name === 'filters')[1], { org_id: 'org-1', key: 'leave_pay_policy', employee_id: null, effective_date: '2026-12-01' });
  });

  it('refuses a past or current version without touching the table, and reports a missing one', async () => {
    const rows = [row('past', 'leave_pay_policy', '2026-06-01'), row('now', 'leave_pay_policy', TODAY)];
    const client = fakeClient(rows);
    for (const effectiveDate of ['2026-06-01', TODAY]) {
      const result = await cancelDatedSettingVersion(client, 'org-1', { key: 'leave_pay_policy', effectiveDate, today: TODAY });
      assert.deepEqual([result.error, result.status], ['dated_version_not_in_future', 400]);
    }
    assert.equal(client.calls.length, 0);
    assert.equal(rows.length, 2);
    const missing = await cancelDatedSettingVersion(client, 'org-1', { key: 'leave_pay_policy', effectiveDate: '2027-01-01', today: TODAY });
    assert.deepEqual([missing.error, missing.status], ['version_not_found', 404]);
  });
});

describe('the value in force on a date', () => {
  it('is the latest version on or before the date', () => {
    const on = (date) => resolveSettingOnDate(ROWS, 'instructor_earnings_policy', date)?.settings_value.no_show;
    assert.equal(on('2026-11-30'), true);
    assert.equal(on('2026-12-01'), false, 'the version applies from its own date');
    assert.equal(on('2027-03-01'), false);
  });

  it('is nothing before the first version or for another key', () => {
    assert.equal(resolveSettingOnDate(ROWS, 'leave_pay_policy', '2026-05-31'), null);
    assert.equal(resolveSettingOnDate(ROWS, 'billing_consumption_policy', '2026-12-01'), null);
    assert.equal(resolveSettingOnDate(ROWS, 'leave_pay_policy', 'not-a-date'), null);
  });

  it('two versions on one date resolve to the later created', () => {
    const rows = [
      version('leave_pay_policy', '2026-06-01', { lookback_months: 3 }, '2026-06-01T08:00:00Z'),
      version('leave_pay_policy', '2026-06-01', { lookback_months: 6 }, '2026-06-02T08:00:00Z'),
    ];
    assert.equal(resolveSettingOnDate(rows, 'leave_pay_policy', '2026-06-01').settings_value.lookback_months, 6);
  });

  it('lists a key\'s history newest first', () => {
    assert.deepEqual(
      listSettingVersions(ROWS, 'instructor_earnings_policy').map((row) => row.effective_date),
      ['2026-12-01', '2000-01-01'],
    );
  });

  it('a version needs a date', () => {
    assert.deepEqual(validateSettingEffectiveDate(''), { error: 'missing_effective_date' });
    assert.deepEqual(validateSettingEffectiveDate('1.12.2026'), { error: 'invalid_effective_date' });
    assert.deepEqual(validateSettingEffectiveDate('2026-12-01'), { value: '2026-12-01' });
  });
});

describe('finance policies as of a date', () => {
  it('resolves the dated policies per date and keeps the plain ones', () => {
    const policies = buildFinancePolicies({
      asOf: '2026-11-15',
      settingsMap: { leave_policy: { holiday_rules: [{ id: 'h1' }] } },
      datedRows: [
        ...ROWS,
        version('billing_consumption_policy', '2000-01-01', { attended: true, no_show: false }),
        version('billing_consumption_policy', '2026-12-01', { attended: true, no_show: true }),
        version('hmo_non_attendance_billing_policy', '2026-12-01', 'copay_only'),
      ],
    });
    assert.equal(policies.asOfDate, '2026-11-15');
    assert.equal(policies.instructorEarningsPolicy.no_show, true);
    assert.equal(policies.onDate('2026-12-02').instructorEarningsPolicy.no_show, false);
    assert.equal(policies.billingConsumptionPolicy.no_show, false, 'a later version does not reach back');
    assert.equal(policies.onDate('2026-12-02').billingConsumptionPolicy.no_show, true);
    assert.equal(policies.hmoNonAttendanceBillingPolicy, 'student_private_rate', 'no version yet: the default');
    assert.equal(policies.onDate('2026-12-01').hmoNonAttendanceBillingPolicy, 'copay_only');
    assert.equal(policies.onDate('2026-12-02').leavePolicy.holiday_rules.length, 1, 'the plain one is the same on every date');
    assert.equal(financePoliciesOnDate(policies, '2026-12-02').asOfDate, '2026-12-02');
    // A lesson instant resolves by its Israel date: 23:30Z on 30.11 is 1.12 in Israel.
    assert.equal(financePoliciesOnDate(policies, '2026-11-30T23:30:00Z').instructorEarningsPolicy.no_show, false);
  });

  it('falls back to the defaults when a key has no version', () => {
    const policies = buildFinancePolicies({ asOf: '2026-11-15' });
    assert.deepEqual(policies.instructorEarningsPolicy, { ...DEFAULT_INSTRUCTOR_EARNINGS_POLICY });
    assert.deepEqual(policies.leavePayPolicy, { ...DEFAULT_LEAVE_PAY_POLICY });
  });

  it('a plain policies object is the same on every date', () => {
    const plain = { instructorEarningsPolicy: { no_show: true } };
    assert.equal(financePoliciesOnDate(plain, '2026-12-02'), plain);
  });

  it('the loader needs an as-of date: "now" is passed as today, never assumed', async () => {
    await assert.rejects(() => loadFinancePolicies({}, 'org'), /as-of date/);
    await assert.rejects(() => loadFinancePolicies({}, 'org', { asOf: '2026-11-15T10:00:00Z' }), /as-of date/);
  });

  it('checks an earnings policy before it is stored', () => {
    assert.deepEqual(validateInstructorEarningsPolicyInput({ no_show: false }).value, { ...DEFAULT_INSTRUCTOR_EARNINGS_POLICY, no_show: false });
    assert.deepEqual(validateInstructorEarningsPolicyInput({ no_show: 'yes' }), { error: 'invalid_instructor_earnings_policy' });
    assert.deepEqual(validateInstructorEarningsPolicyInput([]), { error: 'invalid_instructor_earnings_policy' });
  });

  it('checks the student billing policies before they are stored', () => {
    assert.deepEqual(validateBillingConsumptionPolicyInput({ no_show: true }).value, {
      attended: true, no_show: true, cancelled_student: false, cancelled_clinic: false,
    });
    assert.deepEqual(validateBillingConsumptionPolicyInput({ no_show: 'yes' }), { error: 'invalid_billing_consumption_policy' });
    assert.deepEqual(validateBillingConsumptionPolicyInput('copay_only'), { error: 'invalid_billing_consumption_policy' });
    assert.deepEqual(validateHmoNonAttendanceBillingPolicyInput('hmo_coverage'), { error: 'invalid_hmo_non_attendance_billing_policy' }, 'replaced by copay_only (migration 0011)');
    assert.deepEqual(validateHmoNonAttendanceBillingPolicyInput('copay_only'), { value: 'copay_only' });
    assert.deepEqual(validateHmoNonAttendanceBillingPolicyInput(' Student_Private_Rate '), { value: 'student_private_rate' });
    assert.deepEqual(validateHmoNonAttendanceBillingPolicyInput('other'), { error: 'invalid_hmo_non_attendance_billing_policy' });
  });

  it('reads the HMO policy as the settings API stores it: a plain string, or JSON-encoded twice in an older row', () => {
    const plain = buildFinancePolicies({ asOf: '2026-12-01', datedRows: [version('hmo_non_attendance_billing_policy', '2000-01-01', 'copay_only')] });
    const encoded = buildFinancePolicies({ asOf: '2026-12-01', datedRows: [version('hmo_non_attendance_billing_policy', '2000-01-01', '"copay_only"')] });
    assert.equal(plain.hmoNonAttendanceBillingPolicy, 'copay_only');
    assert.equal(encoded.hmoNonAttendanceBillingPolicy, 'copay_only');
  });
});

describe('the settings screen pattern', () => {
  const versions = [
    { effective_date: '2026-12-01', settings_value: {} },
    { effective_date: '2000-01-01', settings_value: {} },
  ];

  it('finds the version in force on a date, as the server does', () => {
    assert.equal(versionInForce(versions, '2026-11-30').effective_date, '2000-01-01');
    assert.equal(versionInForce(versions, '2026-12-01').effective_date, '2026-12-01');
    assert.equal(versionInForce([], '2026-12-01'), null);
  });

  it('labels the carried-over first version as "since the beginning"', () => {
    assert.equal(versionFromLabel(versions[1]), 'מאז ההתחלה');
    assert.equal(versionFromLabel(versions[0]), 'מ-01.12.2026');
  });

  it('warns that a back-dated version recomputes pay already shown', () => {
    const today = '2026-12-10';
    assert.deepEqual(buildDatedSettingWarnings({ versions, effectiveDate: today, today }), []);
    const backDated = buildDatedSettingWarnings({ versions, effectiveDate: '2026-11-01', today });
    assert.equal(backDated.length, 2);
    assert.match(backDated[0], /ימים שכבר עברו/);
    assert.match(backDated[1], /לפני ההגדרה הנוכחית \(מ-01.12.2026\)/);
    assert.match(buildDatedSettingWarnings({ versions, effectiveDate: '2026-12-01', today }).at(-1), /השמירה תחליף אותה/);
  });
});

describe('the note on a setting that will change', () => {
  const versions = [
    { effective_date: '2000-01-01' },
    { effective_date: '2026-11-18' },
    { effective_date: '2027-02-01' },
    { effective_date: '2026-12-15' },
  ];

  it('names the nearest future version, and nothing when there is none', () => {
    assert.equal(nextFutureVersion(versions, '2026-11-18').effective_date, '2026-12-15');
    assert.equal(futureChangeNote(versions, '2026-11-18'), 'ישתנה ב-15.12.2026');
    assert.equal(futureChangeNote(versions, '2027-02-01'), '');
    assert.equal(futureChangeNote([], '2026-11-18'), '');
    assert.equal(nextFutureVersion(null, '2026-11-18'), null);
  });
});

describe('one screen that saves two dated settings from one date', () => {
  const entitlementVersions = [
    { effective_date: '2026-12-01', settings_value: { mode: 'fixed' }, created_at: '2026-12-01T08:00:00Z' },
  ];
  const payVersions = [
    { effective_date: '2026-12-01', settings_value: { default_method: 'legal' }, created_at: '2026-12-01T08:00:01Z' },
    { effective_date: '2000-01-01', settings_value: { default_method: 'legal' }, created_at: '2026-01-01T00:00:00Z' },
  ];
  const parts = (entitlementChanged, payChanged) => [
    { key: 'leave_entitlement_policy', label: 'ימי חופשה', versions: entitlementVersions, changed: entitlementChanged, pastDateWarning: 'שנים שכבר עברו', describeVersion: () => 'כמות קבועה' },
    { key: 'leave_pay_policy', label: 'תשלום', versions: payVersions, changed: payChanged, pastDateWarning: 'ימי חופשה שכבר היו', describeVersion: () => 'ממוצע מומלץ' },
  ];
  const today = '2026-12-10';

  it('warns only for a key that will get a new version, each past date in its own words', () => {
    assert.deepEqual(buildDatedSettingsWarnings({ parts: parts(false, false), effectiveDate: '2026-11-01', today }), []);
    assert.deepEqual(buildDatedSettingsWarnings({ parts: parts(true, false), effectiveDate: today, today }), []);
    const onlyPay = buildDatedSettingsWarnings({ parts: parts(false, true), effectiveDate: '2026-11-01', today });
    assert.equal(onlyPay[0], 'ימי חופשה שכבר היו');
    assert.match(onlyPay[1], /^תשלום: ההגדרה תיכנס לפני ההגדרה הנוכחית/);
    const both = buildDatedSettingsWarnings({ parts: parts(true, true), effectiveDate: '2026-11-01', today });
    assert.deepEqual(both.slice(0, 1), ['שנים שכבר עברו']);
    assert.ok(both.includes('ימי חופשה שכבר היו'));
    assert.ok(both.some((warning) => warning.startsWith('ימי חופשה: ההגדרה תיכנס לפני')));
  });

  it('names the key in the "replaces" warning and does not repeat a warning', () => {
    const both = buildDatedSettingsWarnings({ parts: parts(true, true), effectiveDate: '2026-12-01', today });
    assert.deepEqual(both.filter((warning) => warning.includes('תחליף')), ['ימי חופשה: כבר קיימת הגדרה מהתאריך הזה. השמירה תחליף אותה.', 'תשלום: כבר קיימת הגדרה מהתאריך הזה. השמירה תחליף אותה.']);
    const single = buildDatedSettingsWarnings({ parts: [parts(true, true)[0]], effectiveDate: '2026-12-01', today });
    assert.deepEqual(single.filter((warning) => warning.includes('תחליף')), ['כבר קיימת הגדרה מהתאריך הזה. השמירה תחליף אותה.'], 'one key: no label');
  });

  it('lists the versions of both keys in one history, newest first and labelled', () => {
    const rows = mergeVersionHistory(parts(false, false));
    assert.deepEqual(rows.map((row) => [row.key, row.label, row.text, row.version.effective_date]), [
      ['leave_entitlement_policy', 'ימי חופשה', 'כמות קבועה', '2026-12-01'],
      ['leave_pay_policy', 'תשלום', 'ממוצע מומלץ', '2026-12-01'],
      ['leave_pay_policy', 'תשלום', 'ממוצע מומלץ', '2000-01-01'],
    ]);
    assert.deepEqual(mergeVersionHistory([]), []);
  });
});

describe('an employee\'s own leave pay method as a dated setting', () => {
  const method = (employeeId, effectiveDate, value) => ({
    key: 'leave_pay_method', employee_id: employeeId, effective_date: effectiveDate, settings_value: { method: value },
  });
  const rows = [
    method('dana', '2000-01-01', 'legal'),
    method('dana', '2026-10-15', 'fixed_rate'),
    method('omer', '2000-01-01', 'avg_hourly_x_avg_day_hours'),
    { key: 'leave_pay_policy', employee_id: null, effective_date: '2000-01-01', settings_value: { default_method: 'legal' } },
  ].map(normalizeSettingVersion);

  it('is an employee key, never an organisation key', () => {
    assert.equal(isEmployeeSettingKey('leave_pay_method'), true);
    assert.equal(isDatedSettingKey('leave_pay_method'), false);
    assert.equal(isEmployeeSettingKey('leave_pay_policy'), false);
  });

  it('each leave day is valued by the version in force on that day, per employee', () => {
    const on = (employeeId, date) => resolveEmployeeSettingOnDate(rows, 'leave_pay_method', employeeId, date)?.settings_value.method;
    assert.equal(on('dana', '2026-10-14'), 'legal');
    assert.equal(on('dana', '2026-10-15'), 'fixed_rate');
    assert.equal(on('omer', '2026-10-20'), 'avg_hourly_x_avg_day_hours');
    assert.equal(on('nobody', '2026-10-20'), undefined);
  });

  it('the employee method wins on the day it is in force, otherwise the organisation default on that day', () => {
    const dana = { id: 'dana', leave_pay_method_versions: rows };
    const policy = { default_method: 'avg_hourly_x_avg_day_hours' };
    assert.equal(resolveLeavePayMethod(dana, policy, '2026-10-14'), 'legal');
    assert.equal(resolveLeavePayMethod(dana, policy, '2026-10-15'), 'fixed_rate');
    // Before the first version (or without any) the organisation's policy in force on that day decides.
    const early = { id: 'dana', leave_pay_method_versions: [method('dana', '2026-10-15', 'fixed_rate')].map(normalizeSettingVersion) };
    assert.equal(resolveLeavePayMethod(early, policy, '2026-10-01'), 'avg_hourly_x_avg_day_hours');
    // A version that says "follow the organisation" (null) falls back too.
    const follow = { id: 'dana', leave_pay_method_versions: [method('dana', '2000-01-01', null)].map(normalizeSettingVersion) };
    assert.equal(resolveLeavePayMethod(follow, { default_method: 'legal' }, '2026-10-01'), 'legal');
  });

  it('lists one employee\'s versions newest first', () => {
    assert.deepEqual(listEmployeeSettingVersions(rows, 'leave_pay_method', 'dana').map((entry) => entry.effective_date), ['2026-10-15', '2000-01-01']);
  });

  it('validates a version about to be saved', () => {
    assert.deepEqual(validateLeavePayMethodVersion({ method: 'Legal', effectiveDate: '2026-12-01' }), { value: { method: 'legal', effectiveDate: '2026-12-01' } });
    assert.deepEqual(validateLeavePayMethodVersion({ method: '', effectiveDate: '2026-12-01' }), { value: { method: null, effectiveDate: '2026-12-01' } });
    assert.equal(validateLeavePayMethodVersion({ method: 'monthly', effectiveDate: '2026-12-01' }).error, 'invalid_leave_pay_method');
    assert.equal(validateLeavePayMethodVersion({ method: 'legal', effectiveDate: '' }).error, 'missing_effective_date');
    assert.equal(validateLeavePayMethodVersion({ method: 'legal', effectiveDate: '1.12.2026' }).error, 'invalid_effective_date');
  });

  it('cancels only that employee\'s future version', async () => {
    const table = [
      { id: 'a', org_id: 'org-1', key: 'leave_pay_method', employee_id: 'dana', effective_date: '2026-12-01' },
      { id: 'b', org_id: 'org-1', key: 'leave_pay_method', employee_id: 'omer', effective_date: '2026-12-01' },
    ];
    const client = {
      from() {
        const filters = {};
        const chain = {
          delete() { return chain; },
          eq(column, value) { filters[column] = value; return chain; },
          is(column, value) { filters[column] = value; return chain; },
          select() {
            const hit = table.filter((r) => Object.entries(filters).every(([c, v]) => r[c] === v));
            for (const r of hit) table.splice(table.indexOf(r), 1);
            return Promise.resolve({ data: hit.map((r) => ({ id: r.id })), error: null });
          },
        };
        return chain;
      },
    };
    const result = await cancelEmployeeSettingVersion(client, 'org-1', { employeeId: 'dana', key: 'leave_pay_method', effectiveDate: '2026-12-01', today: '2026-11-18' });
    assert.equal(result.deleted, 1);
    assert.deepEqual(table.map((r) => r.id), ['b']);
    const past = await cancelEmployeeSettingVersion(client, 'org-1', { employeeId: 'omer', key: 'leave_pay_method', effectiveDate: '2026-11-01', today: '2026-11-18' });
    assert.equal(past.error, 'dated_version_not_in_future');
  });
});

describe('migration 0002 copies the legacy rates before dropping them', () => {
  const sql = readFileSync(new URL('../database/migrations/0002_remove_legacy_rate_columns.sql', import.meta.url), 'utf8');
  const dropAt = sql.indexOf('ALTER TABLE public."Employees"\n  DROP COLUMN'.replace(/\n/g, sql.includes('\r\n') ? '\r\n' : '\n'));

  it('copies each legacy column into RateHistory with the pay basis the rate-history change used, before the drop', () => {
    assert.ok(dropAt > 0);
    for (const [column, basis] of [['current_rate', 'attendance_hourly'], ['monthly_salary_amount', 'monthly_salary'], ['leave_fixed_day_rate', 'leave_day'], ['base_rate', 'lesson_hourly']]) {
      const copyAt = sql.indexOf(`'${basis}'`);
      assert.ok(copyAt > 0 && copyAt < dropAt, `${column} -> ${basis} is copied before the drop`);
      assert.match(sql, new RegExp(`column_name = '${column}'`), `${column} copy is guarded by an information_schema check`);
    }
    assert.match(sql, /'source', 'backfill_2026_09'/);
    assert.equal((sql.match(/AND NOT EXISTS/g) || []).length, 4, 'a row is added only where no equivalent one exists');
    assert.doesNotMatch(sql, /No value is moved/);
  });
});

describe('SettingsHistory foreign keys (migrations/0007)', () => {
  const migration = readFileSync(new URL('../database/migrations/0007_settings_history_foreign_keys.sql', import.meta.url), 'utf8');
  const snapshot = readFileSync(new URL('../database/setup-sql.js', import.meta.url), 'utf8');

  it('turns the all-zero organisation employee into NULL and keeps one version per org, key, employee and date', () => {
    assert.match(migration, /SET "employee_id" = NULL\s+WHERE "employee_id" = '00000000-0000-0000-0000-000000000000'/);
    assert.match(migration, /settings_history_version_uidx[\s\S]*NULLS NOT DISTINCT/);
    assert.match(snapshot, /settings_history_version_uidx[\s\S]{0,140}NULLS NOT DISTINCT/);
  });

  it('references the employee and the author, in the migration and the snapshot', () => {
    for (const sql of [migration, snapshot]) {
      assert.match(sql, /"SettingsHistory_employee_id_fkey"[\s\S]{0,80}REFERENCES public\."Employees"\("id"\)/);
      assert.match(sql, /"SettingsHistory_created_by_fkey"[\s\S]{0,80}REFERENCES auth\.users\("id"\) ON DELETE SET NULL/);
    }
    assert.doesNotMatch(snapshot, /"employee_id" uuid NOT NULL DEFAULT '00000000/);
  });

  it('restores an old backup\'s organisation version with a NULL employee and leaves the rest alone', () => {
    const old = { id: 'v1', key: 'leave_pay_policy', employee_id: '00000000-0000-0000-0000-000000000000' };
    assert.equal(normalizeSettingsHistoryRestoreRow(old).employee_id, null);
    const own = { id: 'v2', key: 'leave_pay_method', employee_id: 'dana' };
    assert.equal(normalizeSettingsHistoryRestoreRow(own), own);
  });
});
