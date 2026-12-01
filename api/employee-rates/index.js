/* eslint-env node */
/**
 * Employee pay rates (RateHistory): the dated rates pay is calculated from.
 *
 * GET  ?org_id&employee_id            -> { rates, today }
 * POST { org_id, employee_id, pay_basis, service_id?, rate, effective_date, notes?, replace_existing? }
 * DELETE { org_id, employee_id, rate_id } -> { cancelled: true, rate }: cancels one rate that has not
 *   started yet (effective date after the org's today). 400 dated_version_not_in_future for a current
 *   or past rate, 404 rate_not_found.
 *
 * A rate is never edited in place: saving adds a row "from this date on". Saving on a date that already
 * has a rate of that kind is refused unless `replace_existing` is true.
 */
import { resolveBearerAuthorization } from '../_shared/http.js';
import { createSupabaseAdminClient, readSupabaseAdminConfig } from '../_shared/supabase-admin.js';
import {
  ensureMembership,
  normalizeString,
  readEnv,
  respond,
  resolveOrgId,
  withOrgScope,
} from '../_shared/org-bff.js';
import { parseJsonBodyWithLimit } from '../_shared/validation.js';
import { canManageEmployeeOps } from '../_shared/employee-finance.js';
import { attachErrorTracking, respondTracked, respondWithTracking, respondTrackedError } from '../_shared/error-events.js';
import {
  buildRateChangeWarnings,
  cancelFutureRate,
  loadRateHistoryRows,
  validateRateInput,
} from '../_shared/rate-history.js';
import { todayKey } from '../_shared/local-time.js';

const MAX_BODY_BYTES = 16 * 1024;

function respondRatesError(context, status, message, error, metadata = {}) {
  return respondTracked(context, status, { message }, undefined, { error, metadata });
}

