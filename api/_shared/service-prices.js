// @ts-check
/* eslint-env node */
/**
 * The service price by date (stage 7, owner decision 4). A service's price is a list of versions in
 * `service_price_history`, each in force from its `effective_date` until the next one, in agorot.
 * The price of a lesson is the version in force on the lesson's local date (`localDateKey`), so a
 * price change from a date never re-prices an earlier lesson. A service with no version on a date
 * has no price on it (null).
 *
 * API rows of a service keep the field the screens read, `default_customer_charge_amount`, as the
 * price today, plus the next scheduled change (`price_next`, `price_next_on`). Code that prices a
 * lesson reads `servicePriceOnDate` for the lesson's date instead.
 *
 * Write: only `saveServicePriceVersion` (api/services). migrations/0010 moved the old
 * "Services".default_customer_charge_amount into a first version from 2000-01-01.
 */
import { isDateKey, normalizeDateKey, todayKey } from './local-time.js';
import { normalizeString, withOrgScope } from './org-bff.js';
import { coerceAgorot } from './currency.js';

const PAGE_SIZE = 1000;
const PRICE_COLUMNS = 'id, service_id, effective_date, amount, notes, created_by, created_at';

/** The first version of a price carried over from before price history (as for rates). */
export const SINCE_THE_BEGINNING = '2000-01-01';

/** Every price version of the organisation, oldest first. An org has few services, so no id list. */
export async function loadServicePriceRows(client, orgId) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await withOrgScope(client, 'service_price_history', orgId)
      .select(PRICE_COLUMNS)
      .order('effective_date', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

/** The versions of one service, newest first (the history a screen shows). */
export function listServicePriceVersions(rows, serviceId) {
  const id = normalizeString(serviceId);
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => normalizeString(row?.service_id) === id && isDateKey(normalizeDateKey(row?.effective_date)))
    .map((row) => ({
      effective_date: normalizeDateKey(row.effective_date),
      amount: coerceAgorot(row.amount),
      notes: row.notes ?? null,
      created_at: row.created_at ?? null,
    }))
    .sort((left, right) => right.effective_date.localeCompare(left.effective_date));
}

/** The version of a service in force on `dateKey`, or null. */
export function servicePriceVersionOnDate(rows, serviceId, dateKey) {
  const date = normalizeDateKey(dateKey);
  if (!isDateKey(date)) return null;
  return listServicePriceVersions(rows, serviceId).find((version) => version.effective_date <= date) || null;
}

/** The price of a service on `dateKey` in agorot, or null when it has none on that date. */
export function servicePriceOnDate(rows, serviceId, dateKey) {
  return servicePriceVersionOnDate(rows, serviceId, dateKey)?.amount ?? null;
}

/** The price fields of a service row: today's price and the next scheduled change. */
export function servicePriceFields(rows, serviceId, today = todayKey()) {
  const versions = listServicePriceVersions(rows, serviceId);
  const current = versions.find((version) => version.effective_date <= today) || null;
  const next = versions.filter((version) => version.effective_date > today).pop() || null;
  return {
    default_customer_charge_amount: current ? current.amount : null,
    price_next: next ? next.amount : null,
    price_next_on: next ? next.effective_date : null,
  };
}

/** Service rows with the price fields as of today, read with one query. */
export async function withServicePriceToday(client, orgId, services, { today = todayKey() } = {}) {
  const list = Array.isArray(services) ? services : [];
  if (list.length === 0) return list;
  const rows = await loadServicePriceRows(client, orgId);
  return list.map((service) => (service ? { ...service, ...servicePriceFields(rows, service.id, today) } : service));
}

/** Checks a price version before it is written. Returns { value } or { error }. */
export function validateServicePriceVersion({ amount, effectiveDate }) {
  const date = normalizeDateKey(effectiveDate);
  if (!isDateKey(date)) return { error: 'invalid_price_effective_date' };
  const number = Number(amount);
  if (amount === null || amount === undefined || amount === '' || !Number.isInteger(number) || number < 0) {
    return { error: 'invalid_default_customer_charge_amount' };
  }
  return { value: { amount: number, effectiveDate: date } };
}

/**
 * Writes the price of a service from a date (a version on a date that already has one replaces it).
 * Returns { error } (null on success).
 */
export async function saveServicePriceVersion(client, orgId, { serviceId, amount, effectiveDate, notes = null, actorUserId = null }) {
  const checked = validateServicePriceVersion({ amount, effectiveDate });
  if (checked.error) return { error: new Error(checked.error) };
  const { error } = await withOrgScope(client, 'service_price_history', orgId)
    .upsert([{
      service_id: serviceId,
      effective_date: checked.value.effectiveDate,
      amount: checked.value.amount,
      notes: normalizeString(notes) || null,
      created_by: actorUserId || null,
      created_at: new Date().toISOString(),
    }], { onConflict: 'org_id,service_id,effective_date' });
  return { error: error || null };
}
