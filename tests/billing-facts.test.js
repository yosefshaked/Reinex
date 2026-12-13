/**
 * computeLiveCharges over facts shaped as billing_charge_facts returns them (stage 7 S5). The rows
 * outside the period only count HMO slots: they never get a charge. The database side is proven by
 * tests/integration/billing-facts.test.js.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { computeLiveCharges } from '../api/_shared/billing-facts.js';
import { buildFinancePolicies } from '../api/_shared/employee-finance.js';

const NOW = new Date('2027-06-01T12:00:00Z');

function row(id, datetimeStart, { inPeriod = true, status = 'attended', student = 'st-1', client = 'cp-1', waived = null } = {}) {
  return {
    id, student_id: student, client_profile_id: client, participant_status: status, charge_waived_at: waived,
    lesson_instance_id: `li-${id}`, datetime_start: datetimeStart, duration_minutes: 45, instance_status: 'completed',
    service_id: 'svc-1', in_period: inPeriod,
  };
}

const facts = {
  participants: [
    row('nov', '2026-11-10T08:00:00Z', { inPeriod: false }),
    row('jan', '2027-01-10T08:00:00Z'),
  ],
  authorizations: [{
    id: 'auth-1', student_id: 'st-1', service_id: 'svc-1', provider_track_id: 'tr-1', authorized_lessons: 1,
    valid_from: '2026-09-01', expires_at: '2027-08-31', status: 'active', post_coverage_policy: null,
    covered_customer_charge_amount: null, covered_insurer_claim_amount: null, post_coverage_customer_charge_amount: null,
    track_post_coverage_policy: 'service_default',
  }],
  submissions: [],
  clientPriceRows: [],
  servicePriceRows: [{ service_id: 'svc-1', effective_date: '2000-01-01', amount: 18000 }],
  trackPriceRows: [{ track_id: 'tr-1', effective_date: '2000-01-01', customer_charge_amount: 4500, insurer_claim_amount: 5000, post_coverage_customer_charge_amount: null }],
  policies: buildFinancePolicies({ asOf: '2027-06-01' }),
};

test('a row outside the period takes its slot but gets no charge; the period row follows the track policy after the quota', () => {
  const { charges, months } = computeLiveCharges(facts, { now: NOW });
  assert.deepEqual(charges.map((charge) => charge.lesson_participant_id), ['jan']);
  assert.equal(charges[0].coverage_status, 'post_coverage');
  // The authorization has no post-coverage policy of its own: the track's (service_default) applies.
  assert.equal(charges[0].price_source, 'service');
  assert.equal(charges[0].amount, 18000);
  assert.deepEqual(months.get('2027-01'), { amount: 18000, count: 1, unmarked_amount: 0 });
});

test('a line already submitted keeps its slot, and the amounts follow the track on the lesson date', () => {
  const { charges } = computeLiveCharges({
    ...facts,
    submissions: [{ lesson_participant_id: 'jan', hmo_authorization_id: 'auth-1', submitted_at: '2027-02-01T08:00:00Z' }],
  }, { now: NOW });
  assert.equal(charges[0].coverage_status, 'covered');
  assert.equal(charges[0].amount, 4500);
  assert.equal(charges[0].hmo_claim_amount, 5000);
});
