/**
 * Storage Handler (M5).
 *
 * Deletes the org's files from managed storage (R2) BEFORE any DB row is deleted, and checks that
 * nothing is left. A failure aborts the purge (owner decision 2026-12-16: no orphaned files): the
 * caller deletes no row, and the purge can run again once storage works, since deleting a prefix
 * twice is harmless.
 *
 * Managed storage holds the org's files under two prefixes:
 *   managed/{orgId}/  the documents (api/documents);
 *   imports/{orgId}/  the files uploaded to import workspaces (api/import-workspaces-upload-url).
 * The backups (backups/{orgId}/) are not touched here: the purge requires a recent one (check C7), and
 * the nightly backup run (api/backup) deletes them 30 days after organizations.purged_at.
 * A document kept in the org's own storage (BYOS, `storage_provider = 'byos'`) belongs to the
 * customer and is not deleted, as in api/storage-cleanup-expired; it is counted in the result.
 *
 * See README Section 8 for the full contract and failure policy.
 *
 * @typedef {Object} StorageResult
 * @property {{ prefix: string, deleted: number }[]} prefixes - What was removed under each prefix.
 * @property {number}      deleted        - Files removed in all.
 * @property {number}      byosFilesKept  - Documents in the org's own storage, not deleted.
 * @property {boolean}     skipped        - True when managed storage is not configured and holds nothing of the org.
 * @property {string|null} error          - Why the cleanup failed; the purge must stop.
 */

import { getStorageDriver } from '../cross-platform/storage-drivers/index.js';

export function managedPrefixes(orgId) {
  return [`managed/${orgId}/`, `imports/${orgId}/`];
}

/**
 * @param {import('@supabase/supabase-js').SupabaseClient} client  Service-role client.
 * @param {string} orgId   UUID of the org being purged.
 * @param {Record<string, string>} env  Function environment (SYSTEM_R2_*).
 * @param {{ getDriver?: typeof getStorageDriver }} [deps]
 * @returns {Promise<StorageResult>}
 */
export async function deleteOrgManagedFiles(client, orgId, env, { getDriver = getStorageDriver } = {}) {
  const result = { prefixes: [], deleted: 0, byosFilesKept: 0, skipped: false, error: null };

  const { data: docs, error: fetchError } = await client
    .from('Documents')
    .select('storage_provider')
    .eq('org_id', orgId);
  if (fetchError) {
    console.error('[storage-handler] failed to read the documents:', fetchError.message);
    return { ...result, error: `documents_read_failed: ${fetchError.message}` };
  }
  const managedDocuments = (docs ?? []).filter((doc) => doc?.storage_provider !== 'byos').length;
  result.byosFilesKept = (docs ?? []).length - managedDocuments;

  let driver;
  try {
    driver = getDriver('managed', null, env);
  } catch (error) {
    // No managed storage configured: nothing of the org can be there, unless a document says so.
    if (managedDocuments > 0) {
      return { ...result, error: `managed_storage_unavailable: ${error?.message ?? 'unknown'}` };
    }
    return { ...result, skipped: true };
  }

  for (const prefix of managedPrefixes(orgId)) {
    try {
      const deleted = Number(await driver.deletePrefix(prefix)) || 0;
      // A bulk delete can drop single objects without throwing: check that nothing is left.
      const remaining = await driver.listByPrefix(prefix);
      result.prefixes.push({ prefix, deleted });
      result.deleted += deleted;
      if (remaining.length > 0) {
        return { ...result, error: `files_remaining: ${remaining.length} under ${prefix}` };
      }
    } catch (error) {
      console.error('[storage-handler] managed files removal failed', error?.message, 'prefix:', prefix);
      return { ...result, error: `${prefix}: ${error?.message ?? 'unknown'}` };
    }
  }
  return result;
}
