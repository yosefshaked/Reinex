/**
 * The HMO track amounts by date (stage 7 S5, owner decision 2026-12-10) against a local Supabase
 * stack, through the real endpoints: the owner's case. From 1.1.2027 the copay is ₪35 and the fund
 * pays ₪155, with lessons already in the calendar. An authorization saved without amounts follows the
 * track, so December keeps the old amounts and January takes the new ones; an authorization with its
 * own copay keeps it, and the save lists it as not reached.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY. Seeds a new org on
 * each run and refuses any Supabase URL that is not on this machine.
 * Run: npm run test:hmo-track-prices-integration
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import process from 'node:process';
import { after, before, describe, it } from 'node:test';
import { createClient } from '@supabase/supabase-js';

import providersHandler from '../../api/settings-medical-providers/index.js';
import authorizationsHandler from '../../api/hmo-authorizations/index.js';
import { computeLiveCharges, loadBillingFacts } from '../../api/_shared/billing-facts.js';
import { createActorClient } from '../../api/_shared/history-actor.js';
import { cleanupTestOrgs } from './cleanup-test-orgs.js';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY } = process.env;
const RUN_ID = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) {
  console.error('Missing env vars. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.');
  process.exit(1);
}
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(SUPABASE_URL).hostname)) {
  console.error('hmo-track-prices seeds data; it runs only against a local Supabase stack.');
  process.exit(1);
}

// Seeding is the system's change: history_log needs an actor (api/_shared/history-actor.js).
const admin = createActorClient({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { system: 'test_seed' });


async function insertRows(table, rows) {
  const { data, error } = await admin.from(table).insert(rows).select('*');
  if (error) throw new Error(`insert into ${table} failed: ${error.message}`);
  return data;
}

let seededOrgs = 0;

async function seedOrg() {
  seededOrgs += 1;
  const email = `hmo-track-${RUN_ID}-${seededOrgs}@test.local`;
  const password = crypto.randomBytes(12).toString('hex');
  const { data: created, error: userError } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (userError) throw new Error(`create user failed: ${userError.message}`);
  cleanup.userIds.push(created.user.id);
  const [org] = await insertRows('organizations', [{
    name: `hmo-track ${RUN_ID}-${seededOrgs}`, slug: `hmo-track-${RUN_ID}-${seededOrgs}`, created_by: created.user.id,
  }]);
  cleanup.orgIds.push(org.id);
  await insertRows('org_memberships', [{ org_id: org.id, user_id: created.user.id, role: 'admin' }]);
  const anon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
  const { data: session, error: signInError } = await anon.auth.signInWithPassword({ email, password });
  if (signInError) throw new Error(`sign in failed: ${signInError.message}`);
  const [service] = await insertRows('Services', [{ org_id: org.id, name: `רכיבה ${RUN_ID}`, duration_minutes: 45 }]);
  const [employee] = await insertRows('Employees', [{
    org_id: org.id, first_name: 'מדריך', last_name: 'בדיקה', employee_id: `hmo-track-${RUN_ID}`,
  }]);
  return { orgId: org.id, userId: created.user.id, token: session.session.access_token, serviceId: service.id, employeeId: employee.id };
}

function contextFor(bindingData = {}) {
  const errors = [];
  const log = Object.assign(() => {}, {
    error: (message, details) => errors.push(`${message} ${JSON.stringify(details || {})}`),
    warn: () => {},
    info: () => {},
  });
  return { env: { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY }, log, res: null, bindingData, errors };
}

function readBody(context) {
  let body = context.res?.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { /* keep the text */ }
  }
  return { status: context.res?.status ?? 200, body, errors: context.errors };
}

async function callHandler(handler, org, method, { body, query, bindingData } = {}) {
  const context = contextFor(bindingData);
  await handler(context, {
    method,
    headers: { authorization: `Bearer ${org.token}`, 'x-org-id': org.orgId },
    query: { org_id: org.orgId, ...(query || {}) },
    params: bindingData || {},
    body: body ? { org_id: org.orgId, ...body } : undefined,
  });
  return readBody(context);
}


