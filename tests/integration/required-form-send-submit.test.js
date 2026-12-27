/**
 * A required form sent to a client: the student must be of that client and org, and of two submits
 * at the same moment only the first is kept. Real database (local Supabase stack).
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import formSubmissions from '../../api/form-submissions/index.js';
import lessonTemplates from '../../api/lesson-templates/index.js';
import requiredForms from '../../api/student-required-forms/index.js';
import { cleanupTestOrgs } from './cleanup-test-orgs.js';
import { admin, call, cleanup, explain, insertRows, rowsOf, seedOrg } from './students-fixture.js';

let org;
let form;
let service;

async function addStudent(owner, firstName) {
  const [profile] = await insertRows('client_profiles', [{ org_id: owner.orgId, first_name: firstName, last_name: 'בדיקה' }]);
  const [student] = await insertRows('students', [{ org_id: owner.orgId, client_profile_id: profile.id }]);
  return { clientProfileId: profile.id, studentId: student.id };
}

const send = (clientProfileId, studentId) => call(requiredForms, org, 'POST', {
  params: { action: 'send' },
  body: {
    service_id: service.id, form_id: form.id, client_profile_id: clientProfileId, student_id: studentId,
    delivery_method: 'whatsapp', phone: '0500000011',
  },
});

after(() => cleanupTestOrgs(cleanup));
before(async () => {
  org = await seedOrg('required-form');
  const schema = { sections: [{ id: 's1', title: 'פרטים', items: [{ id: 'q1', type: 'text', label: 'הערה' }] }] };
  [form] = await insertRows('forms', [{
    org_id: org.orgId, name: 'הצהרה', form_usage: 'required_form', form_schema: schema, is_active: true,
    published_at: new Date().toISOString(), metadata: { published_form_schema: schema, published_version: 1 },
  }]);
  [service] = await insertRows('Services', [{
    org_id: org.orgId, name: 'רכיבה', duration_minutes: 45, required_forms: [{ id: 'rf-1', form_id: form.id, label: 'הצהרה' }],
  }]);
});

test('a student of another org, or of another client, is refused', async () => {
  const outsider = await addStudent(await seedOrg('required-form-other'), 'אחר');
  const first = await addStudent(org, 'ראשון');
  const second = await addStudent(org, 'שני');
  for (const studentId of [outsider.studentId, second.studentId]) {
    const sent = await send(first.clientProfileId, studentId);
    assert.deepEqual([sent.status, sent.body.message], [404, 'student_not_found'], explain(sent));
  }
  assert.equal((await rowsOf('form_submissions', org.orgId)).length, 0);
});

test('of two submits at the same moment one is kept', async () => {
  const client = await addStudent(org, 'שלישי');
  const sent = await send(client.clientProfileId, client.studentId);
  assert.equal(sent.status, 200, explain(sent));
  const submit = (text) => call(requiredForms, org, 'POST', {
    params: { action: 'submit' }, body: { invite_token: sent.body.invite_token, answers: { q1: text } },
  });
  const results = await Promise.all([submit('א'), submit('ב')]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409], results.map(explain).join('\n'));
  const [row] = await rowsOf('form_submissions', org.orgId, { client_profile_id: client.clientProfileId });
  assert.equal(row.answers.q1, results[0].status === 200 ? 'א' : 'ב');
});

test('a form sent from the general dialog opens by its own link and counts as the required form', async () => {
  const client = await addStudent(org, 'רביעי');
  await admin.from('client_profiles').update({ identity_number: '10004', phone: '0500000012' }).eq('id', client.clientProfileId);
  const [instructor] = await insertRows('Employees', [{
    org_id: org.orgId, first_name: 'מדריך', last_name: 'א', employee_id: 'rf-1', employee_type: 'instructor',
  }]);
  await insertRows('instructor_service_capabilities', [{
    org_id: org.orgId, employee_id: instructor.id, service_id: service.id, max_students: 1,
    availability_windows: [{ day: 1, start: '08:00', end: '16:00' }],
  }]);
  await insertRows('RateHistory', [{
    org_id: org.orgId, employee_id: instructor.id, service_id: service.id, pay_basis: 'lesson_flat', rate: 100, effective_date: '2000-01-01',
  }]);
  await insertRows('lesson_templates', [{
    org_id: org.orgId, student_id: client.studentId, instructor_employee_id: instructor.id,
    service_id: service.id, day_of_week: 'sunday', time_of_day: '09:00', duration_minutes: 45, valid_from: '2026-01-01', is_active: true,
  }]);
  const status = async () => {
    const result = await call(requiredForms, org, 'GET', { params: { action: 'compliance' }, query: { student_id: client.studentId } });
    assert.equal(result.status, 200, explain(result));
    return result.body.map((entry) => entry.status);
  };
  const enrol = () => call(lessonTemplates, org, 'POST', {
    body: {
      student_ids: [client.studentId], instructor_employee_id: instructor.id, service_id: service.id,
      day_of_week: 'monday', time_of_day: '10:00', valid_from: '2026-01-01',
    },
  });
  assert.deepEqual(await status(), ['missing']);
  const refused = await enrol();
  assert.equal(refused.body.required_form_warnings?.length, 1, explain(refused));

  const sent = await call(formSubmissions, org, 'POST', {
    body: { form_id: form.id, client_profile_id: client.clientProfileId, student_id: client.studentId, delivery_method: 'whatsapp' },
  });
  assert.ok(sent.status < 300, explain(sent));
  assert.deepEqual(await status(), ['pending']);

  const { submission_id: submissionId, otp } = sent.body;
  const verify = (code) => call(formSubmissions, org, 'POST', { params: { action: 'verify' }, body: { submission_id: submissionId, otp: code } });
  assert.equal((await verify(otp === '111111' ? '222222' : '111111')).status, 401);
  const opened = await verify(otp);
  assert.equal(opened.status, 200, explain(opened));
  assert.equal(opened.body.client_first_name, 'רביעי');
  assert.ok(opened.body.organization_name);

  const submit = () => call(formSubmissions, org, 'PUT', { params: { action: 'submit' }, body: { submission_id: submissionId, otp, answers: { q1: 'א' } } });
  const submitted = await submit();
  assert.equal(submitted.status, 200, explain(submitted));
  assert.deepEqual(await status(), ['submitted']);
  const enrolled = await enrol();
  assert.equal(enrolled.status, 201, explain(enrolled));
  for (const again of [await verify(otp), await submit()]) {
    assert.deepEqual([again.status, again.body.message], [409, 'submission_already_finalized'], explain(again));
  }
});

const LINKS = {
  'its own dialog': async (client, answers) => {
    const sent = await send(client.clientProfileId, client.studentId);
    return call(requiredForms, org, 'POST', { params: { action: 'submit' }, body: { invite_token: sent.body.invite_token, answers } });
  },
  'the general dialog': async (client, answers) => {
    const { body: { submission_id, otp } } = await call(formSubmissions, org, 'POST', {
      body: { form_id: form.id, client_profile_id: client.clientProfileId, student_id: client.studentId, delivery_method: 'whatsapp' },
    });
    await call(formSubmissions, org, 'POST', { params: { action: 'verify' }, body: { submission_id, otp } });
    return call(formSubmissions, org, 'PUT', { params: { action: 'submit' }, body: { submission_id, otp, answers } });
  },
};

for (const [link, fillIn] of Object.entries(LINKS)) test(`a form sent from ${link} updates the card: what cannot be saved is left out alone, and the office is told`, async () => {
  const [identityNumber, ownNumber] = link === 'its own dialog' ? ['10005', '10007'] : ['10006', '10008'];
  const other = await addStudent(org, 'חמישי');
  const client = await addStudent(org, 'שישי');
  await admin.from('client_profiles').update({ identity_number: identityNumber }).eq('id', other.clientProfileId);
  await admin.from('client_profiles').update({ identity_number: ownNumber, phone: '0500000013', email: 'old@test.local' }).eq('id', client.clientProfileId);
  const submitted = await fillIn(client, {
    rf_first_name: 'שם חדש', rf_identity_number: identityNumber, rf_phone: '12', rf_email: 'not-an-email', rf_date_of_birth: '2015-03-04',
    rf_guardian_first_name: 'הורה',
  });
  assert.equal(submitted.status, 200, explain(submitted));
  const [card] = await rowsOf('client_profiles', org.orgId, { id: client.clientProfileId });
  assert.deepEqual(
    [card.first_name, card.date_of_birth, card.identity_number, card.phone, card.email],
    ['שם חדש', '2015-03-04', ownNumber, '0500000013', 'old@test.local'],
  );
  const [saved] = await rowsOf('form_submissions', org.orgId, { client_profile_id: client.clientProfileId });
  assert.equal(saved.answers.rf_identity_number, identityNumber, 'the answer itself is kept');
  assert.equal((await rowsOf('client_guardians', org.orgId, { client_profile_id: client.clientProfileId })).length, 1);
  assert.equal(saved.metadata.identity_number_conflict_client_profile_id, other.clientProfileId);
});
