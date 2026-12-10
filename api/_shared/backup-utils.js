/* eslint-env node */
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { withOrgScope } from './org-bff.js';
import { normalizeSettingsHistoryRestoreRow } from './dated-settings.js';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;

// Platform/control tables are intentionally excluded from tenant backups.
// Update this set whenever platform tables are added in database/setup-sql.js.
const SYSTEM_TABLES = new Set([
  'schema_migrations',
  'organizations',
  'profiles',
  'org_memberships',
  'org_invitations',
  'permission_registry',
  'active_routing',
  'audit_log',
  'impersonation_sessions',
  'admin_data',
  'error_events',
  'email_log',
  'contact_requests',
]);

/**
 * Read the server-managed backup encryption key from env.
 */
export function keyFromEnv(env = process.env ?? {}) {
  const hex = env?.BACKUP_ENCRYPTION_KEY;
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error('BACKUP_ENCRYPTION_KEY missing or invalid - must be 64 hex chars');
  }
  return Buffer.from(hex, 'hex');
}

/**
 * Encrypt JSON data with server-managed key
 * @param {object} data - Plain JS object to encrypt
 * @param {object} env - Environment variables
 * @returns {Promise<Buffer>} - Encrypted buffer
 */
export async function encryptBackup(data, env = process.env ?? {}) {
  const jsonString = JSON.stringify(data);
  const compressed = await gzipAsync(Buffer.from(jsonString, 'utf8'));
  
  const key = keyFromEnv(env);
  const iv = randomBytes(IV_LENGTH);
  
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const authTag = cipher.getAuthTag();
  
  // Format: [iv][authTag][encrypted]
  return Buffer.concat([iv, authTag, encrypted]);
}

/**
 * Decrypt backup file with server-managed key
 * @param {Buffer} encryptedData - Encrypted buffer
 * @param {object} env - Environment variables
 * @returns {Promise<object>} - Decrypted JSON object
 */
export async function decryptBackup(encryptedData, env = process.env ?? {}) {
  if (!Buffer.isBuffer(encryptedData) || encryptedData.length < IV_LENGTH + AUTH_TAG_LENGTH) {
    throw new Error('invalid_backup_format');
  }

  const iv = encryptedData.subarray(0, IV_LENGTH);
  const authTag = encryptedData.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
  const encrypted = encryptedData.subarray(IV_LENGTH + AUTH_TAG_LENGTH);
  
  const key = keyFromEnv(env);
  
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  const decompressed = await gunzipAsync(decrypted);
  
  return JSON.parse(decompressed.toString('utf8'));
}

/**
 * Tenant backup allow-list, ordered parent-first for restore.
 * Includes all org-scoped business tables from setup-sql.js and excludes
 * control/system/auth-managed tables such as organizations, profiles,
 * org_memberships, audit_log, and the other platform-only tables.
 */
export const EXPORT_TABLES = [
  'Settings',
  'Services',
  // After Services: a version references its service.
  'service_price_history',
  'Employees',
  // After Employees: an employee's own version references its employee.
  'SettingsHistory',
  'hmo_providers',
  'guardians',
  'client_profiles',
  // After client_profiles: the dated status and personal price of a client.
  'client_settings_history',
  'claim_batches',
  'dashboard_tasks',
  'forms',
  'shared_form_blocks',
  'Documents',
  'instructor_profiles',
  'instructor_service_capabilities',
  'instructor_break_templates',
  'instructor_breaks',
  'RateHistory',
  'hmo_provider_tracks',
  'hmo_track_price_history',
  'client_guardians',
  'students',
  'form_shared_block_links',
  'employee_attendance_records',
  'employee_leave_entries',
  'employee_leave_days',
  'employee_leave_balance_events',
  'finance_corrections',
  'otp_challenges',
  'form_submissions',
  'hmo_authorizations',
  'waiting_list_entries',
  'commitments',
  'ledger_transactions',
  'lesson_templates',
  'lesson_template_overrides',
  'lesson_template_participants',
  'lesson_instances',
  'lesson_participants',
  'grace_cancellation_requests',
  'instance_locks',
  'participant_locks',
  'calendar_instance_corrections',
  'ledger_accounts',
  'hmo_invoice_batches',
  'hmo_invoice_batch_items',
  'import_workspaces',
  'import_rows',
  'import_candidates',
  'import_commit_ledger',
  // Last: its rows reference participants, HMO authorizations and client profiles. Restoring those
  // tables above also adds history rows of the restore itself.
  'money_change_history',
];

const SINCE_THE_BEGINNING = '2000-01-01';

/**
 * The tables of a backup taken before the status and the prices were dated (migrations 0008 and
 * 0010), in today's shape: client_profiles.is_active, "Services".default_customer_charge_amount and
 * students.special_rate become versions from 2000-01-01, as the migrations did, and the columns are
 * dropped. A backup that already has the history tables is returned as it is.
 */
