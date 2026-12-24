/* eslint-env node */
/**
 * The org features the system admin turns on and off (organizations.permissions).
 *
 * permission_registry holds each key and its default; this catalog holds what the console shows
 * for it: a one-line explanation of what the feature does today, and whether it can be used yet.
 * api/_shared/org-features.test.js fails when a registry key has no entry here, when an entry has
 * no registry key, or when an entry marked available is read by no code.
 *
 * status:
 *   'available'      the feature works when it is on.
 *   'not_available'  turning it on has no effect yet (no screen, or no code); it can be set ahead.
 *   'global'         the value is read from the registry default for every org; the org's own
 *                    value has no effect, so the console shows it read-only.
 */
import { logAuditEvent, AUDIT_ACTIONS, AUDIT_CATEGORIES } from './audit-log.js';

export const STORAGE_ACCESS_OPTIONS = Object.freeze([
  { value: false, label: 'Locked' },
  { value: 'byos_only', label: 'Own storage only' },
  { value: 'managed_only', label: 'Managed storage only' },
  { value: 'all', label: 'Own or managed storage' },
  { value: 'read_only_grace', label: 'Read-only (grace period)' },
]);

export const ORG_FEATURES = Object.freeze([
  {
    key: 'session_reports_enabled',
    group: 'Sessions',
    label: 'Session reports',
    description: 'Instructors fill a report for each student once a lesson starts; adds the reports tab and pending reports.',
    kind: 'boolean',
    status: 'available',
  },
  {
    key: 'session_form_preanswers_enabled',
    group: 'Sessions',
    label: 'Preconfigured answers',
    description: "A service's report form offers ready-made answers to its text questions.",
    kind: 'boolean',
    status: 'available',
  },
  {
    key: 'session_form_preanswers_cap',
    group: 'Sessions',
    label: 'Preconfigured answers cap',
    description: 'The most ready-made answers one question can have.',
    kind: 'number',
    min: 1,
    max: 500,
    status: 'available',
  },
  {
    key: 'can_export_pdf_reports',
    group: 'Sessions',
    label: 'PDF export of reports',
    description: "Exports a student's session reports to a PDF file; no screen offers it yet.",
    kind: 'boolean',
    status: 'not_available',
  },
  {
    key: 'can_use_custom_logo_on_exports',
    group: 'Sessions',
    label: 'Logo on PDF exports',
    description: "Prints the org's logo on the PDF export of reports.",
    kind: 'boolean',
    status: 'not_available',
  },
  {
    key: 'can_reupload_legacy_reports',
    group: 'Sessions',
    label: 'Re-upload legacy reports',
    description: "Replaces a student's legacy reports by uploading the file again; no screen offers it yet.",
    kind: 'boolean',
    status: 'not_available',
  },
  {
    key: 'logo_enabled',
    group: 'Branding',
    label: 'Custom logo',
    description: "Admins set the org's logo in Settings; it shows in the app header and on pay printouts.",
    kind: 'boolean',
    status: 'available',
  },
  {
    key: 'backup_local_enabled',
    group: 'Backup and storage',
    label: 'Local backup',
    description: 'Admins download an encrypted backup file in Settings and restore the org from it.',
    kind: 'boolean',
    status: 'available',
  },
  {
    key: 'backup_oauth_enabled',
    group: 'Backup and storage',
    label: 'Cloud backup',
    description: 'Backs up the org to Google Drive or OneDrive.',
    kind: 'boolean',
    status: 'not_available',
  },
  {
    key: 'storage_access_level',
    group: 'Backup and storage',
    label: 'File storage',
    description: 'Which file storage admins can connect in Settings: their own cloud storage, managed storage, or both.',
    kind: 'storage_access',
    status: 'available',
  },
  {
    key: 'storage_grace_period_days',
    group: 'Backup and storage',
    label: 'Storage grace period',
    description: 'Days to download files after storage is disconnected, before they are deleted.',
    kind: 'number',
    unit: 'days',
    min: 1,
    max: 365,
    status: 'global',
  },
]);

