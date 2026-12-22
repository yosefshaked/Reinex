/* eslint-env node */
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideAuthorizationCoverage, enrichLessonInstancesWithHmoCoverage } from './calendar-hmo-coverage.js';

const AUTHORIZATION = {
  id: 'auth-1',
  student_id: 'student-1',
  service_id: 'service-1',
  provider_id: 'provider-1',
  provider_track_id: 'track-1',
  authorization_reference: ' APR-7788 ',
  authorized_lessons: 12,
  valid_from: '2026-01-01',
  expires_at: '2026-12-31',
  covered_customer_charge_amount: 2000,
  covered_insurer_claim_amount: 15000,
  post_coverage_policy: 'manual_block',
  status: 'active',
  created_at: '2026-01-01T00:00:00.000Z',
};

function factRow(id, datetimeStart, participantStatus) {
  return {
    id,
    student_id: 'student-1',
    client_profile_id: 'client-1',
    participant_status: participantStatus,
    charge_waived_at: null,
    lesson_instance_id: `lesson-${id}`,
    datetime_start: datetimeStart,
    duration_minutes: 45,
    instance_status: participantStatus === 'scheduled' ? 'scheduled' : 'completed',
    service_id: 'service-1',
    in_period: true,
  };
}

// A chainable Supabase stand-in: a query on a table resolves to its rows; the billing_charge_facts
// RPC answers `facts`.
function createFakeClient(rowsByTable = {}, facts = {}) {
  return {
    rpc: async () => ({ data: facts, error: null }),
    from(table) {
      const result = { data: rowsByTable[table] || [], error: null };
      const builder = {
        select: () => builder,
        order: () => builder,
        eq: () => builder,
        in: () => builder,
        lte: () => builder,
        range: () => builder,
        then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
      };
      return builder;
    },
  };
}

const TABLES = {
  hmo_authorizations: [AUTHORIZATION],
  hmo_providers: [{ id: 'provider-1', name: 'כללית' }],
  hmo_provider_tracks: [{ id: 'track-1', provider_id: 'provider-1', service_id: 'service-1', name: 'מסלול טיפולי' }],
};

// The lesson on the calendar has not happened yet.
const NOW = new Date('2026-09-01T12:00:00.000Z');

const LESSON = {
  id: 'lesson-new',
  service_id: 'service-1',
  datetime_start: '2026-09-14T08:00:00.000Z',
  participants: [{ id: 'participant-new', student_id: 'student-1' }],
};

test('the badge shows the authorization and what remains of it by the live engine', async () => {
  // Three attended lessons inside the authorization took three slots: 9 of 12 remain.
  const facts = {
    participants: [
      factRow('p-1', '2026-03-02T08:00:00.000Z', 'attended'),
      factRow('p-2', '2026-03-09T08:00:00.000Z', 'attended'),
      factRow('p-3', '2026-03-16T08:00:00.000Z', 'attended'),
      factRow('participant-new', LESSON.datetime_start, 'scheduled'),
    ],
    authorizations: [AUTHORIZATION],
  };
  const [instance] = await enrichLessonInstancesWithHmoCoverage(createFakeClient(TABLES, facts), 'org-1', [LESSON], { now: NOW });
  const coverage = instance.participants[0].hmo_coverage;

  assert.equal(coverage.status, 'covered');
  assert.equal(coverage.authorization_id, 'auth-1');
  assert.equal(coverage.authorization_reference, 'APR-7788');
  assert.equal(coverage.authorized_lessons, 12);
  assert.equal(coverage.expires_at, '2026-12-31');
  assert.equal(coverage.remaining_authorized_lessons, 9);
  assert.equal(coverage.hmo_provider_name, 'כללית');
  assert.equal(coverage.hmo_provider_track_name, 'מסלול טיפולי');
});

test('the badge says the quota is used up when the engine gave every slot (it used to show it full)', async () => {
  const authorization = { ...AUTHORIZATION, authorized_lessons: 2 };
  const facts = {
    participants: [
      factRow('p-1', '2026-03-02T08:00:00.000Z', 'attended'),
      factRow('p-2', '2026-03-09T08:00:00.000Z', 'attended'),
      factRow('participant-new', LESSON.datetime_start, 'scheduled'),
    ],
    authorizations: [authorization],
  };
  const tables = { ...TABLES, hmo_authorizations: [authorization] };
  const [instance] = await enrichLessonInstancesWithHmoCoverage(createFakeClient(tables, facts), 'org-1', [LESSON], { now: NOW });
  const coverage = instance.participants[0].hmo_coverage;
  assert.equal(coverage.remaining_authorized_lessons, 0);
  assert.equal(coverage.status, 'post_coverage');
});

test('a student with no authorization gets no badge', async () => {
  const [instance] = await enrichLessonInstancesWithHmoCoverage(createFakeClient(), 'org-1', [LESSON]);
  assert.equal(instance.participants[0].hmo_coverage, null);
});

test('decideAuthorizationCoverage: which authorization covers a date, and what remains', () => {
  const decide = (authorizations, usedById = new Map(), lessonDate = '2026-09-14T08:00:00.000Z') => decideAuthorizationCoverage({
    authorizations, usedById, studentId: 'student-1', serviceId: 'service-1', lessonDate,
  });
  assert.equal(decide([]).reason, 'no_authorization_found');
  assert.equal(decide([{ ...AUTHORIZATION, status: 'cancelled' }]).reason, 'no_active_authorization');
  assert.equal(decide([AUTHORIZATION], new Map(), '2027-02-01T08:00:00.000Z').reason, 'no_active_authorization_for_date');
  assert.equal(decide([AUTHORIZATION, { ...AUTHORIZATION, id: 'auth-2' }]).reason, 'authorization_conflict');
  const covered = decide([AUTHORIZATION], new Map([['auth-1', 11]]));
  assert.deepEqual([covered.status, covered.remaining_authorized_lessons], ['covered', 1]);
  const exhausted = decide([AUTHORIZATION], new Map([['auth-1', 12]]));
  assert.deepEqual([exhausted.status, exhausted.reason, exhausted.remaining_authorized_lessons], ['post_coverage', 'authorization_exhausted', 0]);
});
