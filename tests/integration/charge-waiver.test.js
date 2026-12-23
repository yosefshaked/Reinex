/**
 * The waiver ("ביטול גבייה", stage 7 S5, #57) against a local Supabase stack: the waiver is one fact on
 * the participant (lesson_participants.charge_waived_*). The live charge frees the student; removing the
 * waiver brings the charge back; each change is in history_log.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Seeds a new org on each run and
 * refuses any Supabase URL that is not on this machine.
 * Run: npm run test:charge-waiver-integration
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import process from 'node:process';
import { after, before, describe, it } from 'node:test';

import { computeLiveCharges, loadBillingFacts } from '../../api/_shared/billing-facts.js';
import { loadWaivedParticipantIds } from '../../api/_shared/employee-finance.js';
import { createActorClient } from '../../api/_shared/history-actor.js';
import { cleanupTestOrgs } from './cleanup-test-orgs.js';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
const RUN_ID = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Missing env vars. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
  process.exit(1);
}
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(SUPABASE_URL).hostname)) {
  console.error('charge-waiver seeds data; it runs only against a local Supabase stack.');
  process.exit(1);
}

// Seeding is the system's change: history_log needs an actor (api/_shared/history-actor.js).
const admin = createActorClient({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { system: 'test_seed' });

async function insertRows(table, rows) {
  const { data, error } = await admin.from(table).insert(rows).select('*');
  if (error) throw new Error(`insert into ${table} failed: ${error.message}`);
  return data;
}

/** The client's live charge for the participant (0 when it is not counted). */
async function liveChargeOf(orgId, clientProfileId, participantId) {
  const facts = await loadBillingFacts(admin, orgId, { clientProfileId });
  const charge = computeLiveCharges(facts).charges.find((row) => row.lesson_participant_id === participantId);
  return charge?.counted ? charge.amount : 0;
}

async function setWaiver(participantId, waived, userId) {
  const asUser = createActorClient({ supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY }, { userId });
  const { error } = await asUser.from('lesson_participants').update(waived
    ? { charge_waived_at: new Date().toISOString(), charge_waiver_reason: 'חולה', charge_waived_by: userId, updated_by: userId }
    : { charge_waived_at: null, charge_waiver_reason: null, charge_waived_by: null, updated_by: userId })
    .eq('id', participantId);
  assert.ifError(error);
}

// What this file created; the after hook removes it (cleanup-test-orgs.js).
const cleanup = { orgIds: [], userIds: [] };
after(() => cleanupTestOrgs(cleanup));

describe('the charge waiver (local stack)', () => {
  const seed = {};

  before(async () => {
    const { data: created, error } = await admin.auth.admin.createUser({
      email: `charge-waiver-${RUN_ID}@test.local`, password: crypto.randomBytes(12).toString('hex'), email_confirm: true,
    });
    if (error) throw new Error(`create user failed: ${error.message}`);
    seed.userId = created.user.id;
    cleanup.userIds.push(seed.userId);
    const [org] = await insertRows('organizations', [{ name: `charge-waiver ${RUN_ID}`, slug: `charge-waiver-${RUN_ID}`, created_by: seed.userId }]);
    cleanup.orgIds.push(org.id);
    seed.orgId = org.id;
    // A no-show is billable in this org, so a waiver is what frees it.
    await insertRows('SettingsHistory', [{
      org_id: org.id, key: 'billing_consumption_policy', effective_date: '2000-01-01',
      settings_value: { attended: true, no_show: true, cancelled_student: false, cancelled_clinic: false },
    }]);
    const [service] = await insertRows('Services', [{ org_id: org.id, name: `רכיבה ${RUN_ID}`, duration_minutes: 45 }]);
    await insertRows('service_price_history', [{ org_id: org.id, service_id: service.id, effective_date: '2000-01-01', amount: 10000 }]);
    const [employee] = await insertRows('Employees', [{ org_id: org.id, first_name: 'מדריך', last_name: 'בדיקה', employee_id: `cw-${RUN_ID}` }]);
    const [profile] = await insertRows('client_profiles', [{ org_id: org.id, first_name: 'תלמיד', last_name: RUN_ID }]);
    const [student] = await insertRows('students', [{ org_id: org.id, client_profile_id: profile.id }]);
    const [lesson] = await insertRows('lesson_instances', [{
      org_id: org.id, datetime_start: '2026-11-10T10:00:00+02:00', duration_minutes: 45, instructor_employee_id: employee.id,
      service_id: service.id, status: 'scheduled', created_source: 'one_time',
    }]);
    const [participant] = await insertRows('lesson_participants', [{
      org_id: org.id, lesson_instance_id: lesson.id, client_profile_id: profile.id, student_id: student.id,
      participant_status: 'no_show',
    }]);
    Object.assign(seed, { participantId: participant.id, clientProfileId: profile.id });
  });

  const charge = () => liveChargeOf(seed.orgId, seed.clientProfileId, seed.participantId);

  it('a billable no-show is charged; a waiver frees it; removing the waiver charges it again', async () => {
    assert.equal(await charge(), 10000);

    await setWaiver(seed.participantId, true, seed.userId);
    assert.deepEqual([...await loadWaivedParticipantIds(admin, seed.orgId, [seed.participantId])], [seed.participantId]);
    assert.equal(await charge(), 0);

    await setWaiver(seed.participantId, false, seed.userId);
    assert.equal((await loadWaivedParticipantIds(admin, seed.orgId, [seed.participantId])).size, 0);
    assert.equal(await charge(), 10000);
  });

  it('each waiver change is in history_log, with who made it', async () => {
    const { data, error } = await admin.from('history_log')
      .select('operation, changed_fields, new_values, changed_by')
      .eq('org_id', seed.orgId).eq('entity_id', seed.participantId).order('changed_at').order('id');
    assert.ifError(error);
    const waiverRows = data.filter((row) => row.operation === 'update' && row.changed_fields.includes('charge_waived_at'));
    assert.equal(waiverRows.length, 2, JSON.stringify(data));
    assert.ok(waiverRows[0].new_values.charge_waived_at);
    assert.equal(waiverRows[0].new_values.charge_waiver_reason, 'חולה');
    assert.equal(waiverRows[1].new_values.charge_waived_at, null);
    assert.ok(waiverRows.every((row) => row.changed_by === seed.userId));
  });
});
