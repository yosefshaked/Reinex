import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  listServicePriceVersions,
  servicePriceFields,
  servicePriceOnDate,
  validateServicePriceVersion,
} from '../api/_shared/service-prices.js';
import {
  clientPriceChanges,
  clientPriceFields,
  clientPriceOnDate,
  validateClientPriceVersion,
} from '../api/_shared/client-price.js';

const SERVICE = 'svc-1';
const SERVICE_ROWS = [
  { service_id: SERVICE, effective_date: '2000-01-01', amount: 12000 },
  { service_id: SERVICE, effective_date: '2026-12-01', amount: 15000 },
  { service_id: SERVICE, effective_date: '2027-01-01', amount: 16000 },
  { service_id: 'svc-2', effective_date: '2000-01-01', amount: 9000 },
];

describe('the service price by date', () => {
  it('is the version in force on the lesson date', () => {
    assert.equal(servicePriceOnDate(SERVICE_ROWS, SERVICE, '2026-11-30'), 12000);
    assert.equal(servicePriceOnDate(SERVICE_ROWS, SERVICE, '2026-12-01'), 15000);
    assert.equal(servicePriceOnDate(SERVICE_ROWS, SERVICE, '2027-03-01'), 16000);
    assert.equal(servicePriceOnDate(SERVICE_ROWS, 'svc-2', '2027-03-01'), 9000);
  });

  it('has no price before its first version, or for a service without versions', () => {
    assert.equal(servicePriceOnDate([{ service_id: SERVICE, effective_date: '2026-12-01', amount: 15000 }], SERVICE, '2026-11-30'), null);
    assert.equal(servicePriceOnDate(SERVICE_ROWS, 'svc-none', '2026-12-01'), null);
  });

  it('gives a row today\'s price and the next change', () => {
    assert.deepEqual(servicePriceFields(SERVICE_ROWS, SERVICE, '2026-12-10'), {
      default_customer_charge_amount: 15000,
      price_next: 16000,
      price_next_on: '2027-01-01',
    });
    assert.deepEqual(servicePriceFields(SERVICE_ROWS, 'svc-2', '2026-12-10'), {
      default_customer_charge_amount: 9000,
      price_next: null,
      price_next_on: null,
    });
  });

  it('lists the versions newest first', () => {
    assert.deepEqual(listServicePriceVersions(SERVICE_ROWS, SERVICE).map((row) => row.effective_date), ['2027-01-01', '2026-12-01', '2000-01-01']);
  });

  it('checks a version before it is written', () => {
    assert.deepEqual(validateServicePriceVersion({ amount: 15000, effectiveDate: '2026-12-01' }), { value: { amount: 15000, effectiveDate: '2026-12-01' } });
    assert.equal(validateServicePriceVersion({ amount: 150.5, effectiveDate: '2026-12-01' }).error, 'invalid_default_customer_charge_amount');
    assert.equal(validateServicePriceVersion({ amount: -1, effectiveDate: '2026-12-01' }).error, 'invalid_default_customer_charge_amount');
    assert.equal(validateServicePriceVersion({ amount: null, effectiveDate: '2026-12-01' }).error, 'invalid_default_customer_charge_amount');
    assert.equal(validateServicePriceVersion({ amount: 100, effectiveDate: '1.12.2026' }).error, 'invalid_price_effective_date');
  });
});

const PROFILE = 'profile-1';
const priceRow = (effectiveDate, amount, profile = PROFILE) => ({
  client_profile_id: profile, setting_key: 'price', effective_date: effectiveDate, settings_value: { amount },
});
const CLIENT_ROWS = [
  priceRow('2000-01-01', 10000),
  priceRow('2026-12-01', null),
  priceRow('2027-01-01', 11000),
  { client_profile_id: PROFILE, setting_key: 'status', effective_date: '2026-12-05', settings_value: 'inactive' },
];

describe('the customer\'s own price by date', () => {
  it('is the version in force on the lesson date; a null version ends it', () => {
    assert.equal(clientPriceOnDate(CLIENT_ROWS, PROFILE, '2026-11-30'), 10000);
    assert.equal(clientPriceOnDate(CLIENT_ROWS, PROFILE, '2026-12-15'), null, 'no personal price: the service price applies');
    assert.equal(clientPriceOnDate(CLIENT_ROWS, PROFILE, '2027-01-01'), 11000);
    assert.equal(clientPriceOnDate(CLIENT_ROWS, 'profile-2', '2027-01-01'), null);
  });

  it('ignores the other keys of the client', () => {
    assert.equal(clientPriceOnDate([CLIENT_ROWS[3]], PROFILE, '2026-12-10'), null);
  });

  it('gives a student row today\'s price and the next change', () => {
    assert.deepEqual(clientPriceFields(CLIENT_ROWS, PROFILE, '2026-11-15'), {
      special_rate: 10000,
      special_rate_next: null,
      special_rate_next_on: '2026-12-01',
    });
    assert.deepEqual(clientPriceFields(CLIENT_ROWS, PROFILE, '2026-12-10'), {
      special_rate: null,
      special_rate_next: 11000,
      special_rate_next_on: '2027-01-01',
    });
  });

  it('writes a version only when it changes the price on its date', () => {
    assert.equal(clientPriceChanges(CLIENT_ROWS, PROFILE, { amount: 10000, effectiveDate: '2026-11-01' }), false);
    assert.equal(clientPriceChanges(CLIENT_ROWS, PROFILE, { amount: 12000, effectiveDate: '2026-11-01' }), true);
    assert.equal(clientPriceChanges(CLIENT_ROWS, PROFILE, { amount: null, effectiveDate: '2026-12-10' }), false);
    assert.equal(clientPriceChanges([], PROFILE, { amount: null, effectiveDate: '2026-12-10' }), false);
  });

  it('checks a version before it is written', () => {
    assert.deepEqual(validateClientPriceVersion({ amount: '', effectiveDate: '2026-12-01' }), { value: { amount: null, effectiveDate: '2026-12-01' } });
    assert.deepEqual(validateClientPriceVersion({ amount: 9000, effectiveDate: '2026-12-01' }), { value: { amount: 9000, effectiveDate: '2026-12-01' } });
    assert.equal(validateClientPriceVersion({ amount: 90.5, effectiveDate: '2026-12-01' }).error, 'invalid_special_rate');
    assert.equal(validateClientPriceVersion({ amount: 9000, effectiveDate: '' }).error, 'invalid_special_rate_effective_date');
  });
});
