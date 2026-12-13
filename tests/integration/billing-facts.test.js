/**
 * The live charges from the RPC billing_charge_facts (stage 7 S5) against a local Supabase stack.
 *
 * Proves that the facts are filtered in the database (a client, the whole organisation, a period),
 * and that the engine gets what it needs from outside the period: an HMO authorization's earlier
 * lessons count its slots, and a line already submitted to the fund keeps its slot.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY. Seeds a new org on
 * each run and refuses any Supabase URL that is not on this machine.
 * Run: npm run test:billing-facts-integration
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import process from 'node:process';
import { before, describe, it } from 'node:test';
import { createClient } from '@supabase/supabase-js';

import { computeClientWallets, computeLiveCharges, loadBillingFacts } from '../../api/_shared/billing-facts.js';
import { fetchClientWallet, fetchClientsOverview } from '../../api/_shared/student-billing.js';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY } = process.env;
const RUN_ID = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !SUPABASE_ANON_KEY) {
  console.error('Missing env vars. Set SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY.');
  process.exit(1);
}
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(SUPABASE_URL).hostname)) {
  console.error('billing-facts seeds data; it runs only against a local Supabase stack.');
  process.exit(1);
}

const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

// Every lesson below has ended by then.
const NOW = new Date('2027-06-01T12:00:00Z');
const JANUARY = { from: '2027-01-01', to: '2027-01-31' };

async function insertRows(table, rows) {
  const { data, error } = await admin.from(table).insert(rows).select('*');
  if (error) throw new Error(`insert into ${table} failed: ${error.message}`);
  return data;
}

async function seedOrg() {
  const email = `billing-facts-${RUN_ID}@test.local`;
  const { data: created, error: userError } = await admin.auth.admin.createUser({
    email, password: crypto.randomBytes(12).toString('hex'), email_confirm: true,
  });
  if (userError) throw new Error(`create user failed: ${userError.message}`);
  const [org] = await insertRows('organizations', [{
    name: `billing-facts ${RUN_ID}`, slug: `billing-facts-${RUN_ID}`, created_by: created.user.id,
  }]);
  // A no-show is charged from the beginning, so the waiver has something to free.
  await insertRows('SettingsHistory', [{
    org_id: org.id, key: 'billing_consumption_policy', effective_date: '2000-01-01',
    settings_value: { attended: true, no_show: true, cancelled_student: false, cancelled_clinic: false },
  }]);
  const [service] = await insertRows('Services', [{ org_id: org.id, name: `רכיבה ${RUN_ID}`, duration_minutes: 45 }]);
  await insertRows('service_price_history', [{ org_id: org.id, service_id: service.id, effective_date: '2000-01-01', amount: 18000 }]);
  const [employee] = await insertRows('Employees', [{
    org_id: org.id, first_name: 'מדריך', last_name: 'בדיקה', employee_id: `billing-facts-${RUN_ID}`,
  }]);
  return { orgId: org.id, serviceId: service.id, employeeId: employee.id };
}

async function addStudent(org, label) {
  const [profile] = await insertRows('client_profiles', [{ org_id: org.orgId, first_name: label, last_name: RUN_ID }]);
  const [student] = await insertRows('students', [{ org_id: org.orgId, client_profile_id: profile.id }]);
  return student;
}

async function addLesson(org, student, datetimeStart, participantStatus, extra = {}) {
  const [lesson] = await insertRows('lesson_instances', [{
    org_id: org.orgId, datetime_start: datetimeStart, duration_minutes: 45, instructor_employee_id: org.employeeId,
    service_id: org.serviceId, status: participantStatus === 'scheduled' ? 'scheduled' : 'completed', created_source: 'one_time',
  }]);
  const [participant] = await insertRows('lesson_participants', [{
    org_id: org.orgId, lesson_instance_id: lesson.id, client_profile_id: student.client_profile_id, student_id: student.id,
    participant_status: participantStatus, ...extra,
  }]);
  return participant;
}

async function chargesOf(org, scope) {
  return computeLiveCharges(await loadBillingFacts(admin, org.orgId, scope), { now: NOW });
}

function byParticipant(charges) {
  return new Map(charges.map((charge) => [charge.lesson_participant_id, charge]));
}

describe('live charges from billing_charge_facts (local stack)', () => {
  const seed = {};

  before(async () => {
    seed.org = await seedOrg();
    const { orgId, serviceId } = seed.org;

    // A private client: the service price, then a personal price from 1.1.2027.
    seed.private = await addStudent(seed.org, 'פרטי');
    await insertRows('client_settings_history', [{
      org_id: orgId, client_profile_id: seed.private.client_profile_id, setting_key: 'price',
      effective_date: '2027-01-01', settings_value: { amount: 15000 },
    }]);
    seed.december = await addLesson(seed.org, seed.private, '2026-12-15T08:00:00Z', 'attended');
    seed.januaryAttended = await addLesson(seed.org, seed.private, '2027-01-05T08:00:00Z', 'attended');
    seed.januaryUnmarked = await addLesson(seed.org, seed.private, '2027-01-12T08:00:00Z', 'scheduled');
    seed.januaryWaived = await addLesson(seed.org, seed.private, '2027-01-19T08:00:00Z', 'no_show', {
      charge_waived_at: '2027-01-19T10:00:00Z', charge_waiver_reason: 'billing-facts integration test',
    });

    // An HMO student: two slots; two lessons before January use them.
    seed.hmo = await addStudent(seed.org, 'קופה');
    const [provider] = await insertRows('hmo_providers', [{ org_id: orgId, name: `קופה ${RUN_ID}` }]);
    const [track] = await insertRows('hmo_provider_tracks', [{
      org_id: orgId, provider_id: provider.id, service_id: serviceId, name: 'מסלול',
      payment_mode: 'partially_paid_by_hmo', default_post_coverage_policy: 'manual_block',
    }]);
    await insertRows('hmo_track_price_history', [{
      org_id: orgId, track_id: track.id, effective_date: '2000-01-01', customer_charge_amount: 4500, insurer_claim_amount: 5000,
    }]);
    const [authorization] = await insertRows('hmo_authorizations', [{
      org_id: orgId, student_id: seed.hmo.id, service_id: serviceId, provider_id: provider.id, provider_track_id: track.id,
      authorized_lessons: 2, valid_from: '2026-09-01', expires_at: '2027-08-31', status: 'active',
    }]);
    seed.provider = provider;
    seed.authorization = authorization;
    seed.hmoNovember = await addLesson(seed.org, seed.hmo, '2026-11-10T08:00:00Z', 'attended');
    seed.hmoDecember = await addLesson(seed.org, seed.hmo, '2026-12-10T08:00:00Z', 'attended');
    seed.hmoJanuary = await addLesson(seed.org, seed.hmo, '2027-01-10T08:00:00Z', 'attended');
  });

  it('one client for January: the price on each date, an unmarked lesson as attended, a waiver frees', async () => {
    const { charges, months } = await chargesOf(seed.org, { clientProfileId: seed.private.client_profile_id, ...JANUARY });
    const charge = byParticipant(charges);
    assert.deepEqual([...charge.keys()].sort(), [seed.januaryAttended.id, seed.januaryUnmarked.id, seed.januaryWaived.id].sort());
    assert.equal(charge.get(seed.januaryAttended.id).amount, 15000);
    assert.equal(charge.get(seed.januaryAttended.id).price_source, 'personal');
    assert.equal(charge.get(seed.januaryUnmarked.id).unmarked, true);
    assert.equal(charge.get(seed.januaryUnmarked.id).amount, 15000);
    assert.equal(charge.get(seed.januaryWaived.id).counted, false);
    assert.equal(charge.get(seed.januaryWaived.id).waived, true);
    assert.deepEqual(months.get('2027-01'), { amount: 30000, count: 2, unmarked_amount: 15000 });
  });

  it('without a period the same client also gets December at the service price', async () => {
    const { charges } = await chargesOf(seed.org, { clientProfileId: seed.private.client_profile_id });
    const december = byParticipant(charges).get(seed.december.id);
    assert.equal(december.amount, 18000);
    assert.equal(december.price_source, 'service');
  });

  it('the HMO slots are counted over lessons before the period: January is past the quota', async () => {
    const { charges } = await chargesOf(seed.org, { clientProfileId: seed.hmo.client_profile_id, ...JANUARY });
    assert.deepEqual(charges.map((charge) => charge.lesson_participant_id), [seed.hmoJanuary.id]);
    assert.equal(charges[0].coverage_status, 'post_coverage');
    assert.equal(charges[0].blocked, 'post_coverage_manual_block');
  });

  it('the organisation for January holds both clients and nothing else', async () => {
    const { charges } = await chargesOf(seed.org, JANUARY);
    assert.deepEqual(charges.map((charge) => charge.lesson_participant_id).sort(),
      [seed.januaryAttended.id, seed.januaryUnmarked.id, seed.januaryWaived.id, seed.hmoJanuary.id].sort());
  });

  it('a January line already submitted to the fund keeps its slot, and December goes past the quota', async () => {
    const { orgId } = seed.org;
    const [account] = await insertRows('ledger_accounts', [{
      org_id: orgId, account_type: 'hmo_provider', hmo_provider_id: seed.provider.id,
    }]);
    const [line] = await insertRows('ledger_transactions', [{
      org_id: orgId, ledger_account_id: account.id, amount: 5000, direction: 'DEBIT', source_type: 'lesson_charge',
      transaction_type: 'DEBIT', usage_type: 'standard', lesson_participant_id: seed.hmoJanuary.id,
      hmo_authorization_id: seed.authorization.id, hmo_provider_id: seed.provider.id, effective_at: '2027-01-10T08:00:00Z',
    }]);
    const [batch] = await insertRows('hmo_invoice_batches', [{
      org_id: orgId, hmo_provider_id: seed.provider.id, status: 'submitted', submitted_at: '2027-02-01T08:00:00Z',
    }]);
    await insertRows('hmo_invoice_batch_items', [{
      org_id: orgId, batch_id: batch.id, ledger_transaction_id: line.id, amount: 5000, status: 'submitted',
      lesson_participant_id: seed.hmoJanuary.id, hmo_authorization_id: seed.authorization.id, hmo_provider_id: seed.provider.id,
    }]);

    const january = (await chargesOf(seed.org, { clientProfileId: seed.hmo.client_profile_id, ...JANUARY })).charges[0];
    assert.equal(january.coverage_status, 'covered');
    assert.equal(january.amount, 4500);
    assert.equal(january.hmo_claim_amount, 5000);

    const all = byParticipant((await chargesOf(seed.org, { clientProfileId: seed.hmo.client_profile_id })).charges);
    assert.equal(all.get(seed.hmoNovember.id).coverage_status, 'covered');
    assert.equal(all.get(seed.hmoDecember.id).coverage_status, 'post_coverage');
  });

  it('the wallet: payments, a cancelled payment and an adjustment against the live charges of all time; old lesson charge rows are ignored', async () => {
    const { orgId } = seed.org;
    const clientProfileId = seed.private.client_profile_id;
    const [account] = await insertRows('ledger_accounts', [{
      org_id: orgId, account_type: 'student', client_profile_id: clientProfileId, student_id: seed.private.id,
    }]);
    const money = (direction, amount, sourceType, extra = {}) => ({
      org_id: orgId, ledger_account_id: account.id, client_profile_id: clientProfileId, student_id: seed.private.id,
      direction, amount, source_type: sourceType, effective_at: '2027-01-20T08:00:00Z',
      transaction_type: direction, usage_type: direction === 'CREDIT' ? 'manual_topup' : 'manual_adjustment', ...extra,
    });
    const [paid] = await insertRows('ledger_transactions', [money('CREDIT', 50000, 'manual_payment')]);
    const [cancelled] = await insertRows('ledger_transactions', [money('CREDIT', 10000, 'manual_payment')]);
    await insertRows('ledger_transactions', [money('DEBIT', 10000, 'reversal', { reverses_transaction_id: cancelled.id, usage_type: 'refund' })]);
    await insertRows('ledger_transactions', [money('DEBIT', 2000, 'manual_adjustment')]);
    // The old ledger's lesson charge and its reversal: the live charges replace them.
    const [oldCharge] = await insertRows('ledger_transactions', [money('DEBIT', 18000, 'lesson_charge', {
      usage_type: 'standard', lesson_participant_id: seed.december.id,
    })]);
    await insertRows('ledger_transactions', [money('CREDIT', 18000, 'reversal', {
      usage_type: 'manual_topup', reverses_transaction_id: oldCharge.id, lesson_participant_id: seed.december.id,
    })]);

    const facts = await loadBillingFacts(admin, orgId, { clientProfileId });
    assert.deepEqual(facts.moneyEvents.map((row) => row.amount).sort((a, b) => a - b), [2000, 10000, 10000, 50000]);
    assert.ok(facts.moneyEvents.some((row) => row.id === paid.id));
    const { charges } = computeLiveCharges(facts, { now: NOW });
    const wallet = computeClientWallets(facts, charges).get(clientProfileId);
    // December 18000 + January 15000 + the unmarked January lesson 15000; the waived no-show is free.
    assert.equal(wallet.charges_total, 48000);
    assert.equal(wallet.unmarked_amount, 15000);
    assert.equal(wallet.payments_total, 50000);
    assert.equal(wallet.balance, 50000 - 2000 - 48000);

    // The wallet screen: the student page reads the same wallet through its client profile.
    const screen = await fetchClientWallet(admin, { orgId, studentId: seed.private.id, now: NOW });
    assert.equal(screen.wallet.balance, wallet.balance);
    assert.equal(screen.wallet.unmarked_count, 1);
    assert.equal(screen.client.id, clientProfileId);
    const cancelledLine = screen.lines.find((line) => line.id === cancelled.id);
    assert.equal(cancelledLine.cancelled_on, '2027-01-20');
    assert.ok(!screen.lines.some((line) => line.id === oldCharge.id), 'the old lesson charge is not a line');
    assert.ok(screen.lines.some((line) => line.kind === 'lesson' && line.service_name), 'a lesson line names its service');

    const overview = await fetchClientsOverview(admin, { orgId, month: '2027-01', now: NOW });
    const row = overview.clients.find((item) => item.client_profile_id === clientProfileId);
    assert.equal(row.balance, wallet.balance);
    assert.equal(row.paid_in_month, 50000);
    assert.equal(row.unmarked_count, 1);
  });
});
