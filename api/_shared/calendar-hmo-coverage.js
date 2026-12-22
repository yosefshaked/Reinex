/* eslint-env node */
import { normalizeString } from './org-bff.js';
import { computeLiveCharges, loadBillingFacts, summarizeAuthorizationUsage } from './billing-facts.js';
import { isAuthorizationDateCovered, loadHmoAuthorizations } from './hmo.js';
import { localDateKey } from './local-time.js';

/**
 * Which HMO authorization covers a lesson of a student in a service on a date, and how many of its
 * lessons remain. Pure. `usedById` is a Map of authorization id to the lessons counted as used: the
 * live engine's consumed lessons (summarizeAuthorizationUsage), plus whatever the caller adds (the
 * calendar generation adds the reserved lessons and the lessons it is about to create).
 * Returns `{ status, reason, authorization_id, authorization, remaining_authorized_lessons }`:
 * `standard_uncovered` (no_authorization_found, no_active_authorization,
 * no_active_authorization_for_date), `blocked` (authorization_conflict), `post_coverage`
 * (authorization_exhausted) or `covered` (authorization_applies).
 */
export function decideAuthorizationCoverage({ authorizations = [], usedById = new Map(), studentId = '', serviceId = '', lessonDate = '' } = {}) {
  const student = normalizeString(studentId);
  const service = normalizeString(serviceId);
  const uncovered = (reason) => ({
    status: 'standard_uncovered', reason, authorization_id: null, authorization: null, remaining_authorized_lessons: null,
  });
  const matching = (authorizations || []).filter((row) => (
    normalizeString(row?.student_id) === student && normalizeString(row?.service_id) === service
  ));
  if (matching.length === 0) return uncovered('no_authorization_found');
  const active = matching.filter((row) => normalizeString(row?.status).toLowerCase() === 'active');
  if (active.length === 0) return uncovered('no_active_authorization');
  const inRange = active.filter((row) => isAuthorizationDateCovered(row, lessonDate));
  if (inRange.length === 0) return uncovered('no_active_authorization_for_date');
  if (inRange.length > 1) {
    return { status: 'blocked', reason: 'authorization_conflict', authorization_id: null, authorization: null, remaining_authorized_lessons: null };
  }
  const [authorization] = inRange;
  const total = Math.max(0, Math.round(Number(authorization.authorized_lessons) || 0));
  const used = Math.max(0, Number(usedById instanceof Map ? usedById.get(authorization.id) || 0 : 0));
  const remaining = Math.max(0, total - used);
  return {
    status: remaining > 0 ? 'covered' : 'post_coverage',
    reason: remaining > 0 ? 'authorization_applies' : 'authorization_exhausted',
    authorization_id: authorization.id,
    authorization,
    remaining_authorized_lessons: remaining,
  };
}

/**
 * The HMO badge of each participant of the given lessons, from the live engine the wallet and the
 * authorization's counts use: one billing_charge_facts read for the lessons' dates (it brings every
 * earlier lesson an authorization's slots need). "Remaining" is the authorized lessons less the
 * lessons the engine gave a slot. A participant whose live charge is blocked shows as blocked.
 */
export async function buildParticipantCoverageById(client, orgId, instances = [], { now = new Date() } = {}) {
  const coverageByParticipantId = new Map();
  const requests = [];
  for (const instance of Array.isArray(instances) ? instances : []) {
    const serviceId = normalizeString(instance?.service_id);
    const lessonDate = localDateKey(instance?.datetime_start);
    if (!serviceId || !lessonDate) continue;
    for (const participant of Array.isArray(instance?.participants) ? instance.participants : []) {
      const participantId = normalizeString(participant?.id);
      const studentId = normalizeString(participant?.student_id);
      if (participantId && studentId) requests.push({ participantId, studentId, serviceId, lessonDate });
    }
  }
  if (requests.length === 0) return coverageByParticipantId;

  const authorizations = await loadHmoAuthorizations(client, { orgId, studentIds: requests.map((request) => request.studentId) });
  if (authorizations.length === 0) return coverageByParticipantId;

  const dates = requests.map((request) => request.lessonDate).sort();
  const facts = await loadBillingFacts(client, orgId, { from: dates[0], to: dates[dates.length - 1] });
  const usage = summarizeAuthorizationUsage(facts, { authorizations, now });
  const usedById = new Map([...usage].map(([id, counts]) => [id, counts.consumed_lessons]));
  const chargeByParticipant = new Map(computeLiveCharges(facts, { now }).charges
    .map((charge) => [charge.lesson_participant_id, charge]));

  for (const request of requests) {
    const decision = decideAuthorizationCoverage({ authorizations, usedById, ...request });
    const authorization = decision.authorization;
    if (!authorization && decision.status !== 'blocked') continue;
    const charge = chargeByParticipant.get(request.participantId);
    coverageByParticipantId.set(request.participantId, {
      status: charge?.blocked ? 'blocked' : decision.status,
      reason: charge?.blocked || decision.reason,
      authorization_id: decision.authorization_id,
      remaining_authorized_lessons: decision.remaining_authorized_lessons,
      hmo_provider_id: authorization?.provider_id || null,
      hmo_provider_name: authorization?.provider?.name || null,
      hmo_provider_track_id: authorization?.provider_track_id || null,
      hmo_provider_track_name: authorization?.provider_track?.name || null,
      authorization_reference: normalizeString(authorization?.authorization_reference) || null,
      authorized_lessons: authorization?.authorized_lessons ?? null,
      expires_at: authorization?.expires_at || null,
    });
  }
  return coverageByParticipantId;
}

export async function enrichLessonInstancesWithHmoCoverage(client, orgId, instances = [], { now = new Date() } = {}) {
  const normalizedInstances = Array.isArray(instances) ? instances : [];
  if (normalizedInstances.length === 0) {
    return [];
  }
  const coverageByParticipantId = await buildParticipantCoverageById(client, orgId, normalizedInstances, { now });
  return normalizedInstances.map((instance) => ({
    ...instance,
    participants: Array.isArray(instance?.participants)
      ? instance.participants.map((participant) => ({
          ...participant,
          hmo_coverage: coverageByParticipantId.get(participant?.id) || null,
        }))
      : [],
  }));
}

/**
 * The lessons each authorization has already committed, for the calendar generation: the live
 * engine's consumed lessons plus its reserved ones (scheduled lessons that have not ended, inside
 * the authorization's dates). Reads the billing facts of each client with an active authorization
 * among `authorizations` (all of their lessons: a slot counts whenever it was taken).
 * `clientProfileIdByStudentId` maps each student to their client profile.
 */
export async function loadAuthorizationCommittedLessons(client, orgId, authorizations = [], clientProfileIdByStudentId = new Map(), { now = new Date() } = {}) {
  const active = (authorizations || []).filter((row) => normalizeString(row?.status).toLowerCase() === 'active');
  const clientProfileIds = Array.from(new Set(active
    .map((row) => normalizeString(clientProfileIdByStudentId.get(row.student_id)))
    .filter(Boolean)));
  const committed = new Map();
  for (const facts of await Promise.all(clientProfileIds.map((clientProfileId) => loadBillingFacts(client, orgId, { clientProfileId })))) {
    for (const [id, counts] of summarizeAuthorizationUsage(facts, { authorizations: active, now })) {
      const lessons = counts.consumed_lessons + counts.reserved_lessons;
      if (lessons > 0) committed.set(id, lessons);
    }
  }
  return committed;
}
