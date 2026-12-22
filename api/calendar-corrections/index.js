/* eslint-env node */
import { resolveBearerAuthorization } from '../_shared/http.js';
import { createSupabaseAdminClient, readSupabaseAdminConfig } from '../_shared/supabase-admin.js';
import { logAuditEvent, AUDIT_CATEGORIES } from '../_shared/audit-log.js';
import {
  ensureMembership,
  isAdminOrOffice,
  normalizeString,
  readEnv,
  respond,
  resolveOrgId,
  withOrgScope,
} from '../_shared/org-bff.js';
import { parseJsonBodyWithLimit } from '../_shared/validation.js';
import { parseExpectedVersion, respondWithVersionConflict } from '../_shared/calendar-editing.js';
import { buildInstanceCorrectionPreview } from '../_shared/calendar-corrections.js';
import { logTenantAuditEvent, TENANT_AUDIT_RETENTION } from '../_shared/tenant-audit.js';
import { ACTIVE_LESSON_INSTANCE_STATUSES, normalizeLessonInstanceStatus } from '../_shared/lesson-instance-status.js';
import BillingLedgerService from '../_shared/BillingLedgerService.js';
import { attachErrorTracking, respondTracked, respondTrackedError } from '../_shared/error-events.js';
import { createActorClient } from '../_shared/history-actor.js';


const MAX_BODY_BYTES = 128 * 1024;

function normalizeCorrectionMode(value) {
  const normalized = normalizeString(value).toLowerCase();
  if (['value_only', 'replacement_instance', 'participant_adjustment'].includes(normalized)) {
    return normalized;
  }
  return 'value_only';
}

function normalizeReasonCode(value) {
  const normalized = normalizeString(value).toLowerCase();
  return normalized || 'unspecified';
}

function normalizePatchObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeParticipantPatches(value) {
  return Array.isArray(value)
    ? value.filter((patch) => patch && typeof patch === 'object' && !Array.isArray(patch))
    : [];
}

async function createAppliedCorrectionArtifacts({ client, orgId, billingService, userId, preview, reasonCode, reasonText }) {
  const { data: correction, error: correctionError } = await withOrgScope(client, 'calendar_instance_corrections', orgId)
    .insert({
      original_instance_id: preview.original_instance_id,
      correction_mode: preview.correction_mode,
      reason_code: reasonCode,
      reason_text: reasonText,
      status: 'applied',
      instance_patch: preview.instance_patch,
      participant_patches: preview.participant_patches,
      effective_state: preview.effective_state,
      impact_snapshot: preview.impact_snapshot,
      created_by: userId,
      updated_by: userId,
      metadata: {
        requires_impact_warning: true,
      },
    })
    .select('*')
    .single();

  if (correctionError) {
    throw correctionError;
  }

  const createdArtifacts = {
    correction,
    ledger_adjustments: [],
  };

  // Instructor pay and lesson hours are computed from the lesson as corrected (effective_state),
  // so a correction writes no pay or attendance rows of its own.
  for (const participantImpact of preview.impact_snapshot?.billing?.affected_participants || []) {
    const delta = Number(participantImpact.delta_amount || 0);
    if (delta === 0 || !participantImpact.client_profile_id) {
      continue;
    }

    const accountType = participantImpact.student_id ? 'student' : 'client_profile';
    const accountRefId = participantImpact.student_id || participantImpact.client_profile_id;
    const sharedPayload = {
      accountType,
      accountRefId,
      amount: Math.abs(delta),
      effectiveAt: preview.impact_snapshot?.operational?.attendance_date || null,
      actorUserId: userId,
      sourceType: 'manual_adjustment',
      sourceId: correction.id,
      notes: reasonText,
      metadata: {
        correction_reason_code: reasonCode,
        correction_mode: preview.correction_mode,
        source_type: 'calendar_instance_correction',
        source_id: correction.id,
        original_instance_id: preview.original_instance_id,
        original_participant_id: participantImpact.participant_id,
      },
    };

    const ledgerAdjustment = delta > 0
      ? await billingService.appendManualDebit(sharedPayload)
      : await billingService.appendManualCredit(sharedPayload);

    createdArtifacts.ledger_adjustments.push(ledgerAdjustment);
  }

  return createdArtifacts;
}

