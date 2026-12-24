/**
 * Execute Phases (M4).
 *
 * Runs the 14-phase manifest deletion sequence for a single org.
 * Phases are executed SEQUENTIALLY — each phase must complete before the next begins,
 * because later phases depend on earlier ones having removed FK-referenced rows.
 *
 * Before any phase, the org's files in managed storage (R2) are deleted (storage-handler.js). If that
 * fails, no row is deleted and the result says `aborted` (owner decision 2026-12-16: no orphaned
 * files); the purge can run again once storage works.
 * Phase 14.4 ("organizations") issues the tombstone UPDATE — it is never hard-deleted.
 *
 * "Rollback" semantics:
 *   Azure Functions + Supabase JS does NOT support distributed ACID transactions across
 *   all manifest tables. Instead, the manifest is ordered so that each delete is idempotent:
 *   re-running execute on a partially-purged org will skip tables that already have 0 rows
 *   (the .delete().eq() succeeds with count=0, which is fine). This means recovery from
 *   a mid-run crash is: fix the blocker, call execute again.
 *   A true single-transaction rollback is out of scope for v1 (see README Section 1).
 *
 * Returns:
 *   { aborted, deletedCounts, tombstonedOrg, phaseErrors, storage }
 *
 * See README Section 3 for the full manifest and phase descriptions.
 */

import { DELETABLE_ENTRIES, TOMBSTONE_ENTRY } from './purge-manifest.js';
import { deleteOrgManagedFiles } from './storage-handler.js';

/**
 * @typedef {Object} ExecutePhasesResult
 * @property {boolean} aborted                        - True when the storage cleanup failed and nothing was deleted.
 * @property {Record<string, number>} deletedCounts   - Rows deleted per table.
 * @property {TombstonedOrg|null} tombstonedOrg       - Tombstone result for the org row (null when aborted).
 * @property {PhaseError[]}  phaseErrors              - Non-fatal per-table errors logged for diagnostics.
 * @property {import('./storage-handler.js').StorageResult} storage - Storage cleanup result.
 *
 * @typedef {Object} TombstonedOrg
 * @property {string} id
 * @property {string} originalName
 * @property {string} tombstoneName
 * @property {string} tombstoneSlug
 *
 * @typedef {Object} PhaseError
 * @property {string} table
 * @property {string} step
 * @property {string} message
 */

/**
 * Execute all purge phases in order.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} client  Service-role client.
 * @param {string} orgId     UUID of the org to purge.
 * @param {string} orgName   Live org name captured at prepare time (used for tombstone).
 * @param {Record<string, string>} env  Azure Function environment (for storage bucket name and R2).
 * @param {{ deleteManagedFiles?: typeof deleteOrgManagedFiles }} [deps]
 * @returns {Promise<ExecutePhasesResult>}
 */
export async function executePhases(client, orgId, orgName, env, {
  deleteManagedFiles = deleteOrgManagedFiles,
} = {}) {
  const deletedCounts = {};
  const phaseErrors = [];

  // ── Storage first: a failure stops the purge before any row is deleted ────
  const storage = await deleteManagedFiles(client, orgId, env);
  if (storage.error) {
    return { aborted: true, deletedCounts, tombstonedOrg: null, phaseErrors, storage };
  }

  // ── Phase 1–13 + 14.1–14.3: hard_delete entries ───────────────────────────
  for (const entry of DELETABLE_ENTRIES) {
    try {
      const filterCol = entry.orgIdColumn; // 'org_id' for all DELETABLE_ENTRIES
      const { count, error } = await client
        .from(entry.pgName)
        .delete({ count: 'exact' })
        .eq(filterCol, orgId);

      if (error) {
        console.error(`[execute-phases] delete error on ${entry.table}:`, error.message);
        phaseErrors.push({ table: entry.table, step: entry.step, message: error.message });
        deletedCounts[entry.table] = -1;
      } else {
        deletedCounts[entry.table] = count ?? 0;
      }
    } catch (err) {
      console.error(`[execute-phases] unexpected error on ${entry.table}:`, err?.message);
      phaseErrors.push({ table: entry.table, step: entry.step, message: err?.message ?? 'unknown' });
      deletedCounts[entry.table] = -1;
    }
  }

  // ── Phase 14.4: tombstone the organizations row ────────────────────────────
  const tombstonedOrg = await applyTombstone(client, orgId, orgName, phaseErrors);

  return { aborted: false, deletedCounts, tombstonedOrg, phaseErrors, storage };
}

/**
 * The organizations columns the tombstone keeps (README Section 14.5). Every other column of the
 * table must be written by the tombstone; execute-phases.test.js fails when a new column is neither.
 */
export const TOMBSTONE_PRESERVED_COLUMNS = Object.freeze(['id', 'created_by', 'created_at']);

/**
 * Applies the tombstone UPDATE to the organizations row.
 * Wipes all sensitive columns; preserves id, created_by, created_at.
 * See README Section 14.5 for the exact column contract.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} client
 * @param {string} orgId
 * @param {string} originalName
 * @param {PhaseError[]} phaseErrors  - Mutated in place on error.
 * @returns {Promise<TombstonedOrg>}
 */
async function applyTombstone(client, orgId, originalName, phaseErrors) {
  const tombstoneName = `PURGED: ${originalName}`;
  const tombstoneSlug = `purged-${orgId}`;

  const now = new Date().toISOString();
  const { error } = await client
    .from(TOMBSTONE_ENTRY.pgName)
    .update({
      name:                  tombstoneName,
      slug:                  tombstoneSlug,
      purged_at:             now,
      verified_at:           null,
      permissions:           {},
      logo_url:              null,
      storage_profile:       {},
      storage_grace_ends_at: null,
      backup_history:        [],
      policy_links:          null,
      legal_settings:        null,
      metadata:              null,
      updated_at:            now,
    })
    .eq('id', orgId);

  if (error) {
    console.error('[execute-phases] tombstone UPDATE failed:', error.message);
    phaseErrors.push({
      table: TOMBSTONE_ENTRY.table,
      step: TOMBSTONE_ENTRY.step,
      message: error.message,
    });
  }

  return {
    id: orgId,
    originalName,
    tombstoneName,
    tombstoneSlug,
  };
}