export function upgradeLegacyBackupTables(tables = {}) {
  const upgraded = { ...tables };
  const strip = (rows, column) => rows.map((row) => {
    if (!row || !Object.hasOwn(row, column)) return row;
    const { [column]: _dropped, ...rest } = row;
    return rest;
  });

  const services = Array.isArray(tables.Services) ? tables.Services : [];
  if (services.some((row) => row && Object.hasOwn(row, 'default_customer_charge_amount'))) {
    if (!Array.isArray(tables.service_price_history)) {
      upgraded.service_price_history = services
        .filter((row) => Number.isInteger(row?.default_customer_charge_amount) && row.default_customer_charge_amount >= 0)
        .map((row) => ({
          id: randomUUID(),
          org_id: row.org_id,
          service_id: row.id,
          effective_date: SINCE_THE_BEGINNING,
          amount: row.default_customer_charge_amount,
        }));
    }
    upgraded.Services = strip(services, 'default_customer_charge_amount');
  }

  const legacyClientRows = [];
  const profiles = Array.isArray(tables.client_profiles) ? tables.client_profiles : [];
  if (profiles.some((row) => row && Object.hasOwn(row, 'is_active'))) {
    profiles.filter((row) => row?.is_active === false).forEach((row) => legacyClientRows.push({
      id: randomUUID(),
      org_id: row.org_id,
      client_profile_id: row.id,
      setting_key: 'status',
      effective_date: SINCE_THE_BEGINNING,
      settings_value: 'inactive',
    }));
    upgraded.client_profiles = strip(profiles, 'is_active');
  }
  const students = Array.isArray(tables.students) ? tables.students : [];
  if (students.some((row) => row && Object.hasOwn(row, 'special_rate'))) {
    students
      .filter((row) => row?.client_profile_id && row.special_rate !== null && row.special_rate !== undefined)
      .forEach((row) => legacyClientRows.push({
        id: randomUUID(),
        org_id: row.org_id,
        client_profile_id: row.client_profile_id,
        setting_key: 'price',
        effective_date: SINCE_THE_BEGINNING,
        settings_value: { amount: row.special_rate },
      }));
    upgraded.students = strip(students, 'special_rate');
  }
  if (legacyClientRows.length && !Array.isArray(tables.client_settings_history)) {
    upgraded.client_settings_history = legacyClientRows;
  }

  // migrations/0013: the track amounts become a version from 2000-01-01, and an authorization amount
  // equal to its track's becomes empty (it follows the track).
  const TRACK_AMOUNT_COLUMNS = ['default_customer_charge_amount', 'default_insurer_claim_amount', 'default_post_coverage_customer_charge_amount'];
  const tracks = Array.isArray(tables.hmo_provider_tracks) ? tables.hmo_provider_tracks : [];
  if (tracks.some((row) => row && TRACK_AMOUNT_COLUMNS.some((column) => Object.hasOwn(row, column)))) {
    const trackById = new Map(tracks.map((row) => [row?.id, row]));
    if (!Array.isArray(tables.hmo_track_price_history)) {
      upgraded.hmo_track_price_history = tracks.filter(Boolean).map((row) => ({
        id: randomUUID(),
        org_id: row.org_id,
        track_id: row.id,
        effective_date: SINCE_THE_BEGINNING,
        customer_charge_amount: Number.isInteger(row.default_customer_charge_amount) ? row.default_customer_charge_amount : 0,
        insurer_claim_amount: Number.isInteger(row.default_insurer_claim_amount) ? row.default_insurer_claim_amount : 0,
        post_coverage_customer_charge_amount: Number.isInteger(row.default_post_coverage_customer_charge_amount)
          ? row.default_post_coverage_customer_charge_amount
          : null,
      }));
      const authorizations = Array.isArray(tables.hmo_authorizations) ? tables.hmo_authorizations : [];
      upgraded.hmo_authorizations = authorizations.map((row) => {
        const track = trackById.get(row?.provider_track_id);
        if (!row || !track) return row;
        const follow = (own, fromTrack) => (own !== null && own !== undefined && own === fromTrack ? null : own);
        return {
          ...row,
          covered_customer_charge_amount: follow(row.covered_customer_charge_amount, track.default_customer_charge_amount),
          covered_insurer_claim_amount: follow(row.covered_insurer_claim_amount, track.default_insurer_claim_amount),
          post_coverage_customer_charge_amount: follow(row.post_coverage_customer_charge_amount, track.default_post_coverage_customer_charge_amount),
        };
      });
    }
    upgraded.hmo_provider_tracks = TRACK_AMOUNT_COLUMNS.reduce((rows, column) => strip(rows, column), tracks);
  }
  return upgraded;
}

