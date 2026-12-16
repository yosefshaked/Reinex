// @ts-check
/* eslint-env node */
/**
 * The calendar's effect on billing (stage 7): a change of a participant's status moves the live
 * charge and writes nothing. The lesson dialog's preview reads `projectParticipantCharge`; the
 * wallet and the HMO pipeline read the same engine (`computeLiveCharges`). The database side is
 * proven by tests/integration/billing-facts.test.js, the flows by the tester scenarios
 * `client-wallet`, `charge-waiver` and `hmo-claiming`.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { computeLiveCharges, projectParticipantCharge } from '../api/_shared/billing-facts.js';
import { buildFinancePolicies } from '../api/_shared/employee-finance.js';

const NOW = new Date('2026-05-01T12:00:00Z');

function makeFacts({ status = 'attended', authorized = true, waivedAt = null } = {}) {
  return {
    participants: [{
      id: 'participant-1', student_id: 'student-1', client_profile_id: 'client-1', participant_status: status,
      charge_waived_at: waivedAt, lesson_instance_id: 'instance-1', datetime_start: '2026-04-26T13:30:00.000Z',
      duration_minutes: 45, instance_status: status === 'scheduled' ? 'scheduled' : 'completed', service_id: 'svc-1', in_period: true,
    }],
    authorizations: authorized ? [{
      id: 'auth-1', student_id: 'student-1', service_id: 'svc-1', provider_track_id: 'track-1', authorized_lessons: 10,
      valid_from: '2026-01-01', expires_at: '2026-12-31', status: 'active', post_coverage_policy: null,
      covered_customer_charge_amount: null, covered_insurer_claim_amount: null, post_coverage_customer_charge_amount: null,
      track_post_coverage_policy: 'service_default',
    }] : [],
    submissions: [],
    clientPriceRows: [],
    servicePriceRows: [{ service_id: 'svc-1', effective_date: '2000-01-01', amount: 9500 }],
    trackPriceRows: [{ track_id: 'track-1', effective_date: '2000-01-01', customer_charge_amount: 4500, insurer_claim_amount: 5000, post_coverage_customer_charge_amount: null }],
    policies: buildFinancePolicies({ asOf: '2026-04-26' }),
  };
}

const charged = (charge) => (charge?.counted ? charge.amount : 0);

describe('finance/calendar: a status change moves the live charge', () => {
  it('an ended HMO lesson counts unmarked until it is marked; a clinic cancellation removes the copay and the claim', () => {
    const facts = makeFacts({ status: 'scheduled' });
    const toAttended = projectParticipantCharge(facts, 'participant-1', { participantStatus: 'attended', instanceStatus: 'completed' }, { now: NOW });
    assert.deepEqual([charged(toAttended.before), toAttended.before.unmarked], [4500, true]);
    assert.deepEqual([charged(toAttended.after), toAttended.after.unmarked, toAttended.after.hmo_claim_amount], [4500, false, 5000]);

    const toCancelled = projectParticipantCharge(makeFacts({ status: 'attended' }), 'participant-1', {
      participantStatus: 'cancelled_clinic', instanceStatus: 'completed',
    }, { now: NOW });
    assert.equal(charged(toCancelled.before), 4500);
    assert.equal(charged(toCancelled.after), 0);
    assert.equal(toCancelled.after?.hmo_claimable || false, false);
  });

  it('a private lesson (no authorization) is charged the service price once attended', () => {
    const { charges } = computeLiveCharges(makeFacts({ authorized: false }), { now: NOW });
    assert.deepEqual(charges.map((charge) => [charge.lesson_participant_id, charged(charge)]), [['participant-1', 9500]]);
  });

  it('a waived absence is not charged', () => {
    const facts = makeFacts({ status: 'no_show', authorized: false });
    const waived = projectParticipantCharge(facts, 'participant-1', {
      participantStatus: 'no_show', chargeWaivedAt: '2026-04-27T08:00:00.000Z', instanceStatus: 'completed',
    }, { now: NOW });
    assert.equal(charged(waived.after), 0);
  });
});