export default async function calendarCorrections(context, req) {
  const method = String(req.method || 'GET').toUpperCase();
  const env = readEnv(context);
  const adminConfig = readSupabaseAdminConfig(env);

  if (!adminConfig.supabaseUrl || !adminConfig.serviceRoleKey) {
    return respondTrackedError(context, req, null, { status: 500, message: 'server_misconfigured' });
  }

  const authorization = resolveBearerAuthorization(req);
  if (!authorization?.token) {
    return respond(context, 401, { message: 'missing_bearer' });
  }

  const authClient = createSupabaseAdminClient(adminConfig);
  let authResult;
  try {
    authResult = await authClient.auth.getUser(authorization.token);
  } catch (authError) {
    context.log?.error?.('calendar-corrections failed to validate token', { message: authError?.message });
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }
  if (authResult.error || !authResult.data?.user?.id) {
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  const userId = authResult.data.user.id;
  // Writes carry the user to history_log (api/_shared/history-actor.js).
  const supabase = createActorClient(adminConfig, { userId, requestId: context.invocationId });
  const body = method === 'GET'
    ? {}
    : parseJsonBodyWithLimit(req, MAX_BODY_BYTES, { mode: 'observe', context, endpoint: 'calendar-corrections' });
  const orgId = resolveOrgId(req, body);

  if (!orgId) {
    return respond(context, 400, { message: 'invalid_org_id' });
  }
  attachErrorTracking(context, req, supabase, { orgId, userId, metadata: { endpoint: 'calendar-corrections' } });

  let role = null;
  try {
    role = await ensureMembership(supabase, orgId, userId);
  } catch (membershipError) {
    context.log?.error?.('calendar-corrections failed to verify membership', { message: membershipError?.message });
    return respondTracked(context, 500, { message: 'failed_to_verify_membership' }, undefined, { error: membershipError });
  }

  if (!role) {
    return respond(context, 403, { message: 'forbidden' });
  }

  if (!isAdminOrOffice(role)) {
    return respond(context, 403, { message: 'forbidden' });
  }

  const billingService = new BillingLedgerService({ tenantClient: supabase, orgId });

  if (method !== 'POST') {
    return respond(context, 405, { message: 'method_not_allowed' });
  }

  const action = normalizeString(body?.action).toLowerCase();
  if (!['preview', 'apply'].includes(action)) {
    return respond(context, 400, { message: 'invalid_action' });
  }

  const originalInstanceId = normalizeString(body?.original_instance_id || body?.originalInstanceId || body?.instance_id || body?.instanceId);
  if (!originalInstanceId) {
    return respond(context, 400, { message: 'missing_original_instance_id' });
  }

  const expectedVersion = parseExpectedVersion(body?.expected_version, body?.expectedVersion, body?.version);
  const correctionMode = normalizeCorrectionMode(body?.correction_mode || body?.correctionMode);
  const reasonCode = normalizeReasonCode(body?.reason_code || body?.reasonCode);
  const reasonText = normalizeString(body?.reason_text || body?.reasonText);
  const instancePatch = normalizePatchObject(body?.instance_patch || body?.instancePatch);
  const participantPatches = normalizeParticipantPatches(body?.participant_patches || body?.participantPatches);

  if (Object.prototype.hasOwnProperty.call(instancePatch, 'status')) {
    const normalizedStatus = normalizeLessonInstanceStatus(instancePatch.status);
    if (!ACTIVE_LESSON_INSTANCE_STATUSES.has(normalizedStatus)) {
      return respond(context, 400, { message: 'invalid_instance_patch_status' });
    }
    instancePatch.status = normalizedStatus;
  }

  if (action === 'apply' && !reasonText) {
    return respond(context, 400, { message: 'missing_reason_text' });
  }

  let preview;
  try {
    preview = await buildInstanceCorrectionPreview(supabase, {
      orgId,
      originalInstanceId,
      correctionMode,
      instancePatch,
      participantPatches,
    });
  } catch (error) {
    if (error?.code === 'cancelled_instance_has_attended_participants'
      || error?.code === 'completed_instance_has_scheduled_participants'
      || error?.code === 'invalid_participant_patch_status') {
      return respond(context, 422, {
        message: error.code,
        details: error.details || {},
      });
    }
    context.log?.error?.('calendar-corrections failed to build preview', { message: error?.message, originalInstanceId });
    return respondTracked(context, 500, { message: 'failed_to_build_correction_preview' }, undefined, {
      error,
      metadata: { original_instance_id: originalInstanceId, action },
    });
  }

  if (!preview) {
    return respond(context, 404, { message: 'lesson_instance_not_found' });
  }

  if (action === 'preview') {
    // Preview is intentionally read-only: no writes, no side effects, no optimistic-lock enforcement.
    return respond(context, 200, preview);
  }

  if (expectedVersion !== null && preview.instance_version !== expectedVersion) {
    return respondWithVersionConflict(context, {
      resourceType: 'lesson_instance',
      resourceId: originalInstanceId,
      expectedVersion,
      currentVersion: preview.instance_version,
    });
  }

  if (body?.impact_warning_acknowledged !== true) {
    return respond(context, 400, { message: 'impact_warning_not_acknowledged' });
  }

  try {
    const result = await createAppliedCorrectionArtifacts({
      client: supabase,
      orgId,
      billingService,
      userId,
      preview,
      reasonCode,
      reasonText,
    });

    await logAuditEvent(supabase, {
      orgId,
      userId,
      userEmail: authResult.data.user.email || '',
      userRole: role,
      actionType: 'locked_correction.applied',
      actionCategory: AUDIT_CATEGORIES.CALENDAR,
      resourceType: 'lesson_instance',
      resourceId: originalInstanceId,
      details: {
        correction_id: result.correction.id,
        ledger_adjustment_ids: result.ledger_adjustments.map((entry) => entry.transactionId || entry.id),
      },
    });

    await logTenantAuditEvent(supabase, {
      orgId,
      actorUserId: userId,
      eventType: 'calendar.instance.corrected',
      retentionCategory: TENANT_AUDIT_RETENTION.CRITICAL,
      resourceType: 'lesson_instance',
      resourceId: originalInstanceId,
      afterState: result.correction,
      details: {
        ledger_adjustment_ids: result.ledger_adjustments.map((entry) => entry.transactionId || entry.id),
      },
    });

    return respond(context, 201, {
      message: 'correction_applied',
      preview,
      ...result,
    });
  } catch (error) {
    context.log?.error?.('calendar-corrections failed to apply correction', { message: error?.message, originalInstanceId });
    return respondTracked(context, 500, { message: 'failed_to_apply_correction' }, undefined, {
      error,
      metadata: { original_instance_id: originalInstanceId, action },
    });
  }
}
