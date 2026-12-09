// A client's status by date (api/_shared/client-status.js), stage 7 S2 of
// docs/plans/finance/student-billing-live.md. Written first (S0): the status lives in
// client_settings_history and today's code has neither the table nor the module, so these fail
// until S2. The status is "active" or "inactive" from an effective date; a temporary suspension is
// an "inactive" row followed by a later "active" row.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CLIENT_STATUS_KEY,
  buildOpeningStatusRow,
  clientStatusOnDate,
  describeClientStatus,
  filterStudentsActiveOnDate,
} from '../api/_shared/client-status.js';

const CLIENT = 'client-1';

function statusRow(effectiveDate, value, clientProfileId = CLIENT) {
  return { client_profile_id: clientProfileId, setting_key: CLIENT_STATUS_KEY, effective_date: effectiveDate, settings_value: value };
}

// The owner's example: suspended on 1.11.26 and reactivated on 1.12.26, with a Monday lesson.
const SUSPENDED_NOVEMBER = [
  statusRow('2026-11-01', 'inactive'),
  statusRow('2026-12-01', 'active'),
];

describe('clientStatusOnDate', () => {
  it('is active when the client has no status rows', () => {
    assert.equal(clientStatusOnDate([], '2026-11-02'), 'active');
  });

  it('follows the owner\'s example: the last lesson is on 26.10 and the first one back on 7.12', () => {
    const mondays = ['2026-10-26', '2026-11-02', '2026-11-30', '2026-12-07'];
    assert.deepEqual(
      mondays.map((date) => clientStatusOnDate(SUSPENDED_NOVEMBER, date)),
      ['active', 'inactive', 'inactive', 'active'],
    );
  });

  it('keeps a client active until a suspension that starts in the future', () => {
    const rows = [statusRow('2026-12-20', 'inactive')];
    assert.equal(clientStatusOnDate(rows, '2026-12-08'), 'active');
    assert.equal(clientStatusOnDate(rows, '2026-12-20'), 'inactive');
  });

  it('reads only the rows of the client asked about', () => {
    const rows = [statusRow('2026-11-01', 'inactive', 'other-client')];
    assert.equal(clientStatusOnDate(rows, '2026-11-02', CLIENT), 'active');
  });
});

describe('describeClientStatus: how a template shows the student', () => {
  it('shows a temporary suspension with its return date', () => {
    assert.deepEqual(describeClientStatus(SUSPENDED_NOVEMBER, '2026-11-15'), { state: 'suspended', returns_on: '2026-12-01' });
  });

  it('shows an inactive client with no return date as inactive', () => {
    assert.deepEqual(describeClientStatus([statusRow('2026-11-01', 'inactive')], '2026-11-15'), { state: 'inactive', returns_on: null });
  });

  it('shows an active client as active, even with a suspension ahead', () => {
    assert.deepEqual(describeClientStatus([statusRow('2026-12-20', 'inactive')], '2026-12-08'), { state: 'active', returns_on: null });
  });
});

describe('filterStudentsActiveOnDate: lesson generation skips a student who is not active', () => {
  const students = [
    { id: 'student-1', client_profile_id: CLIENT },
    { id: 'student-2', client_profile_id: 'client-2' },
  ];

  it('drops a suspended student on a date inside the suspension and keeps the rest', () => {
    const ids = filterStudentsActiveOnDate(students, SUSPENDED_NOVEMBER, '2026-11-02').map((student) => student.id);
    assert.deepEqual(ids, ['student-2']);
  });

  it('keeps the suspended student on the first date back', () => {
    const ids = filterStudentsActiveOnDate(students, SUSPENDED_NOVEMBER, '2026-12-07').map((student) => student.id);
    assert.deepEqual(ids, ['student-1', 'student-2']);
  });
});

describe('buildOpeningStatusRow: a profile inactive today when client_profiles.is_active is removed', () => {
  it('records "inactive" from the beginning, noted as carried over, with no invented suspension date', () => {
    const row = buildOpeningStatusRow({ id: CLIENT, org_id: 'org-1', is_active: false });
    assert.equal(row.client_profile_id, CLIENT);
    assert.equal(row.org_id, 'org-1');
    assert.equal(row.setting_key, CLIENT_STATUS_KEY);
    assert.equal(row.settings_value, 'inactive');
    assert.equal(row.effective_date, '2000-01-01');
    assert.match(row.notes, /is_active/);
  });

  it('writes nothing for an active profile', () => {
    assert.equal(buildOpeningStatusRow({ id: CLIENT, org_id: 'org-1', is_active: true }), null);
  });
});
