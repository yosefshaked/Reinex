import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { resolveParticipantCharge } from '../api/_shared/billing-calculation.js';
import { buildFinancePolicies } from '../api/_shared/employee-finance.js';
import { normalizeAuthorizationRow } from '../api/_shared/hmo.js';
import {
  authorizationOnDate,
  authorizationsWithOwnAmounts,
  isSameAsTrackPriceOnDate,
  trackPriceFields,
  validateTrackPriceVersion,
} from '../api/_shared/hmo-track-prices.js';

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

const POLICIES = buildFinancePolicies([{
  key: 'billing_consumption_policy', effective_date: '2000-01-01',
  settings_value: { attended: true, no_show: false, cancelled_student: false, cancelled_clinic: false },
}]);

// The authorization as the live engine reads it (billing-facts.js): the row normalized with its
// track's post-coverage policy and price versions.
function authorizationWith(row = {}, trackPrices = TRACK_PRICES) {
  return normalizeAuthorizationRow({
    id: 'auth-1', student_id: 'student-1', service_id: 'svc-1', provider_track_id: 'track-1',
    authorized_lessons: 10, status: 'active', valid_from: '2026-01-01',
    covered_customer_charge_amount: null, covered_insurer_claim_amount: null,
    post_coverage_policy: 'explicit_customer_charge', post_coverage_customer_charge_amount: null,
    ...row,
  }, {
    trackPostCoveragePolicy: 'explicit_customer_charge',
    trackPriceVersions: trackPriceFields(trackPrices, 'track-1', '2026-12-10').price_versions,
  });
}

// The live charge of an attended lesson on a date, covered or past the quota.
const chargeOn = (lessonDate, coverageStatus, authorization = authorizationWith()) => resolveParticipantCharge({
  instance: { id: 'lesson-1', datetime_start: lessonDate, duration_minutes: 45, status: 'completed', service_id: 'svc-1' },
  participant: { id: 'part-1', participant_status: 'attended', student_id: 'student-1', client_profile_id: 'client-1' },
  policies: POLICIES,
  servicePriceRows: [{ service_id: 'svc-1', effective_date: '2000-01-01', amount: 18000 }],
  coverage: { status: coverageStatus, authorization },
  now: new Date('2027-06-01T12:00:00Z'),
});

describe('an authorization follows its track by the lesson date', () => {
  it('an empty amount is the track amount on the lesson date: the old one before 1.1.2027, the new one from it', () => {
    const december = chargeOn('2026-12-31T10:00:00+02:00', 'covered');
    assert.equal(december.amount, 4500);
    assert.equal(december.hmo_claim_amount, 5000);
    const january = chargeOn('2027-01-01T10:00:00+02:00', 'covered');
    assert.equal(january.amount, 3500);
    assert.equal(january.hmo_claim_amount, 15500);
    assert.equal(authorizationOnDate(authorizationWith(), '2027-01-01').amount_sources.covered_customer_charge_amount, 'track');
  });

  it('an amount set on the authorization stays its own after the track changes', () => {
    const own = authorizationWith({ covered_customer_charge_amount: 2000 });
    const january = chargeOn('2027-01-10T10:00:00+02:00', 'covered', own);
    assert.equal(january.amount, 2000);
    assert.equal(january.hmo_claim_amount, 15500, 'the other amount still follows the track');
    assert.equal(authorizationOnDate(own, '2027-01-10').amount_sources.covered_customer_charge_amount, 'authorization');
  });

  it('a track with no amounts on the date blocks instead of charging zero', () => {
    const decision = chargeOn('2026-12-01T10:00:00+02:00', 'covered', authorizationWith({}, [trackVersion('2027-01-01', 3500, 15500)]));
    assert.equal(decision.amount, 0);
    assert.equal(decision.blocked, 'missing_authorization_pricing');
  });
});

describe('the price after an HMO authorization is used up', () => {
  it('is the amount stored on the authorization, whatever the track says', () => {
    const decision = chargeOn('2026-03-01T10:00:00+02:00', 'post_coverage', authorizationWith({ post_coverage_customer_charge_amount: 8000 }));
    assert.equal(decision.amount, 8000);
    assert.equal(decision.price_source, 'hmo_post_coverage');
  });

  it('without one, it is the track amount on the lesson date, never the amount today', () => {
    assert.equal(chargeOn('2026-03-01T10:00:00+02:00', 'post_coverage').amount, 9900);
    assert.equal(chargeOn('2027-01-05T10:00:00+02:00', 'post_coverage').amount, 9000);
  });

  it('is blocked when neither the authorization nor the track has one on the date', () => {
    const decision = chargeOn('2026-03-01T10:00:00+02:00', 'post_coverage', authorizationWith({}, [trackVersion('2000-01-01', 4500, 5000, null)]));
    assert.equal(decision.blocked, 'missing_post_coverage_amount');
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
