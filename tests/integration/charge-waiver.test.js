/**
 * The waiver ("ביטול גבייה", stage 7 S5, #57) against a local Supabase stack: the waiver is one fact on
 * the participant (lesson_participants.charge_waived_*). The ledger sync frees the student and keeps
 * nothing else; removing the waiver brings the charge back; each change is in the money change history.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Seeds a new org on each run and
 * refuses any Supabase URL that is not on this machine.
 * Run: npm run test:charge-waiver-integration
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import process from 'node:process';
import { before, describe, it } from 'node:test';
import { createClient } from '@supabase/supabase-js';

import BillingLedgerService from '../../api/_shared/BillingLedgerService.js';
import { loadWaivedParticipantIds } from '../../api/_shared/employee-finance.js';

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

const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function insertRows(table, rows) {
  const { data, error } = await admin.from(table).insert(rows).select('*');
  if (error) throw new Error(`insert into ${table} failed: ${error.message}`);
  return data;
}

/** The student's charge for the participant: debits minus credits of the lesson charge rows. */
async function studentBalanceOf(orgId, participantId) {
  const { data, error } = await admin.from('ledger_transactions')
    .select('direction, amount, student_id')
    .eq('org_id', orgId).eq('lesson_participant_id', participantId);
  if (error) throw new Error(`ledger read failed: ${error.message}`);
  return data.filter((row) => row.student_id).reduce(
    (sum, row) => sum + (row.direction === 'DEBIT' ? row.amount : -row.amount),
    0,
  );
}

async function setWaiver(participantId, waived, userId) {
  const { error } = await admin.from('lesson_participants').update(waived
    ? { charge_waived_at: new Date().toISOString(), charge_waiver_reason: 'חולה', charge_waived_by: userId, updated_by: userId }
    : { charge_waived_at: null, charge_waiver_reason: null, charge_waived_by: null, updated_by: userId })
    .eq('id', participantId);
  assert.ifError(error);
}

describe('the charge waiver (local stack)', () => {
  const seed = {};

  before(async () => {
    const { data: created, error } = await admin.auth.admin.createUser({
      email: `charge-waiver-${RUN_ID}@test.local`, password: crypto.randomBytes(12).toString('hex'), email_confirm: true,
    });
    if (error) throw new Error(`create user failed: ${error.message}`);
    seed.userId = created.user.id;
    const [org] = await insertRows('organizations', [{ name: `charge-waiver ${RUN_ID}`, slug: `charge-waiver-${RUN_ID}`, created_by: seed.userId }]);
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
    Object.assign(seed, { participantId: participant.id });
    seed.ledger = new BillingLedgerService({ tenantClient: admin, orgId: org.id });
  });

  const sync = () => seed.ledger.syncLessonParticipantCharge({
    lessonParticipantId: seed.participantId, actorUserId: seed.userId, reasonCode: 'attendance_resynced',
  });

  it('a billable no-show is charged; a waiver frees it; removing the waiver charges it again', async () => {
    await sync();
    assert.equal(await studentBalanceOf(seed.orgId, seed.participantId), 10000);

    await setWaiver(seed.participantId, true, seed.userId);
    assert.deepEqual([...await loadWaivedParticipantIds(admin, seed.orgId, [seed.participantId])], [seed.participantId]);
    await sync();
    assert.equal(await studentBalanceOf(seed.orgId, seed.participantId), 0);

    await setWaiver(seed.participantId, false, seed.userId);
    assert.equal((await loadWaivedParticipantIds(admin, seed.orgId, [seed.participantId])).size, 0);
    await sync();
    assert.equal(await studentBalanceOf(seed.orgId, seed.participantId), 10000);
  });

  it('each waiver change is in the money change history, with who made it', async () => {
    const { data, error } = await admin.from('money_change_history')
      .select('changed_fields, new_values, changed_by')
      .eq('org_id', seed.orgId).eq('source_id', seed.participantId).order('changed_at').order('id');
    assert.ifError(error);
    const waiverRows = data.filter((row) => row.changed_fields.includes('charge_waived_at'));
    assert.equal(waiverRows.length, 2, JSON.stringify(data));
    assert.ok(waiverRows[0].new_values.charge_waived_at);
    assert.equal(waiverRows[0].new_values.charge_waiver_reason, 'חולה');
    assert.equal(waiverRows[1].new_values.charge_waived_at, null);
    assert.ok(waiverRows.every((row) => row.changed_by === seed.userId));
  });
});
