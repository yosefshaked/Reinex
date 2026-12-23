// A client's status by date (api/_shared/client-status.js), stage 7 S2 of
// docs/plans/finance/student-billing-live.md. Written first (S0): the status lives in
// client_settings_history and today's code has neither the table nor the module, so these fail
// until S2. The status is "active" or "inactive" from an effective date; a temporary suspension is
// an "inactive" row followed by a later "active" row.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  CLIENT_STATUS_KEY,
  clientStatusOnDate,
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

