/**
 * The money change history (stage 7 S4, owner decision 13) against a local Supabase stack: every
 * write to a participant's status, an HMO authorization or a client's dated status and price leaves
 * a row, whatever path wrote it (a direct update, an RPC, a delete, the status function, the price
 * helper), and a write that changes no tracked field leaves none.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Seeds a new org on each run and
 * refuses any Supabase URL that is not on this machine.
 * Run: npm run test:money-history-integration
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import process from 'node:process';
import { before, describe, it } from 'node:test';
import { createClient } from '@supabase/supabase-js';

import { saveClientPriceVersion } from '../../api/_shared/client-price.js';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
const RUN_ID = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Missing env vars. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
  process.exit(1);
}
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(SUPABASE_URL).hostname)) {
  console.error('money-change-history seeds data; it runs only against a local Supabase stack.');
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

async function historyOf(orgId, sourceId) {
  const { data, error } = await admin.from('money_change_history')
    .select('*').eq('org_id', orgId).eq('source_id', sourceId).order('changed_at').order('id');
  if (error) throw new Error(`history read failed: ${error.message}`);
  return data;
}

describe('money change history (local stack)', () => {
  const seed = {};

  before(async () => {
    const { data: created, error } = await admin.auth.admin.createUser({
      email: `money-history-${RUN_ID}@test.local`, password: crypto.randomBytes(12).toString('hex'), email_confirm: true,
    });
    if (error) throw new Error(`create user failed: ${error.message}`);
    seed.userId = created.user.id;
    const [org] = await insertRows('organizations', [{ name: `money-history ${RUN_ID}`, slug: `money-history-${RUN_ID}`, created_by: seed.userId }]);
    seed.orgId = org.id;
    const [service] = await insertRows('Services', [{ org_id: org.id, name: `רכיבה ${RUN_ID}`, duration_minutes: 45 }]);
    const [employee] = await insertRows('Employees', [{ org_id: org.id, first_name: 'מדריך', last_name: 'בדיקה', employee_id: `mh-${RUN_ID}` }]);
    const [profile] = await insertRows('client_profiles', [{ org_id: org.id, first_name: 'תלמיד', last_name: RUN_ID }]);
    const [student] = await insertRows('students', [{ org_id: org.id, client_profile_id: profile.id }]);
    const [lesson] = await insertRows('lesson_instances', [{
      org_id: org.id, datetime_start: '2027-01-10T10:00:00+02:00', duration_minutes: 45, instructor_employee_id: employee.id,
      service_id: service.id, status: 'scheduled', created_source: 'one_time',
    }]);
    Object.assign(seed, { serviceId: service.id, profileId: profile.id, studentId: student.id, lessonId: lesson.id });
  });

  it('a participant: inserting leaves nothing; a status change and a deletion leave a row each', async () => {
    const [participant] = await insertRows('lesson_participants', [{
      org_id: seed.orgId, lesson_instance_id: seed.lessonId, client_profile_id: seed.profileId, student_id: seed.studentId,
      participant_status: 'scheduled',
    }]);
    assert.deepEqual(await historyOf(seed.orgId, participant.id), [], 'a scheduled participant is not a money change');

    await admin.from('lesson_participants').update({ reminder_sent: true }).eq('id', participant.id);
    assert.deepEqual(await historyOf(seed.orgId, participant.id), [], 'a change to an untracked field leaves nothing');

    const { error: updateError } = await admin.from('lesson_participants')
      .update({ participant_status: 'no_show', updated_by: seed.userId }).eq('id', participant.id);
    assert.ifError(updateError);
    let rows = await historyOf(seed.orgId, participant.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].operation, 'update');
    assert.deepEqual(rows[0].changed_fields, ['participant_status']);
    assert.equal(rows[0].old_values.participant_status, 'scheduled');
    assert.equal(rows[0].new_values.participant_status, 'no_show');
    assert.equal(rows[0].lesson_participant_id, participant.id);
    assert.equal(rows[0].client_profile_id, seed.profileId);
    assert.equal(rows[0].changed_by, seed.userId);

    // A write without an actor is recorded with none, and does not fail.
    const { error: anonymousError } = await admin.from('lesson_participants')
      .update({ participant_status: 'attended', updated_by: null }).eq('id', participant.id);
    assert.ifError(anonymousError);
    rows = await historyOf(seed.orgId, participant.id);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].changed_by, null);

    const { error: deleteError } = await admin.from('lesson_participants').delete().eq('id', participant.id);
    assert.ifError(deleteError);
    rows = await historyOf(seed.orgId, participant.id);
    assert.deepEqual(rows.map((row) => row.operation), ['update', 'update', 'delete']);
    assert.ok(rows.every((row) => row.lesson_participant_id === null), 'the link clears with the row; source_id stays');
    assert.equal(rows[2].old_values.participant_status, 'attended');
    assert.equal(rows[2].new_values, null);
  });

  it('a participant changed by the SQL that completes a lesson', async () => {
    const [participant] = await insertRows('lesson_participants', [{
      org_id: seed.orgId, lesson_instance_id: seed.lessonId, client_profile_id: seed.profileId, student_id: seed.studentId,
      participant_status: 'scheduled',
    }]);
    const { error } = await admin.rpc('complete_lesson_instance_with_participants', {
      p_org_id: seed.orgId, p_instance_id: seed.lessonId, p_actor_user_id: seed.userId,
    });
    assert.ifError(error);
    const rows = await historyOf(seed.orgId, participant.id);
    assert.equal(rows.length, 1, JSON.stringify(rows));
    assert.equal(rows[0].new_values.participant_status, 'attended');
    assert.equal(rows[0].changed_by, seed.userId);
  });

  it('an HMO authorization: created, changed, deleted', async () => {
    const [provider] = await insertRows('hmo_providers', [{ org_id: seed.orgId, name: `קופה ${RUN_ID}` }]);
    const [track] = await insertRows('hmo_provider_tracks', [{
      org_id: seed.orgId, provider_id: provider.id, service_id: seed.serviceId, name: 'מסלול',
    }]);
    const [authorization] = await insertRows('hmo_authorizations', [{
      org_id: seed.orgId, student_id: seed.studentId, service_id: seed.serviceId, provider_id: provider.id,
      provider_track_id: track.id, authorized_lessons: 12, covered_customer_charge_amount: 4500, covered_insurer_claim_amount: 5000,
    }]);
    await admin.from('hmo_authorizations').update({ notes: 'הערה' }).eq('id', authorization.id);
    await admin.from('hmo_authorizations').update({ covered_insurer_claim_amount: 5200 }).eq('id', authorization.id);
    await admin.from('hmo_authorizations').delete().eq('id', authorization.id);

    const rows = await historyOf(seed.orgId, authorization.id);
    assert.deepEqual(rows.map((row) => row.operation), ['insert', 'update', 'delete'], 'the notes change leaves nothing');
    assert.deepEqual(rows[1].changed_fields, ['covered_insurer_claim_amount']);
    assert.equal(rows[1].old_values.covered_insurer_claim_amount, 5000);
    assert.equal(rows[1].new_values.covered_insurer_claim_amount, 5200);
    assert.ok(rows.every((row) => row.hmo_authorization_id === null), 'the authorization is gone');
  });

  it('a client status through set_client_profile_status, and a personal price through its helper', async () => {
    const { error } = await admin.rpc('set_client_profile_status', {
      p_org_id: seed.orgId, p_client_profile_id: seed.profileId, p_status: 'inactive',
      p_effective_date: '2027-02-01', p_return_date: '2027-03-01', p_actor_user_id: seed.userId,
    });
    assert.ifError(error);
    const { error: priceError } = await saveClientPriceVersion(admin, seed.orgId, {
      clientProfileId: seed.profileId, amount: 9000, effectiveDate: '2027-01-01', actorUserId: seed.userId,
    });
    assert.ifError(priceError);

    const { data: rows } = await admin.from('money_change_history').select('*')
      .eq('org_id', seed.orgId).eq('source_table', 'client_settings_history').order('changed_at').order('id');
    const summary = rows.map((row) => `${row.operation} ${row.new_values?.setting_key} ${row.new_values?.effective_date} ${JSON.stringify(row.new_values?.settings_value)}`);
    assert.ok(summary.includes('insert status 2027-02-01 "inactive"'), summary.join(' | '));
    assert.ok(summary.includes('insert status 2027-03-01 "active"'), summary.join(' | '));
    assert.ok(summary.includes('insert price 2027-01-01 {"amount":9000}'), summary.join(' | '));
    assert.ok(rows.every((row) => row.client_profile_id === seed.profileId));
  });
});
