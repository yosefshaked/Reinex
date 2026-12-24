/**
 * history_log (owner decisions 13 and 2026-12-22) against a local Supabase stack: every tracked
 * change of a lesson, a participant, an HMO authorization or a client's dated status and price
 * leaves a row, whatever path wrote it (a direct write, an RPC, a delete, the status function, the
 * price helper); a write that changes no tracked field leaves none; "who changed" is mandatory and
 * comes from the x-reinex-actor header (api/_shared/history-actor.js), and a tracked change without
 * it fails.
 *
 * Required env vars: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Seeds a new org on each run and
 * refuses any Supabase URL that is not on this machine.
 * Run: npm run test:history-log-integration
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import process from 'node:process';
import { after, before, describe, it } from 'node:test';
import { createClient } from '@supabase/supabase-js';

import { saveClientPriceVersion } from '../../api/_shared/client-price.js';
import { createActorClient, historyLogDeleteOptions } from '../../api/_shared/history-actor.js';
import { cleanupTestOrgs } from './cleanup-test-orgs.js';

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
const RUN_ID = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Missing env vars. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
  process.exit(1);
}
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(SUPABASE_URL).hostname)) {
  console.error('history-log seeds data; it runs only against a local Supabase stack.');
  process.exit(1);
}

// No actor: may seed untracked tables and read, but a tracked change through it must fail.
const plain = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const config = { supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY };
const systemClient = createActorClient(config, { system: 'test_seed' });

async function insertRows(table, rows, client = systemClient) {
  const { data, error } = await client.from(table).insert(rows).select('*');
  if (error) throw new Error(`insert into ${table} failed: ${error.message}`);
  return data;
}

async function historyOf(orgId, entityId) {
  const { data, error } = await plain.from('history_log')
    .select('*').eq('org_id', orgId).eq('entity_id', entityId).order('changed_at').order('id');
  if (error) throw new Error(`history read failed: ${error.message}`);
  return data;
}

// What this file created; the after hook removes it (cleanup-test-orgs.js).
const cleanup = { orgIds: [], userIds: [] };
after(() => cleanupTestOrgs(cleanup));

describe('history_log (local stack)', () => {
  const seed = {};

  before(async () => {
    const { data: created, error } = await plain.auth.admin.createUser({
      email: `history-log-${RUN_ID}@test.local`, password: crypto.randomBytes(12).toString('hex'), email_confirm: true,
    });
    if (error) throw new Error(`create user failed: ${error.message}`);
    seed.userId = created.user.id;
    seed.user = createActorClient(config, { userId: seed.userId, requestId: `req-${RUN_ID}` });
    cleanup.userIds.push(seed.userId);
    const [org] = await insertRows('organizations', [{ name: `history-log ${RUN_ID}`, slug: `history-log-${RUN_ID}`, created_by: seed.userId }]);
    cleanup.orgIds.push(org.id);
    seed.orgId = org.id;
    const [service] = await insertRows('Services', [{ org_id: org.id, name: `רכיבה ${RUN_ID}`, duration_minutes: 45 }]);
    const [employee] = await insertRows('Employees', [{ org_id: org.id, first_name: 'מדריך', last_name: 'בדיקה', employee_id: `hl-${RUN_ID}` }]);
    const [profile] = await insertRows('client_profiles', [{ org_id: org.id, first_name: 'תלמיד', last_name: RUN_ID }]);
    const [student] = await insertRows('students', [{ org_id: org.id, client_profile_id: profile.id }]);
    const [lesson] = await insertRows('lesson_instances', [{
      org_id: org.id, datetime_start: '2027-01-10T10:00:00+02:00', duration_minutes: 45, instructor_employee_id: employee.id,
      service_id: service.id, status: 'scheduled', created_source: 'one_time',
    }]);
    Object.assign(seed, { serviceId: service.id, employeeId: employee.id, profileId: profile.id, studentId: student.id, lessonId: lesson.id });
  });

  it('a tracked change without an actor fails, and changes nothing', async () => {
    const { error } = await plain.from('lesson_instances').update({ duration_minutes: 60 }).eq('id', seed.lessonId);
    assert.match(error?.message || '', /history_actor_missing/);
    const { data } = await plain.from('lesson_instances').select('duration_minutes').eq('id', seed.lessonId).single();
    assert.equal(data.duration_minutes, 45);
    const { error: untracked } = await plain.from('lesson_instances').update({ documentation_status: 'undocumented' }).eq('id', seed.lessonId);
    assert.ifError(untracked, 'a write that changes no tracked field needs no actor');
  });

  it('a lesson: created by the system, moved by a user, with the request id', async () => {
    let rows = await historyOf(seed.orgId, seed.lessonId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].operation, 'insert');
    assert.equal(rows[0].changed_by, null);
    assert.equal(rows[0].changed_by_system, 'test_seed');

    const { error } = await seed.user.from('lesson_instances')
      .update({ datetime_start: '2027-01-11T10:00:00+02:00' }).eq('id', seed.lessonId);
    assert.ifError(error);
    rows = await historyOf(seed.orgId, seed.lessonId);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[1].changed_fields, ['datetime_start']);
    assert.equal(rows[1].changed_by, seed.userId);
    assert.equal(rows[1].changed_by_system, null);
    assert.equal(rows[1].request_id, `req-${RUN_ID}`);
  });

  it('a participant: joining, a reminder, a status change and a deletion each leave a row with the user', async () => {
    const [participant] = await insertRows('lesson_participants', [{
      org_id: seed.orgId, lesson_instance_id: seed.lessonId, client_profile_id: seed.profileId, student_id: seed.studentId,
      participant_status: 'scheduled',
    }], seed.user);
    await seed.user.from('lesson_participants').update({ reminder_sent: true }).eq('id', participant.id);
    await seed.user.from('lesson_participants').update({ documented_at: new Date().toISOString() }).eq('id', participant.id);
    const { error: updateError } = await seed.user.from('lesson_participants')
      .update({ participant_status: 'no_show' }).eq('id', participant.id);
    assert.ifError(updateError);
    const { error: deleteError } = await seed.user.from('lesson_participants').delete().eq('id', participant.id);
    assert.ifError(deleteError);

    const rows = await historyOf(seed.orgId, participant.id);
    assert.deepEqual(rows.map((row) => row.operation), ['insert', 'update', 'update', 'delete'], 'documented_at is not tracked');
    assert.deepEqual(rows[1].changed_fields, ['reminder_sent']);
    assert.deepEqual(rows[2].changed_fields, ['participant_status']);
    assert.equal(rows[2].old_values.participant_status, 'scheduled');
    assert.equal(rows[2].new_values.participant_status, 'no_show');
    assert.ok(rows.every((row) => row.changed_by === seed.userId), 'the deleter is recorded too');
    assert.ok(rows.every((row) => row.related_ids.includes(seed.lessonId) && row.related_ids.includes(seed.profileId)));
    assert.equal(rows[3].new_values, null);
  });

  it('a participant changed by the SQL that completes a lesson carries the request actor', async () => {
    const [participant] = await insertRows('lesson_participants', [{
      org_id: seed.orgId, lesson_instance_id: seed.lessonId, client_profile_id: seed.profileId, student_id: seed.studentId,
      participant_status: 'scheduled',
    }]);
    const { error } = await seed.user.rpc('complete_lesson_instance_with_participants', {
      p_org_id: seed.orgId, p_instance_id: seed.lessonId, p_actor_user_id: seed.userId,
    });
    assert.ifError(error);
    const rows = await historyOf(seed.orgId, participant.id);
    assert.equal(rows.length, 2, JSON.stringify(rows));
    assert.equal(rows[1].new_values.participant_status, 'attended');
    assert.equal(rows[1].changed_by, seed.userId);
  });

  it('an HMO authorization: created, changed, deleted', async () => {
    const [provider] = await insertRows('hmo_providers', [{ org_id: seed.orgId, name: `קופה ${RUN_ID}` }]);
    const [track] = await insertRows('hmo_provider_tracks', [{
      org_id: seed.orgId, provider_id: provider.id, service_id: seed.serviceId, name: 'מסלול',
    }]);
    const [authorization] = await insertRows('hmo_authorizations', [{
      org_id: seed.orgId, student_id: seed.studentId, service_id: seed.serviceId, provider_id: provider.id,
      provider_track_id: track.id, authorized_lessons: 12, valid_from: '2026-01-01', covered_customer_charge_amount: 4500, covered_insurer_claim_amount: 5000,
    }], seed.user);
    await seed.user.from('hmo_authorizations').update({ notes: 'הערה' }).eq('id', authorization.id);
    await seed.user.from('hmo_authorizations').update({ covered_insurer_claim_amount: 5200 }).eq('id', authorization.id);
    await seed.user.from('hmo_authorizations').delete().eq('id', authorization.id);

    const rows = await historyOf(seed.orgId, authorization.id);
    assert.deepEqual(rows.map((row) => row.operation), ['insert', 'update', 'delete'], 'the notes change leaves nothing');
    assert.deepEqual(rows[1].changed_fields, ['covered_insurer_claim_amount']);
    assert.equal(rows[1].old_values.covered_insurer_claim_amount, 5000);
    assert.equal(rows[1].new_values.covered_insurer_claim_amount, 5200);
    assert.ok(rows.every((row) => row.related_ids.includes(seed.studentId)));
  });

  it('a client status through set_client_profile_status, and a personal price through its helper', async () => {
    const { error } = await seed.user.rpc('set_client_profile_status', {
      p_org_id: seed.orgId, p_client_profile_id: seed.profileId, p_status: 'inactive',
      p_effective_date: '2027-02-01', p_return_date: '2027-03-01', p_actor_user_id: seed.userId,
    });
    assert.ifError(error);
    const { error: priceError } = await saveClientPriceVersion(seed.user, seed.orgId, {
      clientProfileId: seed.profileId, amount: 9000, effectiveDate: '2027-01-01', actorUserId: seed.userId,
    });
    assert.ifError(priceError);

    const { data: rows } = await plain.from('history_log').select('*')
      .eq('org_id', seed.orgId).eq('entity_table', 'client_settings_history').order('changed_at').order('id');
    const summary = rows.map((row) => `${row.operation} ${row.new_values?.setting_key} ${row.new_values?.effective_date} ${JSON.stringify(row.new_values?.settings_value)}`);
    assert.ok(summary.includes('insert status 2027-02-01 "inactive"'), summary.join(' | '));
    assert.ok(summary.includes('insert status 2027-03-01 "active"'), summary.join(' | '));
    assert.ok(summary.includes('insert price 2027-01-01 {"amount":9000}'), summary.join(' | '));
    assert.ok(rows.every((row) => row.related_ids.includes(seed.profileId) && row.changed_by === seed.userId));
  });
  it('a recurring template: created, moved to another day, deactivated, with the user', async () => {
    const [template] = await insertRows('lesson_templates', [{
      org_id: seed.orgId, student_id: seed.studentId, instructor_employee_id: seed.employeeId, service_id: seed.serviceId,
      day_of_week: 'tuesday', time_of_day: '10:00', duration_minutes: 45, valid_from: '2027-01-01',
    }], seed.user);
    await seed.user.from('lesson_templates').update({ notes_internal: 'הערה' }).eq('id', template.id);
    await seed.user.from('lesson_templates').update({ day_of_week: 'thursday' }).eq('id', template.id);
    await seed.user.from('lesson_templates').update({ is_active: false, valid_until: '2027-03-01' }).eq('id', template.id);

    const rows = await historyOf(seed.orgId, template.id);
    assert.deepEqual(rows.map((row) => row.operation), ['insert', 'update', 'update'], 'the internal note leaves nothing');
    assert.equal(rows[1].old_values.day_of_week, 'tuesday');
    assert.equal(rows[1].new_values.day_of_week, 'thursday');
    assert.deepEqual(rows[2].changed_fields.sort(), ['is_active', 'valid_until']);
    assert.ok(rows.every((row) => row.changed_by === seed.userId && row.related_ids.includes(seed.studentId) && row.related_ids.includes(seed.employeeId)));
  });

  it('a session report edited after it was submitted keeps the answers as submitted; another form\'s row needs no actor', async () => {
    const [form] = await insertRows('forms', [{ org_id: seed.orgId, name: `סיכום ${RUN_ID}`, form_schema: { fields: [] }, form_usage: 'session_report' }]);
    const [lesson] = await insertRows('lesson_instances', [{
      org_id: seed.orgId, datetime_start: '2027-01-24T10:00:00+02:00', duration_minutes: 45, instructor_employee_id: seed.employeeId,
      service_id: seed.serviceId, status: 'completed', created_source: 'one_time',
    }]);
    const [participant] = await insertRows('lesson_participants', [{
      org_id: seed.orgId, lesson_instance_id: lesson.id, client_profile_id: seed.profileId, student_id: seed.studentId, participant_status: 'attended',
    }]);
    const [report, guardianForm] = await insertRows('form_submissions', [
      { org_id: seed.orgId, form_id: form.id, client_profile_id: seed.profileId, lesson_participant_id: participant.id, answers: { mood: 'טוב' }, otp_metadata: {}, metadata: { notes: 'ראשון' } },
      { org_id: seed.orgId, form_id: form.id, client_profile_id: seed.profileId, answers: { a: 1 }, otp_metadata: {} },
    ]);
    assert.deepEqual(await historyOf(seed.orgId, report.id), [], 'the submission is the row itself');

    const { error: noActor } = await plain.from('form_submissions').update({ answers: { mood: 'רע' } }).eq('id', report.id);
    assert.match(noActor?.message || '', /history_actor_missing/);
    await seed.user.from('form_submissions').update({ answers: { mood: 'מצוין' }, metadata: { notes: 'תוקן', last_edited_by: seed.userId } }).eq('id', report.id);
    await seed.user.from('form_submissions').update({ otp_metadata: { sent: true } }).eq('id', report.id);
    const { error: guardianError } = await plain.from('form_submissions').update({ answers: { a: 2 } }).eq('id', guardianForm.id);
    assert.ifError(guardianError);

    const rows = await historyOf(seed.orgId, report.id);
    assert.equal(rows.length, 1, 'a change outside the tracked fields leaves nothing');
    assert.deepEqual(rows[0].changed_fields, ['answers', 'metadata.notes']);
    assert.deepEqual(rows[0].old_values.answers, { mood: 'טוב' });
    assert.equal(rows[0].old_values['metadata.notes'], 'ראשון');
    assert.equal(rows[0].new_values['metadata.notes'], 'תוקן');
    assert.ok(rows[0].related_ids.includes(participant.id));
    assert.deepEqual(await historyOf(seed.orgId, guardianForm.id), []);
  });

  it('the pay facts: hours, a bonus, a leave request and a manual balance row; usage rows are not recorded', async () => {
    const [attendance] = await insertRows('employee_attendance_records', [{
      org_id: seed.orgId, employee_id: seed.employeeId, attendance_date: '2027-01-05', status: 'present', other_minutes: 60,
    }], seed.user);
    await seed.user.from('employee_attendance_records').update({ other_minutes: 90 }).eq('id', attendance.id);
    await seed.user.from('employee_attendance_records').delete().eq('id', attendance.id);
    assert.deepEqual((await historyOf(seed.orgId, attendance.id)).map((row) => row.operation), ['insert', 'update', 'delete']);

    const [bonus] = await insertRows('finance_corrections', [{
      org_id: seed.orgId, employee_id: seed.employeeId, correction_type: 'bonus', amount: 20000, effective_date: '2027-01-31',
    }], seed.user);
    await seed.user.from('finance_corrections').update({ amount: 25000 }).eq('id', bonus.id);
    const bonusRows = await historyOf(seed.orgId, bonus.id);
    assert.equal(bonusRows[1].old_values.amount, 20000);
    assert.equal(bonusRows[1].new_values.amount, 25000);

    const [leave] = await insertRows('employee_leave_entries', [{
      org_id: seed.orgId, employee_id: seed.employeeId, leave_type: 'employee_paid', start_date: '2027-02-01', end_date: '2027-02-02',
    }], seed.user);
    await seed.user.from('employee_leave_entries').update({ end_date: '2027-02-03' }).eq('id', leave.id);
    assert.deepEqual((await historyOf(seed.orgId, leave.id)).map((row) => row.changed_fields.join()), [
      'employee_id,leave_type,status,duration_mode,half_day_part,start_date,end_date,reason,notes,approved_by', 'end_date',
    ]);

    const [usage] = await insertRows('employee_leave_balance_events', [{
      org_id: seed.orgId, employee_id: seed.employeeId, leave_entry_id: leave.id, event_type: 'usage', quantity_days: -1, effective_date: '2027-02-01',
    }], plain);
    assert.deepEqual(await historyOf(seed.orgId, usage.id), [], 'a usage row is rebuilt from the request');
    const { error: noActor } = await plain.from('employee_leave_balance_events').insert({
      org_id: seed.orgId, employee_id: seed.employeeId, event_type: 'adjustment', quantity_days: 2, effective_date: '2027-01-01',
    });
    assert.match(noActor?.message || '', /history_actor_missing/);
    const [adjustment] = await insertRows('employee_leave_balance_events', [{
      org_id: seed.orgId, employee_id: seed.employeeId, event_type: 'adjustment', quantity_days: 2, effective_date: '2027-01-01',
    }], seed.user);
    assert.equal((await historyOf(seed.orgId, adjustment.id))[0].changed_by, seed.userId);
  });

  it('a submission line: the client\'s charge after a rejection is recorded; its own dated columns are not repeated', async () => {
    const [provider] = await insertRows('hmo_providers', [{ org_id: seed.orgId, name: `קופה ב ${RUN_ID}` }]);
    const [track] = await insertRows('hmo_provider_tracks', [{ org_id: seed.orgId, provider_id: provider.id, service_id: seed.serviceId, name: 'מסלול' }]);
    const [authorization] = await insertRows('hmo_authorizations', [{
      org_id: seed.orgId, student_id: seed.studentId, service_id: seed.serviceId, provider_id: provider.id,
      provider_track_id: track.id, authorized_lessons: 12, valid_from: '2026-01-01', covered_customer_charge_amount: 4500, covered_insurer_claim_amount: 5000,
    }]);
    const [lesson] = await insertRows('lesson_instances', [{
      org_id: seed.orgId, datetime_start: '2027-01-17T10:00:00+02:00', duration_minutes: 45, instructor_employee_id: seed.employeeId,
      service_id: seed.serviceId, status: 'completed', created_source: 'one_time',
    }]);
    const [participant] = await insertRows('lesson_participants', [{
      org_id: seed.orgId, lesson_instance_id: lesson.id, client_profile_id: seed.profileId, student_id: seed.studentId, participant_status: 'attended',
    }]);
    const [line] = await insertRows('insurance_submissions', [{
      org_id: seed.orgId, lesson_participant_id: participant.id, hmo_authorization_id: authorization.id, created_by: seed.userId,
    }], plain);
    const { error: rejectError } = await plain.from('insurance_submissions')
      .update({ rejected_at: new Date().toISOString(), rejected_by: seed.userId, rejection_reason: 'חסר מסמך' }).eq('id', line.id);
    assert.ifError(rejectError, 'the rejection is recorded in the line itself');
    const { error: noActor } = await plain.from('insurance_submissions').update({ client_charge: 'full' }).eq('id', line.id);
    assert.match(noActor?.message || '', /history_actor_missing/);
    await seed.user.from('insurance_submissions').update({ client_charge: 'full' }).eq('id', line.id);

    const rows = await historyOf(seed.orgId, line.id);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].changed_fields, ['client_charge']);
    assert.equal(rows[0].new_values.client_charge, 'full');
    assert.ok(rows[0].related_ids.includes(participant.id));
  });

  it('audit_log and history_log refuse an update and a delete; a restore may delete history rows; expired audit rows are purged', async () => {
    const { data: audit, error: auditError } = await plain.from('audit_log').insert([
      { org_id: seed.orgId, event_type: 'access.student.viewed', resource_type: 'student', resource_id: seed.studentId },
      { org_id: seed.orgId, event_type: 'test.expired', created_at: '2020-01-01T00:00:00Z', expires_at: '2020-06-01T00:00:00Z' },
    ]).select('id, expires_at, created_at');
    assert.ifError(auditError);
    const months = (row) => (Date.parse(row.expires_at) - Date.parse(row.created_at)) / (1000 * 60 * 60 * 24 * 30.4);
    assert.ok(months(audit[0]) >= 23.9, 'a standard row is kept 24 months');

    const { error: updateError } = await plain.from('audit_log').update({ event_type: 'changed' }).eq('id', audit[0].id);
    assert.match(updateError?.message || '', /log_append_only/);
    const { error: deleteError } = await plain.from('audit_log').delete().eq('id', audit[0].id);
    assert.match(deleteError?.message || '', /log_append_only/);

    const [historyRow] = await historyOf(seed.orgId, seed.lessonId);
    const { error: historyUpdate } = await plain.from('history_log').update({ changed_by_system: 'x', changed_by: null }).eq('id', historyRow.id);
    assert.match(historyUpdate?.message || '', /log_append_only/);
    const { error: historyDelete } = await plain.from('history_log').delete().eq('id', historyRow.id);
    assert.match(historyDelete?.message || '', /log_append_only/);
    const restoring = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false }, ...historyLogDeleteOptions('restore'),
    });
    const { error: restoreDelete } = await restoring.from('history_log').delete().eq('id', historyRow.id);
    assert.ifError(restoreDelete);
    assert.equal((await historyOf(seed.orgId, seed.lessonId)).some((row) => row.id === historyRow.id), false);

    const { data: purged, error: purgeError } = await plain.rpc('purge_expired_audit_log');
    assert.ifError(purgeError);
    assert.ok(purged >= 1);
    const { data: left } = await plain.from('audit_log').select('id').in('id', audit.map((row) => row.id));
    assert.deepEqual(left.map((row) => row.id), [audit[0].id]);
  });
});
