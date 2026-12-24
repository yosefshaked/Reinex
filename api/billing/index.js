/* eslint-env node */
import {
  closeHmoMonthWithGap,
  closeHmoRejection,
  fetchHmoFunds,
  fetchHmoMonthBalances,
  fetchHmoOpenMonthCandidates,
  fetchHmoMonth,
  markHmoLinesSubmitted,
  rejectHmoSubmission,
  reopenHmoMonth,
  resubmitHmoLine,
  setHmoRejectionClientCharge,
  voidHmoSubmission,
} from '../_shared/hmo-pipeline.js';
import { currentMonthKey as orgCurrentMonthKey, isMonthKey } from '../_shared/local-time.js';
import { resolveBearerAuthorization } from '../_shared/http.js';
import { createSupabaseAdminClient, readSupabaseAdminConfig } from '../_shared/supabase-admin.js';
import { createActorClient } from '../_shared/history-actor.js';
import {
  ensureMembership,
  isAdminOrOffice,
  isAdminRole,
  normalizeString,
  readEnv,
  respond,
  resolveOrgId,
} from '../_shared/org-bff.js';
import { parseJsonBodyWithLimit } from '../_shared/validation.js';
import BillingLedgerService from '../_shared/BillingLedgerService.js';
import {
  fetchClientWallet,
  fetchClientsOverview,
} from '../_shared/student-billing.js';
import { attachErrorTracking, respondTracked, respondWithTracking, respondTrackedError } from '../_shared/error-events.js';


const MAX_BODY_BYTES = 96 * 1024;

function mapBillingActionError(errorCode, error = null) {
  const withDetails = (status) => ({
    status,
    body: {
      message: errorCode,
      ...(error?.details && typeof error.details === 'object' ? { details: error.details } : {}),
    },
  });
  switch (errorCode) {
    case 'hmo_provider_not_found':
      return { status: 404, body: { message: errorCode } };
    case 'missing_hmo_provider_id':
    case 'amount_must_be_positive_integer':
      return withDetails(400);
    case 'amount_too_large':
      return { status: 422, body: { message: errorCode } };
    case 'missing_student_id':
    case 'invalid_manual_credit_source_type':
    case 'invalid_manual_debit_source_type':
      return { status: 400, body: { message: errorCode } };
    default:
      return { status: 400, body: { message: errorCode || 'invalid_billing_action' } };
  }
}