const FEATURE_BY_KEY = new Map(ORG_FEATURES.map((feature) => [feature.key, feature]));

export function findOrgFeature(key) {
  return FEATURE_BY_KEY.get(key) ?? null;
}

/**
 * Checks a value the console sends for one feature.
 * @returns {{ ok: true, value: unknown } | { ok: false, code: string }}
 */
export function validateOrgFeatureValue(key, value) {
  const feature = findOrgFeature(key);
  if (!feature) return { ok: false, code: 'unknown_feature' };
  if (feature.status === 'global') return { ok: false, code: 'feature_is_global' };
  if (feature.kind === 'boolean') {
    return typeof value === 'boolean' ? { ok: true, value } : { ok: false, code: 'invalid_feature_value' };
  }
  if (feature.kind === 'number') {
    const valid = Number.isInteger(value) && value >= feature.min && value <= feature.max;
    return valid ? { ok: true, value } : { ok: false, code: 'invalid_feature_value' };
  }
  if (feature.kind === 'storage_access') {
    const valid = STORAGE_ACCESS_OPTIONS.some((option) => option.value === value);
    return valid ? { ok: true, value } : { ok: false, code: 'invalid_feature_value' };
  }
  return { ok: false, code: 'invalid_feature_value' };
}

/**
 * The console rows for one org: each catalog feature with its value in the org, its registry default,
 * and whether the org's value is the default. A key the org has not stored yet reads as its default.
 */
export function buildOrgFeatureRows(permissions, registryDefaults) {
  const stored = permissions && typeof permissions === 'object' ? permissions : {};
  return ORG_FEATURES.map((feature) => {
    const defaultValue = registryDefaults?.[feature.key] ?? null;
    const value = feature.status === 'global'
      ? defaultValue
      : (Object.prototype.hasOwnProperty.call(stored, feature.key) ? stored[feature.key] : defaultValue);
    return {
      ...feature,
      value,
      default_value: defaultValue,
      is_default: JSON.stringify(value) === JSON.stringify(defaultValue),
    };
  });
}

const MAX_WRITE_ATTEMPTS = 3;

/**
 * Sets one key of organizations.permissions and writes the audit row.
 *
 * The update applies only while updated_at still has the value it was read with, so a change made
 * between the read and the write is never overwritten; the write is then retried on the new row.
 * @returns {Promise<{ permissions: object, previous: unknown } | null>} null when the org is missing.
 */
export async function setOrgPermission(supabase, { orgId, key, value, admin, source }) {
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
    const { data: orgRow, error: fetchError } = await supabase
      .from('organizations')
      .select('id, permissions, updated_at')
      .eq('id', orgId)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!orgRow) return null;

    const current = orgRow.permissions && typeof orgRow.permissions === 'object' ? orgRow.permissions : {};
    const previous = Object.prototype.hasOwnProperty.call(current, key) ? current[key] : null;
    const permissions = { ...current, [key]: value };

    let update = supabase
      .from('organizations')
      .update({ permissions, updated_at: new Date().toISOString() })
      .eq('id', orgId);
    update = orgRow.updated_at === null ? update.is('updated_at', null) : update.eq('updated_at', orgRow.updated_at);
    const { data: updated, error: updateError } = await update.select('id');
    if (updateError) throw updateError;
    if (!Array.isArray(updated) || updated.length === 0) continue;

    let actionType = AUDIT_ACTIONS.PERMISSION_UPDATED;
    if (value === true) actionType = AUDIT_ACTIONS.PERMISSION_ENABLED;
    if (value === false) actionType = AUDIT_ACTIONS.PERMISSION_DISABLED;
    await logAuditEvent(supabase, {
      orgId,
      userId: admin.userId,
      userEmail: admin.email,
      userRole: 'system_admin',
      actionType,
      actionCategory: AUDIT_CATEGORIES.PERMISSIONS,
      resourceType: 'organization',
      resourceId: orgId,
      details: { permission_key: key, previous, value },
      metadata: { source },
    });
    return { permissions, previous };
  }
  throw Object.assign(new Error('permission_write_conflict'), { code: 'permission_write_conflict' });
}
