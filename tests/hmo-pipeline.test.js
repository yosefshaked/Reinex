/**
 * The HMO pipeline month (stage 7 S7): the stages, the exception reasons, the submitted lines and
 * their anomalies, and the payment status, over charges the live engine computes.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { computeLiveCharges } from '../api/_shared/billing-facts.js';
import {
  buildHmoFunds, buildHmoMonth, buildHmoMonthBalances, groupOpenMonthCandidates, hmoMonthProgress, monthRange,
} from '../api/_shared/hmo-pipeline.js';
import { buildFinancePolicies } from '../api/_shared/employee-finance.js';

const NOW = new Date('2027-02-15T12:00:00Z');
const PROVIDER = { id: 'clalit', name: 'כללית', requires_authorization_reference: false };

function lesson(id, date, { status = 'attended', student = 'st-1', client = 'cp-1', service = 'svc-1', instanceStatus = 'completed' } = {}) {
  return {
    id, student_id: student, client_profile_id: client, participant_status: status, charge_waived_at: null,
    lesson_instance_id: `li-${id}`, datetime_start: `${date}T08:00:00Z`, duration_minutes: 45, instance_status: instanceStatus,
    service_id: service, service_name: 'רכיבה טיפולית', instructor_name: 'יוסי מזרחי', in_period: true,
  };
}

function authorization(overrides = {}) {
  return {
    id: 'auth-1', student_id: 'st-1', service_id: 'svc-1', provider_id: 'clalit', provider_track_id: 'tr-1',
    authorization_reference: '88231', authorized_lessons: 2, valid_from: '2027-01-03', expires_at: '2027-12-31',
    status: 'active', post_coverage_policy: null, covered_customer_charge_amount: null, covered_insurer_claim_amount: null,
    post_coverage_customer_charge_amount: null, track_post_coverage_policy: 'service_default',
    hmo_provider_name: 'כללית', provider_requires_authorization_reference: false,
    ...overrides,
  };
}

function facts(overrides = {}) {
  return {
    participants: [],
    authorizations: [authorization()],
    submissions: [],
    clientPriceRows: [],
    servicePriceRows: [{ service_id: 'svc-1', effective_date: '2000-01-01', amount: 18000 }],
    trackPriceRows: [{ track_id: 'tr-1', effective_date: '2000-01-01', customer_charge_amount: 4500, insurer_claim_amount: 28000, post_coverage_customer_charge_amount: null }],
    policies: buildFinancePolicies({ asOf: '2027-01-01' }),
    clients: [{ id: 'cp-1', first_name: 'נועה', last_name: 'לוי', identity_number: '012344521' }],
    moneyEvents: [],
    ...overrides,
  };
}

function month(input, { provider = PROVIDER, payments = [], closure = null, history = [] } = {}) {
  const { charges } = computeLiveCharges(input, { now: NOW });
  return buildHmoMonth({ facts: input, charges, provider, month: '2027-01', payments, closure, history });
}

/** A history_log row of a participant. */
function participantChange(participantId, changedAt, fields, { old = {}, next = {}, by = 'user-1' } = {}) {
  return {
    entity_table: 'lesson_participants', entity_id: participantId,
    changed_fields: fields, old_values: old, new_values: next, changed_by: by, changed_at: changedAt,
  };
}

function submission(id, participantId, overrides = {}) {
  return { id, lesson_participant_id: participantId, hmo_authorization_id: 'auth-1', submitted_at: '2027-02-02T08:00:00Z', ...overrides };
}

const REJECTED = { rejected_at: '2027-03-01T08:00:00Z', rejection_reason: 'חסר אישור', client_charge: 'copay', resolution: null };

const stages = (result) => Object.fromEntries(result.lines.map((line) => [line.lesson_participant_id, line.stage]));

test('monthRange gives the first and last day, and rejects a bad month', () => {
  assert.deepEqual(monthRange('2027-02'), { from: '2027-02-01', to: '2027-02-28' });
  assert.deepEqual(monthRange('2028-02'), { from: '2028-02-01', to: '2028-02-29' });
  assert.equal(monthRange('2027-13'), null);
  assert.equal(monthRange('27-1'), null);
});