export default async function employeeRates(context, req) {
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST' && method !== 'DELETE') {
    return respond(context, 405, { message: 'method_not_allowed' });
  }

  const env = readEnv(context);
  const adminConfig = readSupabaseAdminConfig(env);
  if (!adminConfig.supabaseUrl || !adminConfig.serviceRoleKey) {
    context.log?.error?.('employee-rates missing Supabase admin credentials');
    return respondTrackedError(context, req, null, { status: 500, message: 'server_misconfigured' });
  }

  const authorization = resolveBearerAuthorization(req);
  if (!authorization?.token) {
    return respond(context, 401, { message: 'missing_bearer' });
  }

  const supabase = createSupabaseAdminClient(adminConfig);
  let authResult;
  try {
    authResult = await supabase.auth.getUser(authorization.token);
  } catch (authError) {
    context.log?.error?.('employee-rates failed to validate token', { message: authError?.message });
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }
  if (authResult.error || !authResult.data?.user?.id) {
    return respond(context, 401, { message: 'invalid_or_expired_token' });
  }

  const userId = authResult.data.user.id;
  const body = method === 'GET'
    ? {}
    : parseJsonBodyWithLimit(req, MAX_BODY_BYTES, { mode: 'observe', context, endpoint: 'employee-rates' });
  const orgId = resolveOrgId(req, body);
  if (!orgId) {
    return respond(context, 400, { message: 'invalid_org_id' });
  }

  attachErrorTracking(context, req, supabase, { orgId, userId, metadata: { endpoint: 'employee-rates' } });

  let role = null;
  try {
    role = await ensureMembership(supabase, orgId, userId);
  } catch (membershipError) {
    context.log?.error?.('employee-rates failed to verify membership', { message: membershipError?.message });
    return respondRatesError(context, 500, 'failed_to_verify_membership', membershipError, { action: 'verify_membership' });
  }
  if (!role || !canManageEmployeeOps(role)) {
    return respond(context, 403, { message: 'forbidden' });
  }

  const employeeId = normalizeString(method === 'GET' ? req?.query?.employee_id : body?.employee_id);
  if (!employeeId) {
    return respond(context, 400, { message: 'missing_employee_id' });
  }

  if (method === 'DELETE') {
    const cancelled = await cancelFutureRate(supabase, orgId, {
      employeeId,
      rateId: body?.rate_id,
      today: todayKey(),
    });
    if (cancelled.error) {
      if (cancelled.cause) {
        context.log?.error?.('employee-rates failed to cancel the rate', { message: cancelled.cause.message, employeeId });
        return respondRatesError(context, cancelled.status || 500, cancelled.error, cancelled.cause, { action: 'cancel_rate', employee_id: employeeId });
      }
      return respondWithTracking(context, req, supabase, cancelled.status || 400, { message: cancelled.error }, { error: cancelled.error, orgId, userId });
    }
    return respond(context, 200, { cancelled: true, rate: cancelled.rate, today: todayKey() });
  }

  if (method === 'GET') {
    try {
      const rates = await loadRateHistoryRows(supabase, orgId, { employeeIds: [employeeId] });
      return respond(context, 200, { rates, today: todayKey() });
    } catch (loadError) {
      context.log?.error?.('employee-rates failed to load rates', { message: loadError?.message, employeeId });
      return respondRatesError(context, 500, 'failed_to_load_rates', loadError, { action: 'load_rates', employee_id: employeeId });
    }
  }

  const { value: input, error: inputError } = validateRateInput({
    employeeId,
    payBasis: body?.pay_basis,
    serviceId: body?.service_id,
    rate: body?.rate,
    effectiveDate: body?.effective_date,
  });
  if (inputError) {
    return respond(context, 400, { message: inputError });
  }

  try {
    const { data: employee, error: employeeError } = await withOrgScope(supabase, 'Employees', orgId)
      .select('id')
      .eq('id', input.employeeId)
      .maybeSingle();
    if (employeeError) throw employeeError;
    if (!employee) {
      return respond(context, 404, { message: 'employee_not_found' });
    }

    if (input.serviceId) {
      const { data: service, error: serviceError } = await withOrgScope(supabase, 'Services', orgId)
        .select('id')
        .eq('id', input.serviceId)
        .maybeSingle();
      if (serviceError) throw serviceError;
      if (!service) {
        return respond(context, 404, { message: 'service_not_found' });
      }
    }

    const existingRows = await loadRateHistoryRows(supabase, orgId, { employeeIds: [input.employeeId] });
    const { warnings, existingOnDate } = buildRateChangeWarnings(existingRows, input, todayKey());

    if (existingOnDate && body?.replace_existing !== true) {
      return respond(context, 409, {
        message: 'rate_exists_on_date',
        existing_rate: existingOnDate,
        warnings,
      });
    }

    const notes = normalizeString(body?.notes) || null;
    const payload = {
      employee_id: input.employeeId,
      service_id: input.serviceId,
      pay_basis: input.payBasis,
      rate: input.rate,
      effective_date: input.effectiveDate,
      notes,
      created_by: userId,
      metadata: { source: 'employee-rates' },
    };

    let saved = null;
    if (existingOnDate) {
      // The kind is replaced along with the amount. Only one lesson rate applies on a date, so
      // replacing an hourly rate with a per-session one has to change pay_basis too — otherwise the
      // office picks "למפגש" and the row stays hourly, and the amount is multiplied by the lesson.
      const { data, error } = await withOrgScope(supabase, 'RateHistory', orgId)
        .update({
          rate: payload.rate,
          pay_basis: payload.pay_basis,
          service_id: payload.service_id,
          notes,
          created_by: userId,
          metadata: { source: 'employee-rates', replaced_at: new Date().toISOString() },
        })
        .eq('id', existingOnDate.id)
        .select('id, employee_id, service_id, pay_basis, rate, effective_date, created_at, notes, metadata')
        .single();
      if (error) throw error;
      saved = data;
    } else {
      const { data, error } = await withOrgScope(supabase, 'RateHistory', orgId)
        .insert(payload)
        .select('id, employee_id, service_id, pay_basis, rate, effective_date, created_at, notes, metadata')
        .single();
      if (error) throw error;
      saved = data;
    }

    return respond(context, 200, {
      rate: saved,
      warnings,
      today: todayKey(),
    });
  } catch (saveError) {
    context.log?.error?.('employee-rates failed to save the rate', { message: saveError?.message, employeeId });
    return respondRatesError(context, 500, 'failed_to_save_rate', saveError, {
      action: 'save_rate',
      employee_id: employeeId,
      pay_basis: input.payBasis,
    });
  }
}