/** A row of a backup, as it can be written into today's schema (older backups predate some changes). */
export function normalizeRestoreRow(table, row) {
  if (table === 'SettingsHistory') return normalizeSettingsHistoryRestoreRow(row);
  return row;
}

async function assertBackupTableCoverage(tenantClient) {
  const { data: liveTableRows, error: liveTablesError } = await tenantClient
    .rpc('get_public_base_tables');

  if (liveTablesError) {
    throw new Error(`Backup aborted: get_public_base_tables RPC failed: ${liveTablesError.message}`);
  }

  if (!Array.isArray(liveTableRows)) {
    throw new Error('Backup aborted: get_public_base_tables RPC returned an invalid payload');
  }

  const livePublicTables = new Set(
    (liveTableRows || [])
      .map((row) => row?.table_name)
      .filter((tableName) => typeof tableName === 'string' && tableName.length > 0)
  );

  const liveTenantTableSet = new Set(
    [...livePublicTables].filter((tableName) => !SYSTEM_TABLES.has(tableName))
  );

  const backupTableSet = new Set(EXPORT_TABLES);
  const missingFromBackup = [...liveTenantTableSet]
    .filter((tableName) => !backupTableSet.has(tableName))
    .sort((a, b) => a.localeCompare(b));

  if (missingFromBackup.length > 0) {
    throw new Error(
      `Backup aborted: the following tables exist in the schema but are not included in the backup list: [${missingFromBackup.join(', ')}]. Update exportTenantData in backup-utils.js to include them.`
    );
  }

  const missingFromLive = EXPORT_TABLES
    .filter((tableName) => !liveTenantTableSet.has(tableName))
    .sort((a, b) => a.localeCompare(b));

  if (missingFromLive.length > 0) {
    console.warn(
      `[backup] The backup table list includes tables that are missing from the live schema (likely pending migration): [${missingFromLive.join(', ')}]`
    );
  }
}

/**
 * Export all tenant tables to a structured manifest
 *
 * @param {object} tenantClient - Supabase server-role client using ensureMembership or org mapping
 * @returns {Promise<object>} - Backup manifest
 */
export async function exportTenantData(tenantClient, orgId) {
  await assertBackupTableCoverage(tenantClient);

  const manifest = {
    version: '2.0',
    schema_version: 'reinex_v2',
    org_id: orgId,
    exported_at: new Date().toISOString(),
    tables: {},
    metadata: {
      total_records: 0,
    },
  };

  for (const table of EXPORT_TABLES) {
    try {
      const { data, error } = await withOrgScope(tenantClient, table, orgId).select('*');

      if (error) {
        throw new Error(`Failed to export ${table}: ${error.message}`);
      }

      manifest.tables[table] = data || [];
      manifest.metadata.total_records += (data || []).length;
    } catch (err) {
      // Log but continue with other tables
      manifest.tables[table] = [];
      manifest.metadata[`${table}_error`] = err.message;
    }
  }

  return manifest;
}

/**
 * Validate backup manifest structure
 * @param {object} manifest - Parsed backup JSON
 * @returns {{ valid: boolean, error?: string }}
 */
export function validateBackupManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, error: 'invalid_manifest' };
  }

  if (!manifest.version || !manifest.org_id || !manifest.tables) {
    return { valid: false, error: 'missing_required_fields' };
  }

  if (manifest.version !== '2.0') {
    return { valid: false, error: 'unsupported_manifest_version' };
  }

  return { valid: true };
}

/**
 * Restore data from backup manifest into tenant DB
 * @param {object} tenantClient - Supabase tenant client
 * @param {object} manifest - Validated backup manifest
 * @param {object} options - { clearExisting: boolean }
 * @returns {Promise<{ restored: number, errors: array }>}
 */
export async function restoreTenantData(tenantClient, manifest, { clearExisting = false } = {}) {
  const results = {
    restored: 0,
    errors: [],
  };

  const tablesToRestore = EXPORT_TABLES;
  const backupTables = upgradeLegacyBackupTables(manifest.tables || {});

  for (const table of tablesToRestore) {
    const rows = (backupTables[table] || []).map((row) => normalizeRestoreRow(table, row));
    if (!rows.length) continue;

    try {
      if (clearExisting) {
        const { error: deleteError } = await withOrgScope(tenantClient, table, manifest.org_id).delete();

        if (deleteError) {
          results.errors.push({ table, operation: 'clear', message: deleteError.message });
          continue;
        }
      }

      const { error: insertError } = await withOrgScope(tenantClient, table, manifest.org_id)
        .upsert(rows, { onConflict: 'id' });

      if (insertError) {
        results.errors.push({ table, operation: 'upsert', message: insertError.message });
      } else {
        results.restored += rows.length;
      }
    } catch (err) {
      results.errors.push({ table, operation: 'restore', message: err.message });
    }
  }

  return results;
}