test('stages: ready within the quota, an exception after it, unmarked apart, a no-show is not a line', () => {
  const result = month(facts({
    participants: [
      lesson('a', '2027-01-05'),
      lesson('b', '2027-01-12'),
      lesson('c', '2027-01-19'),
      lesson('d', '2027-01-26', { status: 'scheduled', instanceStatus: 'scheduled' }),
      lesson('e', '2027-01-27', { status: 'no_show' }),
    ],
    authorizations: [authorization({ authorized_lessons: 2 })],
  }));
  assert.deepEqual(stages(result), { a: 'ready', b: 'ready', c: 'exception', d: 'unmarked' });
  const quota = result.lines.find((line) => line.lesson_participant_id === 'c');
  assert.deepEqual(quota.reasons, ['quota_used']);
  const first = result.lines.find((line) => line.lesson_participant_id === 'a');
  assert.equal(first.claim_amount, 28000);
  assert.equal(first.slot, 1);
  assert.equal(first.authorization_reference, '88231');
  assert.equal(first.instructor_name, 'יוסי מזרחי');
  assert.deepEqual(result.totals, {
    ready: { count: 2, amount: 56000 },
    submitted: { count: 0, amount: 0 },
    exceptions: 1,
    unmarked: 1,
    anomalies: 0,
    rejected: { count: 0, amount: 0 },
    closed: { count: 0, amount: 0 },
  });
});

test('exception reasons: before the authorization, a missing identity number, a missing reference the fund requires', () => {
  const result = month(facts({
    participants: [lesson('early', '2027-01-02'), lesson('ok', '2027-01-05')],
    authorizations: [authorization({ authorization_reference: '' })],
    clients: [{ id: 'cp-1', first_name: 'נועה', last_name: 'לוי', identity_number: '' }],
  }), { provider: { ...PROVIDER, requires_authorization_reference: true } });
  const byId = Object.fromEntries(result.lines.map((line) => [line.lesson_participant_id, line.reasons]));
  assert.deepEqual(byId.early, ['not_yet_valid', 'missing_identity_number']);
  assert.deepEqual(byId.ok, ['missing_authorization_reference', 'missing_identity_number']);
});

test('an expired authorization is an exception; another fund\'s lessons are not this fund\'s lines', () => {
  const result = month(facts({
    participants: [lesson('late', '2027-01-20'), lesson('other', '2027-01-21', { student: 'st-2', client: 'cp-2' })],
    authorizations: [
      authorization({ expires_at: '2027-01-10' }),
      authorization({ id: 'auth-2', student_id: 'st-2', provider_id: 'meuhedet' }),
    ],
  }));
  assert.deepEqual(result.lines.map((line) => [line.lesson_participant_id, line.reasons]), [['late', ['expired']]]);
});

test('a submitted line keeps its amount; one marked absent after its submission is an anomaly', () => {
  const input = facts({
    participants: [lesson('a', '2027-01-05'), lesson('b', '2027-01-12', { status: 'no_show' })],
    submissions: [
      { id: 'sub-a', lesson_participant_id: 'a', hmo_authorization_id: 'auth-1', submitted_at: '2027-02-02T08:00:00Z' },
      { id: 'sub-b', lesson_participant_id: 'b', hmo_authorization_id: 'auth-1', submitted_at: '2027-02-02T08:00:00Z' },
    ],
  });
  const result = month(input, { payments: [{ amount: 28000 }] });
  assert.deepEqual(stages(result), { a: 'submitted', b: 'submitted' });
  const changed = result.lines.find((line) => line.lesson_participant_id === 'b');
  assert.deepEqual(changed.anomaly, { reason: 'status_changed', participant_status: 'no_show', changed_at: null, changed_by: null }, 'no history: when and who are unknown');
  assert.equal(changed.claim_amount, 28000, 'what the fund was billed for');
  assert.equal(result.totals.anomalies, 1);
  assert.deepEqual(result.payment, {
    expected: 56000, received: 28000, gap: 28000, status: 'partly_paid', can_close_with_gap: true, closure: null,
  });
});

