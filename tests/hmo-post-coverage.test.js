import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { resolveLessonCoverageDecision } from '../api/_shared/hmo.js';
import { createMockSupabaseClient } from './support/mock-supabase-client.js';

const ORG = '11111111-1111-4111-8111-111111111111';

function clientWith({ authorizationAmount, trackAmount }) {
  return createMockSupabaseClient({
    hmo_providers: [{ id: 'hmo-1', org_id: ORG, name: 'קופה', is_active: true }],
    hmo_provider_tracks: [{
      id: 'track-1', org_id: ORG, provider_id: 'hmo-1', service_id: 'svc-1', name: 'מסלול', is_active: true,
      default_customer_charge_amount: 4500, default_insurer_claim_amount: 5000,
      default_post_coverage_policy: 'explicit_customer_charge',
      default_post_coverage_customer_charge_amount: trackAmount,
    }],
    hmo_authorizations: [{
      id: 'auth-1', org_id: ORG, student_id: 'student-1', service_id: 'svc-1', provider_id: 'hmo-1',
      provider_track_id: 'track-1', authorized_lessons: 1, status: 'active',
      covered_customer_charge_amount: 4500, covered_insurer_claim_amount: 5000,
      post_coverage_policy: 'explicit_customer_charge',
      post_coverage_customer_charge_amount: authorizationAmount,
      created_at: '2026-01-01T00:00:00Z',
    }],
    // One covered lesson already used the single authorized lesson.
    ledger_transactions: [{
      id: 'tx-1', org_id: ORG, hmo_authorization_id: 'auth-1', lesson_participant_id: 'part-0', source_type: 'lesson_charge',
    }],
  });
}

const decide = (client) => resolveLessonCoverageDecision(client, {
  orgId: ORG, studentId: 'student-1', serviceId: 'svc-1', lessonDate: '2026-03-01', lessonParticipantId: 'part-1',
});

describe('the price after an HMO authorization is used up', () => {
  it('is the amount stored on the authorization, whatever the track says today', async () => {
    const decision = await decide(clientWith({ authorizationAmount: 8000, trackAmount: 9900 }));
    assert.equal(decision.status, 'post_coverage');
    assert.equal(decision.post_coverage_customer_charge_amount, 8000);
  });

  it('is never read from the track: an authorization without one is blocked', async () => {
    const decision = await decide(clientWith({ authorizationAmount: null, trackAmount: 9900 }));
    assert.equal(decision.status, 'blocked');
    assert.equal(decision.reason, 'missing_post_coverage_policy');
    assert.equal(decision.post_coverage_customer_charge_amount, null);
  });
});
