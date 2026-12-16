// @ts-check
/* eslint-env node */
import BillingLedgerService from './BillingLedgerService.js';
import { normalizeString, withOrgScope } from './org-bff.js';
import { loadHmoAuthorizations } from './hmo.js';
import { computeClientWallets, computeLiveCharges, loadBillingFacts } from './billing-facts.js';
import { buildClientStatement, buildClientsOverview } from './client-wallet.js';

export const INTAKE_FINANCE_NOTICE_TTL_DAYS = 30;

const INTAKE_FINANCE_NOTICE_TTL_MS = INTAKE_FINANCE_NOTICE_TTL_DAYS * 24 * 60 * 60 * 1000;
const PAYMENT_PATH_LABELS = {
  hmo: 'גורם מממן',
  private: 'תשלום פרטי',
  unsure: 'צריך עזרה בבחירת מסלול',
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizePaymentPathIntent(value) {
  const normalized = normalizeString(value).toLowerCase();
  return Object.prototype.hasOwnProperty.call(PAYMENT_PATH_LABELS, normalized) ? normalized : '';
}

function parseDateMs(value) {
  const normalized = normalizeString(value);
  if (!normalized) return NaN;
  const parsed = new Date(normalized).getTime();
  return Number.isFinite(parsed) ? parsed : NaN;
}

function resolveNoticeReferenceAt(entry) {
  const metadata = isPlainObject(entry?.metadata) ? entry.metadata : {};
  return normalizeString(metadata.matched_at)
    || normalizeString(metadata.submitted_at)
    || normalizeString(entry?.created_at)
    || '';
}

export function buildIntakeFinanceNotice({
  entry = null,
  hasFinanceActivity = false,
  hasHmoAuthorization = false,
  now = new Date(),
} = {}) {
  if (!entry?.id || hasFinanceActivity || hasHmoAuthorization) {
    return null;
  }

  const metadata = isPlainObject(entry?.metadata) ? entry.metadata : {};
  const paymentPathIntent = normalizePaymentPathIntent(metadata.payment_path_intent);
  if (!paymentPathIntent) {
    return null;
  }

  const referenceAt = resolveNoticeReferenceAt(entry);
  const referenceMs = parseDateMs(referenceAt);
  const nowMs = now instanceof Date ? now.getTime() : parseDateMs(now);
  if (!Number.isFinite(referenceMs) || !Number.isFinite(nowMs)) {
    return null;
  }

  const expiresAtMs = referenceMs + INTAKE_FINANCE_NOTICE_TTL_MS;
  if (nowMs > expiresAtMs) {
    return null;
  }

  return {
    waiting_list_entry_id: entry.id,
    payment_path_intent: paymentPathIntent,
    label: PAYMENT_PATH_LABELS[paymentPathIntent],
    hmo_provider_name: paymentPathIntent === 'hmo' ? (normalizeString(metadata.hmo_provider_name) || null) : null,
    hmo_approval_status: paymentPathIntent === 'hmo' ? (normalizeString(metadata.hmo_approval_status) || null) : null,
    matched_at: normalizeString(metadata.matched_at) || null,
    submitted_at: normalizeString(metadata.submitted_at) || null,
    reference_at: referenceAt,
    expires_at: new Date(expiresAtMs).toISOString(),
  };
}

async function loadMatchedWaitingListEntryForStudent(tenantClient, {
  orgId = '',
  studentId = '',
  clientProfileId = '',
} = {}) {
  const normalizedOrgId = normalizeString(orgId);
  const normalizedStudentId = normalizeString(studentId);
  const normalizedClientProfileId = normalizeString(clientProfileId);
  if (!normalizedOrgId || (!normalizedStudentId && !normalizedClientProfileId)) {
    return null;
  }

  const selectColumns = 'id, student_id, client_profile_id, desired_service_id, status, metadata, created_at';
  const loadByColumn = async (column, value) => {
    if (!value) return [];
    const { data, error } = await withOrgScope(tenantClient, 'waiting_list_entries', normalizedOrgId)
      .select(selectColumns)
      .eq(column, value)
      .eq('status', 'matched')
      .order('created_at', { ascending: false })
      .limit(10);

    if (error) {
      if (error.code === '42P01') {
        return [];
      }
      throw error;
    }
    return Array.isArray(data) ? data : [];
  };

  const rows = [
    ...await loadByColumn('client_profile_id', normalizedClientProfileId),
    ...await loadByColumn('student_id', normalizedStudentId),
  ];
  const byId = new Map(rows.map((row) => [row.id, row]));
  return Array.from(byId.values())
    .filter((row) => normalizePaymentPathIntent(row?.metadata?.payment_path_intent))
    .sort((a, b) => {
      const aMs = parseDateMs(resolveNoticeReferenceAt(a)) || 0;
      const bMs = parseDateMs(resolveNoticeReferenceAt(b)) || 0;
      return bMs - aMs;
    })[0] || null;
}

/**
 * The waiting-list funding notice of a new student: shown until the wallet has any activity (a
 * charged lesson or a payment) or the student has an HMO authorization.
 */
async function loadStudentIntakeFinanceNotice(tenantClient, {
  orgId = '',
  studentId = '',
  clientProfileId = '',
  hasFinanceActivity = false,
  hasHmoAuthorization = false,
} = {}) {
  const normalizedStudentId = normalizeString(studentId);
  if (!normalizedStudentId || hasFinanceActivity || hasHmoAuthorization) {
    return null;
  }

  const entry = await loadMatchedWaitingListEntryForStudent(tenantClient, {
    orgId,
    studentId: normalizedStudentId,
    clientProfileId,
  });

  return buildIntakeFinanceNotice({ entry, hasFinanceActivity, hasHmoAuthorization });
}

/** Whether a wallet statement has any money in it: a charged lesson, or a payment or adjustment not cancelled. */
function statementHasActivity(statement) {
  return (statement?.lines || []).some((line) => (
    line.kind === 'lesson' ? line.counted && line.amount !== 0 : !line.cancelled_on && line.amount !== 0
  ));
}

/** The client profile of a student, or null. */
async function resolveStudentClientProfileId(tenantClient, orgId, studentId) {
  const { data, error } = await withOrgScope(tenantClient, 'students', orgId)
    .select('client_profile_id')
    .eq('id', studentId)
    .maybeSingle();
  if (error) throw error;
  return data?.client_profile_id || null;
}

/**
 * The wallet of one client (stage 7 S6): the statement of all time and its balance. A student is
 * read through its client profile; the student page also gets the intake finance notice.
 * Returns null when the student or the client is not found.
 */
export async function fetchClientWallet(tenantClient, { orgId = '', studentId = '', clientProfileId = '', now = new Date() } = {}) {
  const normalizedStudentId = normalizeString(studentId);
  const resolvedClientProfileId = normalizeString(clientProfileId)
    || (normalizedStudentId ? await resolveStudentClientProfileId(tenantClient, orgId, normalizedStudentId) : null);
  if (!resolvedClientProfileId) return null;

  const facts = await loadBillingFacts(tenantClient, orgId, { clientProfileId: resolvedClientProfileId });
  if (!facts.clients.some((row) => row.id === resolvedClientProfileId)) return null;
  const { charges } = computeLiveCharges(facts, { now });
  const wallets = computeClientWallets(facts, charges);
  const statement = buildClientStatement({
    facts,
    charges,
    wallet: wallets.get(resolvedClientProfileId),
    clientProfileId: resolvedClientProfileId,
  });
  if (!normalizedStudentId) return statement;

  const authorizations = await loadHmoAuthorizations(tenantClient, { orgId, studentId: normalizedStudentId, activeOnly: true });
  return {
    ...statement,
    intake_finance_notice: await loadStudentIntakeFinanceNotice(tenantClient, {
      orgId,
      studentId: normalizedStudentId,
      clientProfileId: resolvedClientProfileId,
      hasFinanceActivity: statementHasActivity(statement),
      hasHmoAuthorization: authorizations.length > 0,
    }),
  };
}

/** The "חיובי לקוחות" overview of the organisation for one month ('YYYY-MM'). */
export async function fetchClientsOverview(tenantClient, { orgId = '', month = '', now = new Date() } = {}) {
  const facts = await loadBillingFacts(tenantClient, orgId);
  const { charges } = computeLiveCharges(facts, { now });
  const wallets = computeClientWallets(facts, charges);
  return buildClientsOverview({ facts, charges, wallets, month: normalizeString(month) || null });
}