test('the history says when an anomaly happened and who made it; a change before the submission is not it (S7e)', () => {
  const input = facts({
    participants: [lesson('b', '2027-01-12', { status: 'no_show' })],
    submissions: [submission('sub-b', 'b')],
  });
  const history = [
    participantChange('b', '2027-01-12T09:00:00Z', ['participant_status'], { old: { participant_status: 'scheduled' }, next: { participant_status: 'attended' }, by: 'early' }),
    participantChange('b', '2027-02-05T10:00:00Z', ['participant_status'], { old: { participant_status: 'attended' }, next: { participant_status: 'no_show' }, by: 'michal' }),
  ];
  const [line] = month(input, { history }).lines;
  assert.deepEqual(line.anomaly, { reason: 'status_changed', participant_status: 'no_show', changed_at: '2027-02-05T10:00:00Z', changed_by: 'michal' });
});

test('a submitted line whose lesson moved stays in the month it was submitted for, with the new date and who moved it (S7f)', () => {
  // Submitted for 20.01; the lesson moved to 10.02 on 06.02 (dana). The facts reach February too.
  const input = facts({
    participants: [lesson('a', '2027-02-10'), lesson('b', '2027-01-12')],
    submissions: [submission('sub-a', 'a'), submission('sub-b', 'b')],
  });
  const moved = [{
    submission_id: 'sub-a', lesson_participant_id: 'a', submitted_lesson_id: 'li-a', submitted_start: '2027-01-20T08:00:00Z',
    current_lesson_id: 'li-a', current_start: '2027-02-10T08:00:00Z',
  }];
  const history = [{
    entity_table: 'lesson_instances', entity_id: 'li-a', changed_fields: ['datetime_start'],
    old_values: { datetime_start: '2027-01-20T08:00:00Z' }, new_values: { datetime_start: '2027-02-10T08:00:00Z' },
    changed_by: 'dana', changed_at: '2027-02-06T10:00:00Z',
  }];
  const { charges } = computeLiveCharges(input, { now: NOW });
  const january = buildHmoMonth({ facts: input, charges, provider: PROVIDER, month: '2027-01', history, moved });
  const line = january.lines.find((row) => row.lesson_participant_id === 'a');
  assert.equal(line.stage, 'submitted');
  assert.equal(line.lesson_date, '2027-01-20', 'the date it was submitted for');
  assert.deepEqual(line.moved_to, { lesson_date: '2027-02-10', datetime_start: '2027-02-10T08:00:00Z' });
  assert.deepEqual(line.anomaly, {
    reason: 'date_changed', submitted_date: '2027-01-20', lesson_date: '2027-02-10', changed_at: '2027-02-06T10:00:00Z', changed_by: 'dana',
  });
  assert.equal(january.totals.submitted.count, 2, 'the moved line still counts in January');
  assert.equal(january.payment.expected, 56000);

  const february = buildHmoMonth({ facts: input, charges, provider: PROVIDER, month: '2027-02', history, moved });
  assert.deepEqual(february.lines.map((row) => row.lesson_participant_id), [], 'not in February: it was submitted for January');
});

test('a move to another lesson on the same date is not an anomaly; a line is only in its own month (S7f)', () => {
  const input = facts({
    participants: [lesson('a', '2027-01-05'), lesson('feb', '2027-02-03')],
    submissions: [submission('sub-a', 'a')],
  });
  const history = [
    participantChange('a', '2027-02-06T10:00:00Z', ['lesson_instance_id'], { old: { lesson_instance_id: 'li-old' }, next: { lesson_instance_id: 'li-a' }, by: 'dana' }),
  ];
  const result = month(input, { history });
  assert.deepEqual(result.lines.map((line) => [line.lesson_participant_id, line.anomaly, line.moved_to]), [['a', null, null]]);
});

