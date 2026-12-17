/* eslint-env node */
import { utcDateKey } from './local-time.js';

export const BACKUP_HISTORY_LIMIT = 100;
export const BACKUP_FILE_PREFIX = 'backups/';
export const BACKUP_FILE_SUFFIX = '.enc';
/** A live org keeps the backups of the last 14 days. */
export const BACKUP_RETENTION_DAYS = 14;
/**
 * A purged org keeps its last backups for 30 days after the purge, so a purge made by mistake can be
 * restored, and then they are deleted (owner decision 2026-12-17).
 */
export const PURGED_ORG_BACKUP_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export function normalizeBackupHistory(history) {
  return Array.isArray(history) ? history.filter((entry) => entry && typeof entry === 'object') : [];
}

export function normalizeBackupTimestamp(entry) {
  const rawTimestamp = entry?.timestamp || entry?.created_at || entry?.exported_at || null;
  const timestampMs = rawTimestamp ? new Date(rawTimestamp).getTime() : 0;

  return {
    rawTimestamp,
    timestampMs: Number.isFinite(timestampMs) && timestampMs > 0 ? timestampMs : 0,
  };
}

export function isManagedBackupFilename(filename, orgId = null) {
  if (typeof filename !== 'string' || !filename) {
    return false;
  }

  const prefix = orgId ? `${BACKUP_FILE_PREFIX}${orgId}/` : BACKUP_FILE_PREFIX;
  if (!filename.startsWith(prefix) || !filename.endsWith(BACKUP_FILE_SUFFIX)) {
    return false;
  }

  return /^backups\/[^/]+\/\d{4}-\d{2}-\d{2}\.enc$/i.test(filename);
}

export function getCompletedBackupEntries(history, { orgId = null } = {}) {
  return normalizeBackupHistory(history)
    .filter((entry) => (
      entry.type === 'backup'
      && entry.status === 'completed'
      && isManagedBackupFilename(entry.filename, orgId)
    ))
    .map((entry) => {
      const { rawTimestamp, timestampMs } = normalizeBackupTimestamp(entry);
      return {
        ...entry,
        rawTimestamp,
        timestampMs,
      };
    })
    .filter((entry) => entry.timestampMs > 0)
    .sort((a, b) => b.timestampMs - a.timestampMs);
}

export function findLatestCompletedBackup(history, { orgId = null, now = Date.now(), maxAgeMs = null } = {}) {
  const completed = getCompletedBackupEntries(history, { orgId });
  const latest = completed[0] ?? null;
  const recent = typeof maxAgeMs === 'number'
    ? completed.find((entry) => now - entry.timestampMs <= maxAgeMs) ?? null
    : latest;

  return {
    completed,
    latest,
    recent,
  };
}

export function summarizeBackupHistory(history) {
  const entries = normalizeBackupHistory(history).map((entry) => ({
    type: entry?.type || null,
    status: entry?.status || null,
    timestamp: entry?.timestamp || entry?.created_at || entry?.exported_at || null,
    filename: entry?.filename || null,
    size_bytes: entry?.size_bytes || null,
    total_records: entry?.total_records || null,
    error_message: entry?.error_message || null,
  }));

  const latest = entries.length > 0 ? entries[entries.length - 1] : null;

  return {
    count: entries.length,
    latest,
    entries,
  };
}

export async function appendBackupHistory(supabase, orgId, entry, { limit = BACKUP_HISTORY_LIMIT } = {}) {
  const { data: current } = await supabase
    .from('organizations')
    .select('backup_history')
    .eq('id', orgId)
    .maybeSingle();

  const history = normalizeBackupHistory(current?.backup_history);
  const updated = [...history, entry].slice(-limit);

  const { error } = await supabase
    .from('organizations')
    .update({ backup_history: updated })
    .eq('id', orgId);

  if (error) {
    throw error;
  }

  return updated;
}

/**
 * Whether the nightly backup run deletes this backup file. A file of a purged org (its id in
 * purgedAtByOrg, with organizations.purged_at) is deleted 30 days after the purge, whatever its date;
 * any other backup is deleted when it is older than 14 days. A key that is not a managed backup file
 * is never deleted here.
 */
export function isBackupFileExpired(key, { now = Date.now(), purgedAtByOrg = new Map() } = {}) {
  const match = /^backups\/([^/]+)\/(\d{4}-\d{2}-\d{2})\.enc$/i.exec(key || '');
  if (!match) {
    return false;
  }
  const [, orgId, fileDate] = match;
  const purgedAt = purgedAtByOrg.get(orgId);
  if (purgedAt) {
    const purgedAtMs = new Date(purgedAt).getTime();
    if (Number.isFinite(purgedAtMs)) {
      return now - purgedAtMs >= PURGED_ORG_BACKUP_RETENTION_DAYS * DAY_MS;
    }
  }
  return fileDate < utcDateKey(new Date(now - BACKUP_RETENTION_DAYS * DAY_MS));
}
