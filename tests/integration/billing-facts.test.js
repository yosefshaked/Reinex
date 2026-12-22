/**
 * The live charges from the RPC billing_charge_facts (stage 7 S5) against a local Supabase stack.
 *
 * Proves that the facts are filtered in the database (a client, the whole organisation, a period),
 * and that the engine gets what it needs from outside the period: an HMO authorization's earlier
 * lessons count its slots, and a line already submitted to the fund keeps its slot. Also the HMO
 * pipeline month (stage 7 S7): its stages, marking lines submitted (two marks at once), a payment for
 * the service month, voiding a mark, and a partly paid month: a rejected line, submitting it again
 * (the quota checked under the lock, two at once) and closing the month with its gap.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY. Seeds a new org on
 * each run and refuses any Supabase URL that is not on this machine.
 * Run: npm run test:billing-facts-integration
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import process from 'node:process';
import { before, describe, it } from 'node:test';

import { computeClientWallets, computeLiveCharges, loadBillingFacts } from '../../api/_shared/billing-facts.js';
import { fetchClientWallet, fetchClientsOverview } from '../../api/_shared/student-billing.js';
import {
  closeHmoMonthWithGap,
  closeHmoRejection,
  fetchHmoMonth,
  markHmoLinesSubmitted,
  rejectHmoSubmission,
  reopenHmoMonth,
  resubmitHmoLine,
  voidHmoSubmission,
} from '../../api/_shared/hmo-pipeline.js';
import BillingLedgerService from '../../api/_shared/BillingLedgerService.js';
import { createActorClient } from '../../api/_shared/history-actor.js';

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

// Seeding is the system's change: history_log needs an actor (api/_shared/history-actor.js).
const admin = createActorClient({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { system: 'test_seed' });

// Every lesson below has ended by then.
const NOW = new Date('2027-06-01T12:00:00Z');
const JANUARY = { from: '2027-01-01', to: '2027-01-31' };

async function insertRows(table, rows) {
  const { data, error } = await admin.from(table).insert(rows).select('*');
  if (error) throw new Error(`insert into ${table} failed: ${error.message}`);
  return data;
}

async function seedOrg(label = 'facts') {
  const email = `billing-${label}-${RUN_ID}@test.local`;
  const { data: created, error: userError } = await admin.auth.admin.createUser({
    email, password: crypto.randomBytes(12).toString('hex'), email_confirm: true,
  });
  if (userError) throw new Error(`create user failed: ${userError.message}`);
  const [org] = await insertRows('organizations', [{
    name: `billing-${label} ${RUN_ID}`, slug: `billing-${label}-${RUN_ID}`, created_by: created.user.id,
  }]);
  // A no-show is charged from the beginning, so the waiver has something to free.
  await insertRows('SettingsHistory', [{
    org_id: org.id, key: 'billing_consumption_policy', effective_date: '2000-01-01',
    settings_value: { attended: true, no_show: true, cancelled_student: false, cancelled_clinic: false },
  }]);
  const [service] = await insertRows('Services', [{ org_id: org.id, name: `רכיבה ${RUN_ID}`, duration_minutes: 45 }]);
  await insertRows('service_price_history', [{ org_id: org.id, service_id: service.id, effective_date: '2000-01-01', amount: 18000 }]);
  const [employee] = await insertRows('Employees', [{
    org_id: org.id, first_name: 'מדריך', last_name: 'בדיקה', employee_id: `billing-${label}-${RUN_ID}`,
  }]);
  return { orgId: org.id, serviceId: service.id, employeeId: employee.id, userId: created.user.id };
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
    await insertRows('insurance_submissions', [{
      org_id: orgId, lesson_participant_id: seed.hmoJanuary.id, hmo_authorization_id: seed.authorization.id,
      submitted_at: '2027-02-01T08:00:00Z',
    }]);
    // A voided mark (made by mistake) holds no slot: only the active row counts.
    await insertRows('insurance_submissions', [{
      org_id: orgId, lesson_participant_id: seed.hmoNovember.id, hmo_authorization_id: seed.authorization.id,
      submitted_at: '2027-02-01T08:00:00Z', voided_at: '2027-02-02T08:00:00Z',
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

describe('the HMO pipeline month (local stack)', () => {
  const seed = {};

  before(async () => {
    seed.org = await seedOrg('pipeline');
    const { orgId, serviceId } = seed.org;
    const [profile] = await insertRows('client_profiles', [{
      org_id: orgId, first_name: 'צינור', last_name: RUN_ID, identity_number: '012344521',
    }]);
    const [student] = await insertRows('students', [{ org_id: orgId, client_profile_id: profile.id }]);
    const [provider] = await insertRows('hmo_providers', [{ org_id: orgId, name: `קופה ${RUN_ID}` }]);
    const [track] = await insertRows('hmo_provider_tracks', [{
      org_id: orgId, provider_id: provider.id, service_id: serviceId, name: 'מסלול',
      payment_mode: 'partially_paid_by_hmo', default_post_coverage_policy: 'manual_block',
    }]);
    await insertRows('hmo_track_price_history', [{
      org_id: orgId, track_id: track.id, effective_date: '2000-01-01', customer_charge_amount: 4500, insurer_claim_amount: 5000,
    }]);
    await insertRows('hmo_authorizations', [{
      org_id: orgId, student_id: student.id, service_id: serviceId, provider_id: provider.id, provider_track_id: track.id,
      authorization_reference: '88231', authorized_lessons: 2, valid_from: '2027-01-01', expires_at: '2027-12-31', status: 'active',
    }]);
    seed.provider = provider;
    seed.first = await addLesson(seed.org, student, '2027-01-05T08:00:00Z', 'attended');
    seed.second = await addLesson(seed.org, student, '2027-01-12T08:00:00Z', 'attended');
    seed.third = await addLesson(seed.org, student, '2027-01-19T08:00:00Z', 'attended');
    seed.unmarked = await addLesson(seed.org, student, '2027-01-26T08:00:00Z', 'scheduled');
  });

  const view = () => fetchHmoMonth(admin, { orgId: seed.org.orgId, providerId: seed.provider.id, month: '2027-01', now: NOW });
  const stageOf = (month) => Object.fromEntries(month.lines.map((line) => [line.lesson_participant_id, line.stage]));

  it('the month: two lines ready, the third past the quota, the unmarked one apart', async () => {
    const month = await view();
    assert.deepEqual(stageOf(month), {
      [seed.first.id]: 'ready', [seed.second.id]: 'ready', [seed.third.id]: 'exception', [seed.unmarked.id]: 'unmarked',
    });
    assert.deepEqual(month.lines.find((line) => line.lesson_participant_id === seed.third.id).reasons, ['quota_used']);
    assert.equal(month.totals.ready.amount, 10000);
    assert.equal(month.lines[0].instructor_name, 'מדריך בדיקה');
  });

  it('two marks at once submit each ready line once; an exception is never submitted', async () => {
    const ids = [seed.first.id, seed.second.id, seed.third.id];
    const mark = () => markHmoLinesSubmitted(admin, {
      orgId: seed.org.orgId, providerId: seed.provider.id, month: '2027-01', participantIds: ids, now: NOW,
    });
    const results = await Promise.all([mark(), mark()]);
    assert.equal(results[0].submitted + results[1].submitted, 2);
    for (const result of results) assert.ok(result.skipped.includes(seed.third.id));
    const { data: rows } = await admin.from('insurance_submissions').select('lesson_participant_id').eq('org_id', seed.org.orgId);
    assert.deepEqual(rows.map((row) => row.lesson_participant_id).sort(), [seed.first.id, seed.second.id].sort());

    const month = await view();
    assert.equal(stageOf(month)[seed.first.id], 'submitted');
    assert.equal(month.payment.expected, 10000);
    assert.equal(month.payment.status, 'not_paid');
  });

  it('a payment for the service month; voiding a mark puts its line back to ready', async () => {
    const service = new BillingLedgerService({ tenantClient: admin, orgId: seed.org.orgId });
    await service.appendManualCredit({
      accountType: 'hmo_provider', accountRefId: seed.provider.id, amount: 5000,
      sourceType: 'hmo_invoice_payment', serviceMonth: '2027-01-01', effectiveAt: '2027-03-10T08:00:00Z',
    });
    let month = await view();
    assert.equal(month.payment.status, 'partly_paid');
    assert.equal(month.payment.gap, 5000);

    const second = month.lines.find((line) => line.lesson_participant_id === seed.second.id);
    assert.ok(await voidHmoSubmission(admin, { orgId: seed.org.orgId, submissionId: second.submission.id }));
    assert.equal(await voidHmoSubmission(admin, { orgId: seed.org.orgId, submissionId: second.submission.id }), null, 'already voided');
    month = await view();
    assert.equal(stageOf(month)[seed.second.id], 'ready');
    assert.equal(month.payment.status, 'paid');
  });

  it('a rejected line leaves the expected amount and frees its slot; the quota is checked again on resubmit', async () => {
    const orgId = seed.org.orgId;
    const first = (await view()).lines.find((line) => line.lesson_participant_id === seed.first.id);
    assert.ok(await rejectHmoSubmission(admin, { orgId, submissionId: first.submission.id, reason: 'חסר אישור', now: NOW }));
    assert.equal(await rejectHmoSubmission(admin, { orgId, submissionId: first.submission.id, reason: 'שוב', now: NOW }), null, 'already rejected');
    assert.equal(await voidHmoSubmission(admin, { orgId, submissionId: first.submission.id }), null, 'a rejection is not voided');

    let month = await view();
    assert.equal(stageOf(month)[seed.first.id], 'rejected');
    assert.equal(month.payment.expected, 0);
    const facts = await loadBillingFacts(admin, orgId, { from: JANUARY.from, to: JANUARY.to });
    const charge = computeLiveCharges(facts, { now: NOW }).charges.find((row) => row.lesson_participant_id === seed.first.id);
    assert.equal(charge.coverage_status, 'rejected');
    assert.equal(charge.amount, 4500, 'the client pays the copay');

    // The freed slots go to the other two lessons; once both are submitted the rejected line has none.
    await markHmoLinesSubmitted(admin, {
      orgId, providerId: seed.provider.id, month: '2027-01', participantIds: [seed.second.id, seed.third.id], now: NOW,
    });
    const blocked = await resubmitHmoLine(admin, { orgId, providerId: seed.provider.id, month: '2027-01', submissionId: first.submission.id, now: NOW });
    assert.deepEqual(blocked, { status: 'not_allowed', reasons: ['quota_used'] });
    // The RPC checks the quota itself too, whatever the API checked before.
    const direct = async (authorizationId) => {
      const { data, error } = await admin.rpc('resubmit_insurance_submission', {
        p_org_id: orgId, p_submission_id: first.submission.id, p_authorization_id: authorizationId, p_actor_user_id: null,
      });
      assert.ifError(error);
      return data.outcome;
    };
    assert.equal(await direct(first.hmo_authorization_id), 'quota_used');
    assert.equal(await direct(crypto.randomUUID()), 'authorization_inactive', 'only an active authorization of the same fund, student and service');

    // A quota the fund raised opens the line on the next load, against the same authorization.
    const { data: auth } = await admin.from('hmo_authorizations').select('authorized_lessons').eq('id', first.hmo_authorization_id).single();
    await admin.from('hmo_authorizations').update({ authorized_lessons: auth.authorized_lessons + 1 }).eq('id', first.hmo_authorization_id);
    const raised = (await view()).lines.find((line) => line.lesson_participant_id === seed.first.id);
    assert.deepEqual(raised.reasons, []);
    assert.equal(raised.rejection.resubmit_authorization_id, first.hmo_authorization_id);
    await admin.from('hmo_authorizations').update({ authorized_lessons: auth.authorized_lessons }).eq('id', first.hmo_authorization_id);

    month = await view();
    const third = month.lines.find((line) => line.lesson_participant_id === seed.third.id);
    assert.ok(await voidHmoSubmission(admin, { orgId, submissionId: third.submission.id }));
    const resubmit = () => resubmitHmoLine(admin, { orgId, providerId: seed.provider.id, month: '2027-01', submissionId: first.submission.id, now: NOW });
    const results = await Promise.all([resubmit(), resubmit()]);
    assert.deepEqual(results.map((result) => result.status).sort(), ['not_allowed', 'resubmitted']);

    month = await view();
    assert.equal(stageOf(month)[seed.first.id], 'submitted');
    const { data: rows } = await admin.from('insurance_submissions').select('resolution, rejected_at')
      .eq('org_id', orgId).eq('lesson_participant_id', seed.first.id);
    assert.deepEqual(rows.map((row) => row.resolution).sort(), ['resubmitted', null].sort());
  });

  it('closing the month with its gap waits for every rejected line; one closure at a time', async () => {
    const orgId = seed.org.orgId;
    let month = await view();
    const second = month.lines.find((line) => line.lesson_participant_id === seed.second.id);
    await rejectHmoSubmission(admin, { orgId, submissionId: second.submission.id, reason: 'קנס', clientCharge: 'full', now: NOW });
    const close = () => closeHmoMonthWithGap(admin, { orgId, providerId: seed.provider.id, month: '2027-01', reason: 'קנס', now: NOW });

    month = await view();
    assert.equal(month.payment.status, 'paid', 'one active line of 5000, and 5000 received');
    assert.equal((await close()).status, 'not_allowed');

    // Pay less than the active lines: resubmit nothing, add the third lesson back.
    await markHmoLinesSubmitted(admin, {
      orgId, providerId: seed.provider.id, month: '2027-01', participantIds: [seed.third.id], now: NOW,
    });
    month = await view();
    assert.equal(month.payment.status, 'partly_paid');
    assert.equal(month.payment.can_close_with_gap, false, 'the rejected line is still open');
    assert.equal((await close()).status, 'not_allowed');

    assert.ok(await closeHmoRejection(admin, { orgId, submissionId: second.submission.id, note: 'לא יוגש', now: NOW }));
    month = await view();
    assert.equal(stageOf(month)[seed.second.id], 'closed');
    assert.equal(month.payment.can_close_with_gap, true);

    const results = await Promise.all([close(), close()]);
    assert.deepEqual(results.map((result) => result.status).sort(), ['closed', 'not_allowed']);
    month = await view();
    assert.equal(month.payment.status, 'closed_with_gap');
    assert.equal(month.payment.closure.gap_amount, 5000);

    assert.ok(await reopenHmoMonth(admin, { orgId, closureId: month.payment.closure.id, now: NOW }));
    month = await view();
    assert.equal(month.payment.status, 'partly_paid');
  });

  it('a submitted line marked absent afterwards: the anomaly says when and who, from history_log (S7e)', async () => {
    const { orgId, userId } = seed.org;
    const asUser = createActorClient({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { userId });
    const before = (await view()).lines.find((line) => line.lesson_participant_id === seed.first.id);
    assert.equal(before.stage, 'submitted');
    assert.equal(before.anomaly, null);
    const { error } = await asUser.from('lesson_participants')
      .update({ participant_status: 'no_show', updated_by: userId })
      .eq('org_id', orgId).eq('id', seed.first.id);
    assert.ifError(error);
    const after = (await view()).lines.find((line) => line.lesson_participant_id === seed.first.id);
    assert.equal(after.anomaly.reason, 'status_changed');
    assert.equal(after.anomaly.changed_by, userId, 'the trigger records who made the change');
    assert.ok(Date.parse(after.anomaly.changed_at) > Date.parse(before.submission.submitted_at), 'after the submission');
  });

  it('a submitted lesson moved to another month stays in the month it was submitted for (S7f)', async () => {
    const { orgId, userId } = seed.org;
    const asUser = createActorClient({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { userId });
    const beforeMonth = await view();
    const before = beforeMonth.lines.find((line) => line.lesson_participant_id === seed.third.id);
    assert.equal(before.stage, 'submitted');
    const moveTo = async (datetimeStart) => {
      const { error } = await asUser.from('lesson_instances').update({ datetime_start: datetimeStart })
        .eq('org_id', orgId).eq('id', seed.third.lesson_instance_id);
      assert.ifError(error);
    };
    await moveTo('2027-02-09T08:00:00Z');

    const { data: moved, error } = await admin.rpc('hmo_moved_submissions', { p_org_id: orgId, p_from: '2027-01-01', p_to: '2027-01-31' });
    assert.ifError(error);
    assert.deepEqual(moved.map((row) => [row.submission_id, Date.parse(row.submitted_start)]), [[before.submission.id, Date.parse('2027-01-19T08:00:00Z')]]);

    const january = await view();
    const line = january.lines.find((row) => row.lesson_participant_id === seed.third.id);
    assert.equal(line.lesson_date, '2027-01-19', 'the date it was submitted for');
    assert.equal(line.moved_to.lesson_date, '2027-02-09');
    assert.equal(line.anomaly.reason, 'date_changed');
    assert.equal(line.anomaly.changed_by, userId, 'who moved the lesson');
    assert.equal(january.payment.expected, beforeMonth.payment.expected, 'January still expects it');

    const february = await fetchHmoMonth(admin, { orgId, providerId: seed.provider.id, month: '2027-02', now: NOW });
    assert.equal(february.lines.some((row) => row.lesson_participant_id === seed.third.id), false, 'not in February');

    await moveTo('2027-01-19T08:00:00Z');
    const back = (await view()).lines.find((row) => row.lesson_participant_id === seed.third.id);
    assert.equal(back.moved_to, null);
    assert.notEqual(back.anomaly?.reason, 'date_changed', 'back on its date');
  });
});