async function addStudent(org, label) {
  const [profile] = await insertRows('client_profiles', [{ org_id: org.orgId, first_name: label, last_name: RUN_ID }]);
  const [student] = await insertRows('students', [{ org_id: org.orgId, client_profile_id: profile.id }]);
  return student;
}

async function addAttendedLesson(org, student, datetimeStart) {
  const [lesson] = await insertRows('lesson_instances', [{
    org_id: org.orgId, datetime_start: datetimeStart, duration_minutes: 45, instructor_employee_id: org.employeeId,
    service_id: org.serviceId, status: 'completed', created_source: 'one_time',
  }]);
  const [participant] = await insertRows('lesson_participants', [{
    org_id: org.orgId, lesson_instance_id: lesson.id, client_profile_id: student.client_profile_id, student_id: student.id,
    participant_status: 'attended',
  }]);
  return { lesson, participant };
}

// What this file created; the after hook removes it (cleanup-test-orgs.js).
const cleanup = { orgIds: [], userIds: [] };
after(() => cleanupTestOrgs(cleanup));

describe('HMO track amounts by date (local stack)', () => {
  const seed = {};

  before(async () => {
    seed.org = await seedOrg();
    const { orgId, serviceId } = seed.org;
    await insertRows('service_price_history', [{ org_id: orgId, service_id: serviceId, effective_date: '2000-01-01', amount: 18000 }]);
    const [provider] = await insertRows('hmo_providers', [{ org_id: orgId, name: `קופה ${RUN_ID}` }]);
    seed.providerId = provider.id;

    const created = await callHandler(providersHandler, seed.org, 'POST', { body: {
      entity: 'track', provider_id: provider.id, service_id: serviceId, name: 'מסלול', payment_mode: 'partially_paid_by_hmo',
      default_customer_charge_amount: 4500, default_insurer_claim_amount: 5000, default_post_coverage_policy: 'manual_block',
    } });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    seed.trackId = created.body.created.id;

    seed.follows = await addStudent(seed.org, 'עוקב');
    seed.own = await addStudent(seed.org, 'מחיר-משלו');
    const authorize = (student, extra = {}) => callHandler(authorizationsHandler, seed.org, 'POST', { body: {
      student_id: student.id, provider_id: provider.id, provider_track_id: seed.trackId, authorized_lessons: 20,
      valid_from: '2026-09-01', expires_at: '2027-08-31', status: 'active', ...extra,
    } });
    const followsSaved = await authorize(seed.follows);
    assert.equal(followsSaved.status, 201, JSON.stringify(followsSaved.body));
    const ownSaved = await authorize(seed.own, { covered_customer_charge_amount: 2000 });
    assert.equal(ownSaved.status, 201, JSON.stringify(ownSaved.body));
    seed.ownAuthorizationId = ownSaved.body.authorization.id;

    seed.december = await addAttendedLesson(seed.org, seed.follows, '2026-12-28T10:00:00+02:00');
    seed.january = await addAttendedLesson(seed.org, seed.follows, '2027-01-04T10:00:00+02:00');
    seed.ownJanuary = await addAttendedLesson(seed.org, seed.own, '2027-01-04T11:00:00+02:00');
  });

  // The live charge of a seeded lesson (the engine the wallet uses).
  const decide = async (student, { participant }) => {
    const facts = await loadBillingFacts(admin, seed.org.orgId, { clientProfileId: student.client_profile_id });
    const charge = computeLiveCharges(facts).charges.find((row) => row.lesson_participant_id === participant.id);
    return { status: charge.coverage_status, copay: charge.amount, claim: charge.hmo_claim_amount };
  };

  it('a new track has its amounts from the beginning, and an authorization saved without amounts stores none', async () => {
    const { data: versions } = await admin.from('hmo_track_price_history').select('effective_date, customer_charge_amount, insurer_claim_amount')
      .eq('org_id', seed.org.orgId).eq('track_id', seed.trackId);
    assert.deepEqual(versions, [{ effective_date: '2000-01-01', customer_charge_amount: 4500, insurer_claim_amount: 5000 }]);
    const { data: rows } = await admin.from('hmo_authorizations').select('student_id, covered_customer_charge_amount, covered_insurer_claim_amount')
      .eq('org_id', seed.org.orgId);
    const byStudent = new Map(rows.map((row) => [row.student_id, row]));
    assert.equal(byStudent.get(seed.follows.id).covered_customer_charge_amount, null);
    assert.equal(byStudent.get(seed.own.id).covered_customer_charge_amount, 2000);
  });

  it('the price change from 1.1.2027: December keeps ₪45 / ₪50, January takes ₪35 / ₪155, the own copay stays', async () => {
    const saved = await callHandler(providersHandler, seed.org, 'PUT', { body: {
      entity: 'track', id: seed.trackId, provider_id: seed.providerId, service_id: seed.org.serviceId, name: 'מסלול',
      payment_mode: 'partially_paid_by_hmo', default_post_coverage_policy: 'manual_block',
      default_customer_charge_amount: 3500, default_insurer_claim_amount: 15500, price_effective_date: '2027-01-01',
    } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.authorizations_not_following.map((row) => row.id), [seed.ownAuthorizationId]);

    const december = await decide(seed.follows, seed.december);
    assert.deepEqual([december.status, december.copay, december.claim], ['covered', 4500, 5000]);
    const january = await decide(seed.follows, seed.january);
    assert.deepEqual([january.status, january.copay, january.claim], ['covered', 3500, 15500]);
    const ownJanuary = await decide(seed.own, seed.ownJanuary);
    assert.deepEqual([ownJanuary.copay, ownJanuary.claim], [2000, 15500]);
  });

  it('the live charge of a January lesson takes the January amounts', async () => {
    const facts = await loadBillingFacts(admin, seed.org.orgId, { clientProfileId: seed.follows.client_profile_id });
    const { charges } = computeLiveCharges(facts);
    const january = charges.find((charge) => charge.lesson_participant_id === seed.january.participant.id);
    assert.deepEqual([january.amount, january.hmo_claim_amount], [3500, 15500]);
  });

  it('saving the same amounts again writes no version and lists nothing', async () => {
    const saved = await callHandler(providersHandler, seed.org, 'PUT', { body: {
      entity: 'track', id: seed.trackId, provider_id: seed.providerId, service_id: seed.org.serviceId, name: 'מסלול',
      payment_mode: 'partially_paid_by_hmo', default_post_coverage_policy: 'manual_block',
      default_customer_charge_amount: 3500, default_insurer_claim_amount: 15500, price_effective_date: '2027-02-01',
    } });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.authorizations_not_following, []);
    const { count } = await admin.from('hmo_track_price_history').select('id', { count: 'exact', head: true })
      .eq('org_id', seed.org.orgId).eq('track_id', seed.trackId);
    assert.equal(count, 2);
  });

  it('an authorization needs a start date: the API refuses one without it, and so does the database', async () => {
    const student = await addStudent(seed.org, 'בלי-תאריך');
    const refused = await callHandler(authorizationsHandler, seed.org, 'POST', { body: {
      student_id: student.id, provider_id: seed.providerId, provider_track_id: seed.trackId, authorized_lessons: 10, status: 'active',
    } });
    assert.equal(refused.status, 400);
    assert.equal(refused.body.message, 'missing_valid_from');
    const { error } = await admin.from('hmo_authorizations').insert({
      org_id: seed.org.orgId, student_id: student.id, service_id: seed.org.serviceId, provider_id: seed.providerId,
      provider_track_id: seed.trackId, authorized_lessons: 10, status: 'active',
    });
    assert.equal(error?.code, '23502', 'valid_from is NOT NULL (migration 0019)');
  });
});