export default async function (context, req) {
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
    context.log?.error?.('billing failed to validate token', { message: authError?.message });
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }
  if (authResult.error || !authResult.data?.user?.id) {
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  const userId = authResult.data.user.id;
  const supabase = createActorClient(adminConfig, { userId, requestId: context.invocationId });
  const body = method === 'GET'
    ? {}
    : parseJsonBodyWithLimit(req, MAX_BODY_BYTES, { mode: 'observe', context, endpoint: 'billing' });
  const orgId = resolveOrgId(req, body);
  if (!orgId) {
    return respond(context, 400, { message: 'invalid_org_id' });
  }
  attachErrorTracking(context, req, supabase, { orgId, userId, metadata: { endpoint: 'billing' } });

  let role = null;
  try {
    role = await ensureMembership(supabase, orgId, userId);
  } catch (membershipError) {
    context.log?.error?.('billing failed to verify membership', { message: membershipError?.message });
    return respondTracked(context, 500, { message: 'failed_to_verify_membership' }, undefined, { error: membershipError });
  }
  if (!role) {
    return respond(context, 403, { message: 'forbidden' });
  }

  if (!isAdminOrOffice(role)) {
    return respond(context, 403, { message: 'forbidden' });
  }

  const billingService = new BillingLedgerService({
    tenantClient: supabase,
    orgId,
    logger: {
      info: (message, details) => context.log?.info?.(message, details),
      warn: (message, details) => context.log?.warn?.(message, details),
      error: (message, details) => context.log?.error?.(message, details),
    },
  });

  if (method === 'GET') {
    const view = normalizeString(req?.query?.view).toLowerCase();
    const studentId = normalizeString(req?.query?.student_id);
    const clientProfileId = normalizeString(req?.query?.client_profile_id || req?.query?.clientProfileId);
    const hmoProviderId = normalizeString(req?.query?.hmo_provider_id || req?.query?.hmoProviderId);

    if (view === 'wallet') {
      if (!studentId && !clientProfileId) return respond(context, 400, { message: 'missing_client' });
      try {
        const wallet = await fetchClientWallet(supabase, { orgId, studentId, clientProfileId });
        if (!wallet) return respond(context, 404, { message: 'client_not_found' });
        return respond(context, 200, wallet);
      } catch (walletError) {
        context.log?.error?.('billing/wallet failed', { message: walletError?.message, code: walletError?.code });
        return respondTracked(context, 500, { message: 'billing_wallet_failed' }, undefined, { error: walletError });
      }
    }

    if (view === 'clients') {
      const month = normalizeString(req?.query?.month);
      if (month && !isMonthKey(month)) return respond(context, 400, { message: 'invalid_month' });
      try {
        return respond(context, 200, await fetchClientsOverview(supabase, { orgId, month: month || orgCurrentMonthKey() }));
      } catch (overviewError) {
        context.log?.error?.('billing/clients failed', { message: overviewError?.message, code: overviewError?.code });
        return respondTracked(context, 500, { message: 'billing_clients_failed' }, undefined, { error: overviewError });
      }
    }

    // The HMO pipeline (stage 7 S7): one fund's lessons of one month, by stage, and its payments.
    if (view === 'hmo_month') {
      const month = normalizeString(req?.query?.month);
      if (!hmoProviderId) return respond(context, 400, { message: 'missing_hmo_provider_id' });
      if (!isMonthKey(month)) return respond(context, 400, { message: 'invalid_month' });
      try {
        const monthView = await fetchHmoMonth(supabase, { orgId, providerId: hmoProviderId, month });
        if (!monthView) return respond(context, 404, { message: 'hmo_provider_not_found' });
        return respond(context, 200, monthView);
      } catch (monthError) {
        context.log?.error?.('billing/hmo_month failed', { message: monthError?.message, code: monthError?.code });
        return respondTracked(context, 500, { message: 'billing_hmo_month_failed' }, undefined, { error: monthError });
      }
    }

    // The funds rail: every active fund's month in one call, ordered by what needs the office.
    if (view === 'hmo_funds') {
      const month = normalizeString(req?.query?.month);
      if (!isMonthKey(month)) return respond(context, 400, { message: 'invalid_month' });
      try {
        return respond(context, 200, await fetchHmoFunds(supabase, { orgId, month }));
      } catch (fundsError) {
        context.log?.error?.('billing/hmo_funds failed', { message: fundsError?.message, code: fundsError?.code });
        return respondTracked(context, 500, { message: 'billing_hmo_funds_failed' }, undefined, { error: fundsError });
      }
    }

    // The open months before this one: first the months that may be open, then each month's balances.
    if (view === 'hmo_open_months') {
      try {
        return respond(context, 200, await fetchHmoOpenMonthCandidates(supabase, { orgId }));
      } catch (candidatesError) {
        context.log?.error?.('billing/hmo_open_months failed', { message: candidatesError?.message, code: candidatesError?.code });
        return respondTracked(context, 500, { message: 'billing_hmo_open_months_failed' }, undefined, { error: candidatesError });
      }
    }

    if (view === 'hmo_month_balances') {
      const month = normalizeString(req?.query?.month);
      if (!isMonthKey(month)) return respond(context, 400, { message: 'invalid_month' });
      try {
        return respond(context, 200, await fetchHmoMonthBalances(supabase, { orgId, month }));
      } catch (balancesError) {
        context.log?.error?.('billing/hmo_month_balances failed', { message: balancesError?.message, code: balancesError?.code });
        return respondTracked(context, 500, { message: 'billing_hmo_month_balances_failed' }, undefined, { error: balancesError });
      }
    }

    return respond(context, 400, { message: 'missing_view' });
  }

  if (!isAdminRole(role)) {
    return respond(context, 403, { message: 'forbidden' });
  }

  const action = normalizeString(body?.action).toLowerCase();

  try {
    if (method === 'POST' && action === 'append_manual_credit') {
      const result = await billingService.appendManualCredit({
        accountType: normalizeString(body?.account_type),
        accountRefId: normalizeString(body?.account_ref_id),
        amount: body?.amount,
        effectiveAt: normalizeString(body?.effective_at),
        actorUserId: userId,
        sourceType: normalizeString(body?.source_type),
        sourceId: normalizeString(body?.source_id) || null,
        externalReference: normalizeString(body?.external_reference) || null,
        notes: normalizeString(body?.notes) || null,
        metadata: body?.metadata && typeof body.metadata === 'object' ? body.metadata : {},
        idempotencyKey: normalizeString(body?.idempotency_key) || null,
      });
      return respond(context, result.duplicate ? 200 : 201, result);
    }

    if (method === 'POST' && action === 'append_manual_debit') {
      const result = await billingService.appendManualDebit({
        accountType: normalizeString(body?.account_type),
        accountRefId: normalizeString(body?.account_ref_id),
        amount: body?.amount,
        effectiveAt: normalizeString(body?.effective_at),
        actorUserId: userId,
        sourceType: normalizeString(body?.source_type),
        sourceId: normalizeString(body?.source_id) || null,
        externalReference: normalizeString(body?.external_reference) || null,
        notes: normalizeString(body?.notes) || null,
        metadata: body?.metadata && typeof body.metadata === 'object' ? body.metadata : {},
        idempotencyKey: normalizeString(body?.idempotency_key) || null,
      });
      return respond(context, result.duplicate ? 200 : 201, result);
    }

    if (method === 'POST' && action === 'mark_hmo_submitted') {
      const month = normalizeString(body?.month);
      const providerId = normalizeString(body?.hmo_provider_id);
      const participantIds = Array.isArray(body?.lesson_participant_ids) ? body.lesson_participant_ids : [];
      if (!providerId) return respond(context, 400, { message: 'missing_hmo_provider_id' });
      if (!isMonthKey(month)) return respond(context, 400, { message: 'invalid_month' });
      if (participantIds.length === 0) return respond(context, 400, { message: 'missing_lesson_participant_ids' });
      const result = await markHmoLinesSubmitted(supabase, { orgId, providerId, month, participantIds, actorUserId: userId });
      if (!result) return respond(context, 404, { message: 'hmo_provider_not_found' });
      return respond(context, 200, result);
    }

    if (method === 'POST' && action === 'void_hmo_submission') {
      const submissionId = normalizeString(body?.submission_id);
      if (!submissionId) return respond(context, 400, { message: 'missing_submission_id' });
      const voided = await voidHmoSubmission(supabase, { orgId, submissionId, actorUserId: userId });
      if (!voided) return respond(context, 404, { message: 'submission_not_found' });
      return respond(context, 200, { voided: voided.id });
    }

    // A partly paid month (owner decisions 2026-12-16): a line the fund rejected, and how it ends.
    if (method === 'POST' && action === 'reject_hmo_submission') {
      const submissionId = normalizeString(body?.submission_id);
      const reason = normalizeString(body?.reason);
      const clientCharge = normalizeString(body?.client_charge) || 'copay';
      if (!submissionId) return respond(context, 400, { message: 'missing_submission_id' });
      if (!['copay', 'full'].includes(clientCharge)) return respond(context, 400, { message: 'invalid_client_charge' });
      const rejected = await rejectHmoSubmission(supabase, { orgId, submissionId, reason, clientCharge, actorUserId: userId });
      if (!rejected) return respond(context, 404, { message: 'submission_not_found' });
      return respond(context, 200, { rejected: rejected.id });
    }

    if (method === 'POST' && action === 'set_hmo_rejection_charge') {
      const submissionId = normalizeString(body?.submission_id);
      const clientCharge = normalizeString(body?.client_charge);
      if (!submissionId) return respond(context, 400, { message: 'missing_submission_id' });
      if (!['copay', 'full'].includes(clientCharge)) return respond(context, 400, { message: 'invalid_client_charge' });
      const updated = await setHmoRejectionClientCharge(supabase, { orgId, submissionId, clientCharge });
      if (!updated) return respond(context, 404, { message: 'rejection_not_found' });
      return respond(context, 200, updated);
    }

    if (method === 'POST' && action === 'resubmit_hmo_line') {
      const month = normalizeString(body?.month);
      const providerId = normalizeString(body?.hmo_provider_id);
      const submissionId = normalizeString(body?.submission_id);
      if (!providerId) return respond(context, 400, { message: 'missing_hmo_provider_id' });
      if (!isMonthKey(month)) return respond(context, 400, { message: 'invalid_month' });
      if (!submissionId) return respond(context, 400, { message: 'missing_submission_id' });
      const result = await resubmitHmoLine(supabase, { orgId, providerId, month, submissionId, actorUserId: userId });
      if (result.status === 'not_found') return respond(context, 404, { message: 'rejection_not_found' });
      if (result.status === 'not_allowed') return respond(context, 409, { message: 'resubmit_not_allowed', reasons: result.reasons });
      return respond(context, 200, result);
    }

    if (method === 'POST' && action === 'close_hmo_rejection') {
      const submissionId = normalizeString(body?.submission_id);
      if (!submissionId) return respond(context, 400, { message: 'missing_submission_id' });
      const closed = await closeHmoRejection(supabase, { orgId, submissionId, note: normalizeString(body?.note), actorUserId: userId });
      if (!closed) return respond(context, 404, { message: 'rejection_not_found' });
      return respond(context, 200, { closed: closed.id });
    }

    if (method === 'POST' && action === 'close_hmo_month') {
      const month = normalizeString(body?.month);
      const providerId = normalizeString(body?.hmo_provider_id);
      const reason = normalizeString(body?.reason);
      if (!providerId) return respond(context, 400, { message: 'missing_hmo_provider_id' });
      if (!isMonthKey(month)) return respond(context, 400, { message: 'invalid_month' });
      if (!reason) return respond(context, 400, { message: 'missing_reason' });
      const result = await closeHmoMonthWithGap(supabase, { orgId, providerId, month, reason, actorUserId: userId });
      if (result.status === 'not_found') return respond(context, 404, { message: 'hmo_provider_not_found' });
      if (result.status === 'not_allowed') {
        return respond(context, 409, { message: 'month_close_not_allowed', payment: result.payment, open_rejections: result.open_rejections });
      }
      return respond(context, 201, result);
    }

    if (method === 'POST' && action === 'reopen_hmo_month') {
      const closureId = normalizeString(body?.closure_id);
      if (!closureId) return respond(context, 400, { message: 'missing_closure_id' });
      const reopened = await reopenHmoMonth(supabase, { orgId, closureId, actorUserId: userId });
      if (!reopened) return respond(context, 404, { message: 'closure_not_found' });
      return respond(context, 200, { reopened: reopened.id });
    }

    // Money received from a fund, for a service month (the month of lessons it pays for).
    if (method === 'POST' && action === 'record_hmo_payment') {
      const providerId = normalizeString(body?.hmo_provider_id);
      const serviceMonth = normalizeString(body?.service_month);
      if (!providerId) return respond(context, 400, { message: 'missing_hmo_provider_id' });
      if (!isMonthKey(serviceMonth)) return respond(context, 400, { message: 'invalid_service_month' });
      const result = await billingService.appendManualCredit({
        accountType: 'hmo_provider',
        accountRefId: providerId,
        amount: body?.amount,
        effectiveAt: normalizeString(body?.effective_at) || null,
        actorUserId: userId,
        sourceType: 'hmo_invoice_payment',
        externalReference: normalizeString(body?.external_reference) || null,
        notes: normalizeString(body?.notes) || null,
        serviceMonth: `${serviceMonth}-01`,
        idempotencyKey: normalizeString(body?.idempotency_key) || null,
      });
      return respond(context, result.duplicate ? 200 : 201, result);
    }

    if (method === 'POST' && action === 'reverse_transaction') {
      const result = await billingService.reverseTransaction({
        transactionId: normalizeString(body?.transaction_id),
        actorUserId: userId,
        reasonCode: normalizeString(body?.reason_code) || 'manual_reversal',
        effectiveAt: normalizeString(body?.effective_at) || null,
        notes: normalizeString(body?.notes) || null,
        sourceId: normalizeString(body?.source_id) || null,
        metadata: body?.metadata && typeof body.metadata === 'object' ? body.metadata : {},
      });
      return respond(context, 201, result);
    }
  } catch (error) {
    context.log?.warn?.('billing action failed', {
      action,
      message: error?.message,
      code: error?.code,
      details: error?.details || null,
    });
    const mapped = mapBillingActionError(error?.message || error?.code, error);
    // An amount above what the ledger can store is refused and recorded (error_events), so the
    // system admin sees it and the user gets a support code; it is never cut or saved as zero.
    if (mapped.body.message === 'amount_too_large') {
      return respondTrackedError(context, req, supabase, {
        status: 422, message: 'amount_too_large', error, orgId, userId, severity: 'warning',
        metadata: { action, amount: body?.amount ?? null },
      });
    }
    return respondWithTracking(context, req, supabase, mapped.status, mapped.body, { error, orgId, userId });
  }

  return respond(context, 405, { message: 'method_not_allowed' });
}