test('the amount changed after the submission is an anomaly: the authorization\'s own amount, or a track price written later (S7f)', () => {
  const own = facts({
    participants: [lesson('a', '2027-01-05')],
    authorizations: [authorization({ covered_insurer_claim_amount: 30000 })],
    submissions: [submission('sub-a', 'a')],
  });
  const ownChange = (oldAmount, newAmount, at) => ({
    entity_table: 'hmo_authorizations', entity_id: 'auth-1', changed_fields: ['covered_insurer_claim_amount'],
    old_values: { covered_insurer_claim_amount: oldAmount }, new_values: { covered_insurer_claim_amount: newAmount },
    changed_by: 'yossi', changed_at: at,
  });
  const [changedLine] = month(own, { history: [ownChange(28000, 30000, '2027-02-08T10:00:00Z')] }).lines;
  assert.deepEqual(changedLine.anomaly, { reason: 'amount_changed', changed_at: '2027-02-08T10:00:00Z', changed_by: 'yossi' });
  const [backLine] = month(facts({ ...own, authorizations: [authorization({ covered_insurer_claim_amount: 28000 })] }), {
    history: [ownChange(28000, 30000, '2027-02-08T10:00:00Z'), ownChange(30000, 28000, '2027-02-09T10:00:00Z')],
  }).lines;
  assert.equal(backLine.anomaly, null, 'changed and changed back');

  const track = facts({
    participants: [lesson('a', '2027-01-05')],
    submissions: [submission('sub-a', 'a')],
    trackPriceRows: [
      { track_id: 'tr-1', effective_date: '2000-01-01', customer_charge_amount: 4500, insurer_claim_amount: 28000, post_coverage_customer_charge_amount: null, created_at: '2026-01-01T00:00:00Z' },
      { track_id: 'tr-1', effective_date: '2027-01-01', customer_charge_amount: 4500, insurer_claim_amount: 31000, post_coverage_customer_charge_amount: null, created_at: '2027-02-10T09:00:00Z', created_by: 'michal' },
    ],
  });
  const [trackLine] = month(track).lines;
  assert.deepEqual(trackLine.anomaly, { reason: 'amount_changed', changed_at: '2027-02-10T09:00:00Z', changed_by: 'michal' });
  assert.equal(trackLine.claim_amount, 31000, 'the amount today');

  const before = facts({ ...track, trackPriceRows: track.trackPriceRows.map((row) => ({ ...row, created_at: '2026-12-01T00:00:00Z' })) });
  assert.equal(month(before).lines[0].anomaly, null, 'a price written before the submission is what was submitted');
});

test('an authorization changed after the submission so the lesson is no longer covered: the authorization change is the cause (S7e)', () => {
  const input = facts({
    participants: [lesson('a', '2027-01-20')],
    authorizations: [authorization({ expires_at: '2027-01-10' })],
    submissions: [submission('sub-a', 'a')],
  });
  const history = [{
    entity_table: 'hmo_authorizations', entity_id: 'auth-1',
    changed_fields: ['expires_at'], old_values: { expires_at: '2027-12-31' }, new_values: { expires_at: '2027-01-10' },
    changed_by: 'yossi', changed_at: '2027-02-08T10:00:00Z',
  }];
  const [line] = month(input, { history }).lines;
  assert.equal(line.anomaly.reason, 'coverage_changed');
  assert.equal(line.anomaly.changed_at, '2027-02-08T10:00:00Z');
  assert.equal(line.anomaly.changed_by, 'yossi');
});

test('payment status: nothing submitted, not paid, paid in full', () => {
  const submitted = facts({
    participants: [lesson('a', '2027-01-05')],
    submissions: [{ id: 'sub-a', lesson_participant_id: 'a', hmo_authorization_id: 'auth-1', submitted_at: '2027-02-02T08:00:00Z' }],
  });
  assert.equal(month(facts({ participants: [lesson('a', '2027-01-05')] })).payment.status, 'nothing_submitted');
  assert.equal(month(submitted).payment.status, 'not_paid');
  assert.equal(month(submitted, { payments: [{ amount: 28000 }] }).payment.status, 'paid');
});

// ------------------------------------------------------------------ a partly paid month (owner decisions 2026-12-16)

