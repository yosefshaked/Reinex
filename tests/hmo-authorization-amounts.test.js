import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { authorizationAmountForSave, effectiveAuthorizationAmount } from '../src/features/finance/lib/hmo-authorization-amounts.js';

describe('an HMO authorization amount on screen', () => {
  it('an empty field is saved as "follows the track"; a typed amount, zero included, is its own', () => {
    assert.equal(authorizationAmountForSave(''), null);
    assert.equal(authorizationAmountForSave('  '), null);
    assert.equal(authorizationAmountForSave(undefined), null);
    assert.equal(authorizationAmountForSave('35'), 3500);
    assert.equal(authorizationAmountForSave('0'), 0);
    assert.equal(authorizationAmountForSave('-5'), null);
  });

  it('shows its own amount, otherwise the track amount today, and says which', () => {
    assert.deepEqual(effectiveAuthorizationAmount(2000, 3500), { amount: 2000, followsTrack: false });
    assert.deepEqual(effectiveAuthorizationAmount(0, 3500), { amount: 0, followsTrack: false });
    assert.deepEqual(effectiveAuthorizationAmount(null, 3500), { amount: 3500, followsTrack: true });
    assert.deepEqual(effectiveAuthorizationAmount(null, null), { amount: null, followsTrack: true });
  });
});
