/* eslint-env node */
import { utcDateKey } from '../_shared/local-time.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { createSingleClient, readEnv, respond } from '../_shared/org-bff.js';
import { getSupabaseAdminClient } from '../_shared/supabase-admin.js';
import {
  encryptBackup,
  exportTenantData,
} from '../_shared/backup-utils.js';
import { appendBackupHistory, isBackupFileExpired } from '../_shared/backup-history.js';
import { getStorageDriver } from '../cross-platform/storage-drivers/index.js';
import { logSystemAuditEvent, AUDIT_ACTIONS, AUDIT_CATEGORIES } from '../_shared/audit-log.js';
import { attachErrorTracking, respondTracked, respondTrackedError } from '../_shared/error-events.js';


const SERVICE_KEY_HEADER = 'x-backup-service-key';

function getHeaderValue(req, name) {
  const headers = req?.headers || {};
  return headers[name] || headers[name.toLowerCase()] || headers[name.toUpperCase()] || '';
}

function buildBackupFilename(orgId, date = new Date()) {
  return `backups/${orgId}/${utcDateKey(date)}.enc`;
}

export default async function backupRun(context, req) {
  const env = readEnv(context);

  try {
    const expectedServiceKey = env?.BACKUP_SERVICE_KEY;
    if (!expectedServiceKey) {
      context.log?.error?.('backup-run missing BACKUP_SERVICE_KEY');
      return respondTrackedError(context, req, getSupabaseAdminClient(env), {
        status: 500, message: 'server_misconfigured', error: 'missing_backup_service_key',
      });
    }

    const suppliedServiceKey = getHeaderValue(req, SERVICE_KEY_HEADER);
    const left = createHash('sha256').update(String(suppliedServiceKey || ''), 'utf8').digest();
    const right = createHash('sha256').update(String(expectedServiceKey), 'utf8').digest();
    if (!suppliedServiceKey || !timingSafeEqual(Buffer.from(left), Buffer.from(right))) {
      return respond(context, 401, { message: 'unauthorized' });
    }

    const supabase = createSingleClient(env);
    attachErrorTracking(context, req, supabase, { metadata: { endpoint: 'backup' } });
    const storageDriver = getStorageDriver('managed', null, env);

    const { data: orgs, error: orgError } = await supabase
      .from('organizations')
      .select('id, purged_at')
      .order('created_at', { ascending: true });

    if (orgError) {
      context.log?.error?.('backup-run failed to load organizations', { message: orgError.message });
      return respondTracked(context, 500, { message: 'failed_to_load_organizations' }, undefined, { error: orgError });
    }

    const results = {
      succeeded: 0,
      failed: 0,
      errors: [],
    };

    // A purged org gets no new backups; its last ones stay until the retention below removes them.
    const purgedAtByOrg = new Map(
      (orgs || []).filter((org) => org?.id && org.purged_at).map((org) => [org.id, org.purged_at]),
    );

    for (const org of orgs || []) {
      const orgId = org?.id;
      if (!orgId || purgedAtByOrg.has(orgId)) {
        continue;
      }

      const filename = buildBackupFilename(orgId);

      try {
        const manifest = await exportTenantData(supabase, orgId);
        const encrypted = await encryptBackup(manifest, env);

        await storageDriver.upload(filename, encrypted, 'application/octet-stream');

        const historyEntry = {
          type: 'backup',
          status: 'completed',
          timestamp: new Date().toISOString(),
          filename,
          size_bytes: encrypted.length,
          total_records: manifest.metadata.total_records,
        };

        await appendBackupHistory(supabase, orgId, historyEntry);

        await logSystemAuditEvent(supabase, {
          orgId,
          actionType: AUDIT_ACTIONS.BACKUP_CREATED,
          actionCategory: AUDIT_CATEGORIES.BACKUP,
          resourceType: 'backup',
          resourceId: filename,
          details: {
            filename,
            size_bytes: encrypted.length,
            total_records: manifest.metadata.total_records,
          },
          metadata: {
            backup_run: 'nightly',
          },
        });

        results.succeeded += 1;
      } catch (error) {
        context.log?.error?.('backup-run org backup failed', {
          orgId,
          filename,
          message: error?.message || 'backup_failed',
          code: error?.code,
        });

        results.failed += 1;
        results.errors.push({
          org_id: orgId,
          stage: 'backup',
          filename,
          message: error?.message || 'backup_failed',
        });

        try {
          await appendBackupHistory(supabase, orgId, {
            type: 'backup',
            status: 'failed',
            timestamp: new Date().toISOString(),
            filename,
            size_bytes: 0,
            error_message: error?.message || 'unknown_error',
          });
        } catch (historyError) {
          context.log?.error?.('backup-run history append failed', {
            orgId,
            filename,
            message: historyError?.message || 'history_append_failed',
            code: historyError?.code,
          });

          results.errors.push({ org_id: orgId, stage: 'history', message: historyError?.message || 'history_append_failed' });
        }
      }
    }

    try {
      const now = Date.now();
      const files = await storageDriver.listByPrefix('backups/');
      const staleFiles = files.filter((file) => isBackupFileExpired(file.key, { now, purgedAtByOrg }));

      for (const file of staleFiles) {
        try {
          await storageDriver.delete(file.key);
        } catch (deleteError) {
          results.failed += 1;
          results.errors.push({
            stage: 'retention',
            filename: file.key,
            message: deleteError?.message || 'retention_delete_failed',
          });
        }
      }
    } catch (cleanupError) {
      context.log?.error?.('backup-run retention cleanup failed', {
        message: cleanupError?.message || 'retention_cleanup_failed',
        code: cleanupError?.code,
      });

      results.failed += 1;
      results.errors.push({ stage: 'retention', message: cleanupError?.message || 'retention_cleanup_failed' });
    }

    // audit_log retention: each row's expiry (at least 24 months, set_audit_log_expiry) has passed.
    const { data: purgedAuditRows, error: auditPurgeError } = await supabase.rpc('purge_expired_audit_log');
    if (auditPurgeError) {
      context.log?.error?.('backup-run audit_log retention failed', { message: auditPurgeError.message });
      results.failed += 1;
      results.errors.push({ stage: 'audit_log_retention', message: auditPurgeError.message });
    } else {
      results.audit_log_purged = Number(purgedAuditRows) || 0;
    }

    if (results.failed > 0) {
      context.log?.warn?.('backup-run completed with failures', {
        failed: results.failed,
        succeeded: results.succeeded,
        errors: results.errors,
      });
    }

    return respond(context, 200, results, { 'Cache-Control': 'no-store' });
  } catch (error) {
    context.log?.error?.('backup-run crashed', { message: error?.message, stack: error?.stack });
    return respondTracked(context, 500, { message: 'backup_run_failed' }, undefined, { error });
  }
}