test('a rejected line leaves the expected amount, frees its slot and charges the client the copay', () => {
  const input = facts({
    participants: [lesson('a', '2027-01-05'), lesson('b', '2027-01-12'), lesson('c', '2027-01-19')],
    authorizations: [authorization({ authorized_lessons: 2 })],
    submissions: [submission('sub-a', 'a', REJECTED), submission('sub-b', 'b')],
  });
  const { charges } = computeLiveCharges(input, { now: NOW });
  const charge = (id) => charges.find((row) => row.lesson_participant_id === id);
  assert.equal(charge('a').coverage_status, 'rejected');
  assert.equal(charge('a').amount, 4500, 'the copay by default');
  assert.equal(charge('a').hmo_slot, null, 'no slot');
  assert.equal(charge('c').coverage_status, 'covered', 'the freed slot goes to the next lesson');

  const result = month(input, { payments: [{ amount: 28000 }] });
  assert.deepEqual(stages(result), { a: 'rejected', b: 'submitted', c: 'ready' });
  const rejected = result.lines.find((line) => line.lesson_participant_id === 'a');
  assert.equal(rejected.claim_amount, 28000, 'what the fund was billed for');
  assert.equal(rejected.client_amount, 4500);
  assert.equal(rejected.copay_amount, 4500, 'what the client pays on the copay');
  assert.equal(rejected.regular_amount, 18000, 'what the client pays on a full charge');
  assert.deepEqual(rejected.rejection, {
    id: 'sub-a', submitted_at: '2027-02-02T08:00:00Z', rejected_at: '2027-03-01T08:00:00Z', reason: 'חסר אישור',
    client_charge: 'copay', resolution: null, resolution_note: null,
    rejected_by: null, resolved_at: null, resolved_by: null, resubmit_authorization_id: 'auth-1',
  });
  assert.deepEqual(rejected.reasons, [], 'it can be submitted again: the slot of the rejection is free');
  assert.deepEqual(result.totals.rejected, { count: 1, amount: 28000 });
  assert.equal(result.payment.expected, 28000, 'only the active submission');
  assert.equal(result.payment.status, 'paid');
});

test('a rejected line charged in full costs the client the regular price', () => {
  const input = facts({
    participants: [lesson('a', '2027-01-05')],
    submissions: [submission('sub-a', 'a', { ...REJECTED, client_charge: 'full' })],
  });
  const { charges } = computeLiveCharges(input, { now: NOW });
  assert.equal(charges[0].amount, 18000);
  assert.equal(month(input).lines[0].client_amount, 18000);
});

test('a rejected line whose slot was taken by a new submission cannot be submitted again', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05'), lesson('b', '2027-01-12'), lesson('c', '2027-01-19')],
    authorizations: [authorization({ authorized_lessons: 2 })],
    submissions: [submission('sub-a', 'a', REJECTED), submission('sub-b', 'b'), submission('sub-c', 'c')],
  }));
  const rejected = result.lines.find((line) => line.lesson_participant_id === 'a');
  assert.equal(rejected.stage, 'rejected');
  assert.deepEqual(rejected.reasons, ['quota_used']);
  assert.equal(rejected.rejection.resubmit_authorization_id, null);
});

test('a quota the fund raised opens a rejected line again, on the next load', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05'), lesson('b', '2027-01-12'), lesson('c', '2027-01-19')],
    authorizations: [authorization({ authorized_lessons: 3 })],
    submissions: [submission('sub-a', 'a', REJECTED), submission('sub-b', 'b'), submission('sub-c', 'c')],
  }));
  const rejected = result.lines.find((line) => line.lesson_participant_id === 'a');
  assert.deepEqual(rejected.reasons, []);
  assert.equal(rejected.rejection.resubmit_authorization_id, 'auth-1');
});

test('a new authorization that replaced the rejected one is the one a resubmission goes against', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05')],
    authorizations: [
      authorization({ status: 'inactive', authorized_lessons: 1 }),
      authorization({ id: 'auth-2', authorization_reference: '99102', authorized_lessons: 5 }),
    ],
    submissions: [submission('sub-a', 'a', REJECTED)],
  }));
  assert.equal(result.lines[0].stage, 'rejected');
  assert.deepEqual(result.lines[0].reasons, []);
  assert.equal(result.lines[0].rejection.resubmit_authorization_id, 'auth-2');
});

