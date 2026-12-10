import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { resolveLessonCoverageDecision } from '../api/_shared/hmo.js';
import {
  authorizationOnDate,
  authorizationsWithOwnAmounts,
  isSameAsTrackPriceOnDate,
  trackPriceFields,
  validateTrackPriceVersion,
} from '../api/_shared/hmo-track-prices.js';
import { createMockSupabaseClient } from './support/mock-supabase-client.js';

const ORG = '11111111-1111-4111-8111-111111111111';

const trackVersion = (effectiveDate, copay, claim, after = null) => ({
  id: `tp-${effectiveDate}`, org_id: ORG, track_id: 'track-1', effective_date: effectiveDate,
  customer_charge_amount: copay, insurer_claim_amount: claim, post_coverage_customer_charge_amount: after,
});

/**
 * The owner's case (2026-12-10): from 1.1.2027 the copay is ₪35 and the fund pays ₪155. The track
 * had ₪45 / ₪50 / ₪99 after the quota before that.
 */
const TRACK_PRICES = [
  trackVersion('2000-01-01', 4500, 5000, 9900),
  trackVersion('2027-01-01', 3500, 15500, 9000),
];

function clientWith({ authorization = {}, usedSlots = 0, authorizedLessons = 10 } = {}) {
  return createMockSupabaseClient({
    hmo_providers: [{ id: 'hmo-1', org_id: ORG, name: 'קופה', is_active: true }],
    hmo_provider_tracks: [{
      id: 'track-1', org_id: ORG, provider_id: 'hmo-1', service_id: 'svc-1', name: 'מסלול', is_active: true,
      default_post_coverage_policy: 'explicit_customer_charge',
    }],
    hmo_track_price_history: TRACK_PRICES,
    hmo_authorizations: [{
      id: 'auth-1', org_id: ORG, student_id: 'student-1', service_id: 'svc-1', provider_id: 'hmo-1',
      provider_track_id: 'track-1', authorized_lessons: authorizedLessons, status: 'active',
      covered_customer_charge_amount: null, covered_insurer_claim_amount: null,
      post_coverage_policy: 'explicit_customer_charge',
      post_coverage_customer_charge_amount: null,
      created_at: '2026-01-01T00:00:00Z',
      ...authorization,
    }],
    ledger_transactions: Array.from({ length: usedSlots }, (_, index) => ({
      id: `tx-${index}`, org_id: ORG, hmo_authorization_id: 'auth-1', lesson_participant_id: `part-used-${index}`, source_type: 'lesson_charge',
    })),
  });
}

const decide = (client, lessonDate) => resolveLessonCoverageDecision(client, {
  orgId: ORG, studentId: 'student-1', serviceId: 'svc-1', lessonDate, lessonParticipantId: 'part-1',
});

describe('an authorization follows its track by the lesson date', () => {
  it('an empty amount is the track amount on the lesson date: the old one before 1.1.2027, the new one from it', async () => {
    const december = await decide(clientWith(), '2026-12-31T10:00:00+02:00');
    assert.equal(december.status, 'covered');
    assert.equal(december.covered_customer_charge_amount, 4500);
    assert.equal(december.covered_insurer_claim_amount, 5000);

    const january = await decide(clientWith(), '2027-01-01T10:00:00+02:00');
    assert.equal(january.covered_customer_charge_amount, 3500);
    assert.equal(january.covered_insurer_claim_amount, 15500);
    assert.equal(january.authorization.amount_sources.covered_customer_charge_amount, 'track');
  });

  it('an amount set on the authorization stays its own after the track changes', async () => {
    const january = await decide(clientWith({ authorization: { covered_customer_charge_amount: 2000 } }), '2027-01-10T10:00:00+02:00');
    assert.equal(january.covered_customer_charge_amount, 2000);
    assert.equal(january.covered_insurer_claim_amount, 15500, 'the other amount still follows the track');
    assert.equal(january.authorization.amount_sources.covered_customer_charge_amount, 'authorization');
  });

  it('a track with no amounts on the date blocks instead of charging zero', async () => {
    const client = clientWith();
    client._store.hmo_track_price_history = [trackVersion('2027-01-01', 3500, 15500)];
    const decision = await decide(client, '2026-12-01T10:00:00+02:00');
    assert.equal(decision.status, 'blocked');
    assert.equal(decision.reason, 'missing_authorization_pricing');
  });
});