test('two active authorizations on the lesson date: a conflict, nothing to submit against', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05')],
    authorizations: [authorization(), authorization({ id: 'auth-2', authorized_lessons: 5 })],
    submissions: [submission('sub-a', 'a', REJECTED)],
  }));
  assert.deepEqual(result.lines[0].reasons, ['authorization_conflict']);
  assert.equal(result.lines[0].rejection.resubmit_authorization_id, null);
});

test('a rejected line marked absent since cannot be submitted again', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05', { status: 'no_show' })],
    submissions: [submission('sub-a', 'a', REJECTED)],
  }));
  assert.equal(result.lines[0].stage, 'rejected');
  assert.deepEqual(result.lines[0].reasons, ['not_attended']);
});

test('a resubmitted line is submitted again; a closed rejection is closed', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05'), lesson('b', '2027-01-12')],
    submissions: [
      submission('sub-a1', 'a', { ...REJECTED, resolution: 'resubmitted' }),
      submission('sub-a2', 'a', { submitted_at: '2027-03-02T08:00:00Z' }),
      submission('sub-b', 'b', { ...REJECTED, resolution: 'closed', resolution_note: 'לא היה אישור' }),
    ],
  }));
  assert.deepEqual(stages(result), { a: 'submitted', b: 'closed' });
  const resubmitted = result.lines.find((line) => line.lesson_participant_id === 'a');
  assert.equal(resubmitted.submission.id, 'sub-a2');
  assert.equal(resubmitted.rejection, null);
  assert.equal(result.lines.find((line) => line.lesson_participant_id === 'b').rejection.resolution_note, 'לא היה אישור');
  assert.deepEqual(result.totals.closed, { count: 1, amount: 28000 });
  assert.deepEqual(result.totals.rejected, { count: 0, amount: 0 });
});

test('closing with a gap: not while a rejected line is open, then closed_with_gap', () => {
  const participants = [lesson('a', '2027-01-05'), lesson('b', '2027-01-12')];
  const open = month(facts({
    participants,
    submissions: [submission('sub-a', 'a'), submission('sub-b', 'b', REJECTED)],
  }), { payments: [{ amount: 20000 }] });
  assert.equal(open.payment.status, 'partly_paid');
  assert.equal(open.payment.can_close_with_gap, false, 'a rejected line is still open');

  const resolved = facts({
    participants,
    submissions: [submission('sub-a', 'a'), submission('sub-b', 'b', { ...REJECTED, resolution: 'closed' })],
  });
  const before = month(resolved, { payments: [{ amount: 20000 }] });
  assert.equal(before.payment.can_close_with_gap, true);
  assert.equal(before.payment.gap, 8000);

  const after = month(resolved, {
    payments: [{ amount: 20000 }],
    closure: { id: 'cl-1', gap_amount: 8000, reason: 'קנס', closed_at: '2027-04-01T08:00:00Z' },
  });
  assert.equal(after.payment.status, 'closed_with_gap');
  assert.equal(after.payment.can_close_with_gap, false);
  assert.deepEqual(after.payment.closure, { id: 'cl-1', gap_amount: 8000, reason: 'קנס', closed_at: '2027-04-01T08:00:00Z' });
});

test('a fully paid month cannot be closed with a gap', () => {
  const result = month(facts({
    participants: [lesson('a', '2027-01-05')],
    submissions: [submission('sub-a', 'a')],
  }), { payments: [{ amount: 28000 }] });
  assert.equal(result.payment.status, 'paid');
  assert.equal(result.payment.can_close_with_gap, false);
});

const statuses = (progress) => progress.steps.map((step) => `${step.key}:${step.status}`).join(' ');

test('progress: unmarked lessons hold the month in preparation; ready lines make submission the next step', () => {
  const unmarked = month(facts({
    participants: [lesson('a', '2027-01-05'), lesson('d', '2027-01-26', { status: 'scheduled', instanceStatus: 'scheduled' })],
  }));
  assert.equal(statuses(unmarked.progress), 'prepare:current submit:todo payment:todo closed:todo');
  assert.deepEqual(unmarked.progress.next, { action: 'mark_unmarked', count: 1, exceptions: 0, waiting: false });

  const ready = month(facts({ participants: [lesson('a', '2027-01-05'), lesson('b', '2027-01-12'), lesson('c', '2027-01-19')] }));
  assert.equal(statuses(ready.progress), 'prepare:done submit:current payment:todo closed:todo');
  assert.equal(ready.progress.next.action, 'submit_ready');
  assert.equal(ready.progress.next.count, 2);
  assert.equal(ready.progress.next.amount, 56000);
  assert.equal(ready.progress.next.exceptions, 1, 'the lesson beyond the quota is an exception that does not hold the month');
});

test('progress: submitted and unpaid waits for the fund; a rejected line comes before the gap; paid is done', () => {
  const participants = [lesson('a', '2027-01-05'), lesson('b', '2027-01-12')];
  const waiting = month(facts({ participants, submissions: [submission('s-a', 'a'), submission('s-b', 'b')] }));
  assert.equal(statuses(waiting.progress), 'prepare:done submit:done payment:current closed:todo');
  assert.deepEqual(waiting.progress.next, { action: 'record_payment', amount: 56000, exceptions: 0, waiting: true });

  const rejected = month(facts({ participants, submissions: [submission('s-a', 'a'), submission('s-b', 'b', REJECTED)] }), {
    payments: [{ amount: 28000 }],
  });
  assert.equal(rejected.progress.next.action, 'handle_rejections');
  assert.equal(rejected.progress.current, 'payment');

  const gap = month(facts({ participants, submissions: [submission('s-a', 'a'), submission('s-b', 'b')] }), { payments: [{ amount: 30000 }] });
  assert.deepEqual(gap.progress.next, { action: 'payment_gap', amount: 26000, can_close_with_gap: true, exceptions: 0, waiting: false });

  const paid = month(facts({ participants, submissions: [submission('s-a', 'a'), submission('s-b', 'b')] }), { payments: [{ amount: 56000 }] });
  assert.equal(statuses(paid.progress), 'prepare:done submit:done payment:done closed:done');
  assert.equal(paid.progress.current, null);
  assert.equal(paid.progress.next.action, 'done');

  const closedWithGap = month(facts({ participants, submissions: [submission('s-a', 'a'), submission('s-b', 'b')] }), {
    payments: [{ amount: 30000 }], closure: { id: 'cl-1', gap_amount: 26000, reason: 'קנס' },
  });
  assert.equal(closedWithGap.progress.next.action, 'done');
});

test('progress: a month with no lesson of the fund has none', () => {
  assert.equal(hmoMonthProgress({ lineCount: 0, totals: {}, payment: {} }), null);
});

test('the funds rail: what needs the office first, then what waits for the fund, then done; funds without lessons apart', () => {
  const input = facts({
    participants: [
      lesson('a', '2027-01-05'),
      lesson('m1', '2027-01-06', { student: 'st-2', client: 'cp-2' }),
      lesson('l1', '2027-01-07', { student: 'st-3', client: 'cp-3' }),
    ],
    authorizations: [
      authorization(),
      authorization({ id: 'auth-m', student_id: 'st-2', provider_id: 'maccabi' }),
      authorization({ id: 'auth-l', student_id: 'st-3', provider_id: 'leumit' }),
    ],
    clients: [
      { id: 'cp-1', first_name: 'נועה', last_name: 'לוי', identity_number: '012344521' },
      { id: 'cp-2', first_name: 'דן', last_name: 'כהן', identity_number: '022344521' },
      { id: 'cp-3', first_name: 'גל', last_name: 'רז', identity_number: '032344521' },
    ],
    submissions: [
      submission('s-m1', 'm1', { hmo_authorization_id: 'auth-m' }),
      submission('s-l1', 'l1', { hmo_authorization_id: 'auth-l' }),
    ],
  });
  const { charges } = computeLiveCharges(input, { now: NOW });
  const providers = [
    { id: 'leumit', name: 'לאומית' },
    { id: 'maccabi', name: 'מכבי' },
    { id: 'clalit', name: 'כללית' },
    { id: 'idf', name: 'משרד הביטחון' },
  ];
  const rail = buildHmoFunds({
    facts: input, charges, providers, month: '2027-01',
    paymentsByProvider: new Map([['leumit', [{ amount: 28000 }]]]),
  });
  assert.deepEqual(rail.funds.map((fund) => [fund.provider.name, fund.progress.next.action, fund.lesson_count]), [
    ['כללית', 'submit_ready', 1],
    ['מכבי', 'record_payment', 1],
    ['לאומית', 'done', 1],
  ]);
  assert.deepEqual(rail.without_lessons, [{ id: 'idf', name: 'משרד הביטחון' }]);
});