describe('the price after an HMO authorization is used up', () => {
  it('is the amount stored on the authorization, whatever the track says', async () => {
    const decision = await decide(
      clientWith({ authorization: { post_coverage_customer_charge_amount: 8000 }, usedSlots: 1, authorizedLessons: 1 }),
      '2026-03-01T10:00:00+02:00',
    );
    assert.equal(decision.status, 'post_coverage');
    assert.equal(decision.post_coverage_customer_charge_amount, 8000);
  });

  it('without one, it is the track amount on the lesson date, never the amount today', async () => {
    const client = clientWith({ usedSlots: 1, authorizedLessons: 1 });
    const march = await decide(client, '2026-03-01T10:00:00+02:00');
    assert.equal(march.status, 'post_coverage');
    assert.equal(march.post_coverage_customer_charge_amount, 9900);
    const january = await decide(client, '2027-01-05T10:00:00+02:00');
    assert.equal(january.post_coverage_customer_charge_amount, 9000);
  });

  it('is blocked when neither the authorization nor the track has one on the date', async () => {
    const client = clientWith({ usedSlots: 1, authorizedLessons: 1 });
    client._store.hmo_track_price_history = [trackVersion('2000-01-01', 4500, 5000, null)];
    const decision = await decide(client, '2026-03-01T10:00:00+02:00');
    assert.equal(decision.status, 'blocked');
    assert.equal(decision.reason, 'missing_post_coverage_policy');
  });
});

describe('track price helpers', () => {
  const versions = trackPriceFields(TRACK_PRICES, 'track-1', '2026-12-10').price_versions;

  it('a track row carries today\'s amounts and the next change', () => {
    const fields = trackPriceFields(TRACK_PRICES, 'track-1', '2026-12-10');
    assert.equal(fields.default_customer_charge_amount, 4500);
    assert.equal(fields.default_insurer_claim_amount, 5000);
    assert.equal(fields.price_next_on, '2027-01-01');
    assert.equal(fields.price_next.customer_charge_amount, 3500);
  });

  it('resolving twice, or for another date, never turns a track amount into an own one', () => {
    const authorization = { id: 'a', covered_customer_charge_amount: null, covered_insurer_claim_amount: null, track_price_versions: versions };
    const december = authorizationOnDate(authorization, '2026-12-31');
    const january = authorizationOnDate(december, '2027-01-02');
    assert.equal(december.covered_customer_charge_amount, 4500);
    assert.equal(january.covered_customer_charge_amount, 3500);
    assert.equal(january.own_covered_customer_charge_amount, null);
  });

  it('lists the open authorizations of the track with an amount of their own', () => {
    const rows = [
      { id: 'follows', provider_track_id: 'track-1', status: 'active', covered_customer_charge_amount: null, covered_insurer_claim_amount: null },
      { id: 'own', provider_track_id: 'track-1', status: 'active', covered_customer_charge_amount: 2000, covered_insurer_claim_amount: null },
      { id: 'expired', provider_track_id: 'track-1', status: 'active', expires_at: '2026-12-31', covered_customer_charge_amount: 2000 },
      { id: 'cancelled', provider_track_id: 'track-1', status: 'cancelled', covered_customer_charge_amount: 2000 },
      { id: 'other-track', provider_track_id: 'track-2', status: 'active', covered_customer_charge_amount: 2000 },
    ];
    assert.deepEqual(authorizationsWithOwnAmounts(rows, 'track-1', '2027-01-01').map((row) => row.id), ['own']);
  });

  it('validates a version and knows when it changes nothing', () => {
    assert.deepEqual(validateTrackPriceVersion({ customerChargeAmount: 3500, insurerClaimAmount: '', effectiveDate: '2027-01-01' }), { error: 'invalid_default_insurer_claim_amount' });
    assert.deepEqual(validateTrackPriceVersion({ customerChargeAmount: 3500, insurerClaimAmount: 100, effectiveDate: 'x' }), { error: 'invalid_price_effective_date' });
    const same = validateTrackPriceVersion({ customerChargeAmount: 4500, insurerClaimAmount: 5000, postCoverageCustomerChargeAmount: 9900, effectiveDate: '2026-06-01' }).value;
    assert.equal(isSameAsTrackPriceOnDate(versions, same), true);
    assert.equal(isSameAsTrackPriceOnDate(versions, { ...same, customerChargeAmount: 4000 }), false);
  });
});