test('the months that may still be open: before this month, per fund, oldest first, without a closed month', () => {
  const result = groupOpenMonthCandidates({
    currentMonth: '2027-03',
    submissions: [
      { provider_id: 'clalit', month: '2027-01', submitted_at: '2027-02-04T08:00:00Z' },
      { provider_id: 'clalit', month: '2027-01', submitted_at: '2027-02-02T08:00:00Z' },
      { provider_id: 'clalit', month: '2026-12', submitted_at: '2027-01-05T08:00:00Z' },
      { provider_id: 'clalit', month: '2027-03', submitted_at: '2027-03-02T08:00:00Z' },
      { provider_id: 'maccabi', month: '2027-02', submitted_at: '2027-03-01T08:00:00Z' },
      { provider_id: 'maccabi', month: '2027-01', submitted_at: '2027-02-01T08:00:00Z' },
    ],
    closures: [{ hmo_provider_id: 'maccabi', service_month: '2027-01-01' }],
  });
  assert.deepEqual(result.months, ['2026-12', '2027-01', '2027-02'], 'this month is not a previous month');
  assert.deepEqual(result.funds, [
    { provider_id: 'clalit', months: [
      { month: '2026-12', first_submitted_at: '2027-01-05T08:00:00Z' },
      { month: '2027-01', first_submitted_at: '2027-02-02T08:00:00Z' },
    ] },
    { provider_id: 'maccabi', months: [{ month: '2027-02', first_submitted_at: '2027-03-01T08:00:00Z' }] },
  ]);
});

test('a month\'s balances: open when not paid in full or a rejected line is open, with what is missing', () => {
  const input = facts({
    participants: [lesson('a', '2027-01-05'), lesson('b', '2027-01-12'), lesson('c', '2027-01-19', { student: 'st-2', client: 'cp-2' })],
    authorizations: [
      authorization({ authorized_lessons: 5 }),
      authorization({ id: 'auth-2', student_id: 'st-2', provider_id: 'maccabi', hmo_provider_name: 'מכבי' }),
    ],
    submissions: [submission('sub-a', 'a'), submission('sub-b', 'b', REJECTED), submission('sub-c', 'c', { hmo_authorization_id: 'auth-2' })],
    clients: [
      { id: 'cp-1', first_name: 'נועה', last_name: 'לוי', identity_number: '012344521' },
      { id: 'cp-2', first_name: 'דן', last_name: 'כהן', identity_number: '012344539' },
    ],
  });
  const { charges } = computeLiveCharges(input, { now: NOW });
  const providers = [PROVIDER, { id: 'maccabi', name: 'מכבי' }, { id: 'leumit', name: 'לאומית' }];
  const result = buildHmoMonthBalances({
    facts: input, charges, providers, month: '2027-01',
    paymentsByProvider: new Map([['clalit', [{ amount: 28000 }]], ['maccabi', [{ amount: 10000 }]]]),
  });
  assert.deepEqual(result.funds, [
    { provider_id: 'clalit', open: true, status: 'paid', expected: 28000, received: 28000, missing: 0, open_rejections: 1 },
    { provider_id: 'maccabi', open: true, status: 'partly_paid', expected: 28000, received: 10000, missing: 18000, open_rejections: 0 },
  ], 'a fund with nothing submitted is not listed');
});
