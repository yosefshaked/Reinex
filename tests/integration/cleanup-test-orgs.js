/* eslint-env node */
/**
 * Removes what an integration test created: its orgs and their auth users.
 *
 * Every integration test calls this from an `after` hook, so a run leaves no org behind in the local
 * database (docs/project-rules/tests-catalog.md "Tester data"). Each org goes through executePhases,
 * the code api/org-purge/execute runs, so the cleanup follows the purge manifest instead of a table
 * list of its own; then the tombstone row is deleted, which only a test does. A failure throws, so
 * a test that leaks an org fails instead of filling the database quietly.
 *
 * The managed files step is replaced: integration tests write no files to R2.
 */
import { executePhases } from '../../api/org-purge/execute-phases.js';
import { createActorClient, historyLogDeleteOptions } from '../../api/_shared/history-actor.js';

const skipManagedFiles = async () => ({ prefixes: [], deleted: 0, byosFilesKept: 0, skipped: true, error: null });

/**
 * @param {{ orgIds?: Array<string|null|undefined>, userIds?: Array<string|null|undefined> }} created
 */
export async function cleanupTestOrgs({ orgIds = [], userIds = [] } = {}) {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
  const client = createActorClient(
    { supabaseUrl: SUPABASE_URL, serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY },
    { system: 'test_cleanup' },
    historyLogDeleteOptions('org_purge'),
  );
  const failures = [];

  for (const orgId of new Set(orgIds.filter(Boolean))) {
    const result = await executePhases(client, orgId, 'test org', {}, { deleteManagedFiles: skipManagedFiles });
    if (result.phaseErrors.length > 0) {
      failures.push(`purge of org ${orgId}: ${JSON.stringify(result.phaseErrors)}`);
      continue;
    }
    const { error } = await client.from('organizations').delete().eq('id', orgId);
    if (error) failures.push(`delete of org ${orgId}: ${error.message}`);
  }

  for (const userId of new Set(userIds.filter(Boolean))) {
    const { error } = await client.auth.admin.deleteUser(userId);
    if (error) failures.push(`delete of user ${userId}: ${error.message}`);
  }

  if (failures.length > 0) throw new Error(`test cleanup failed:\n${failures.join('\n')}`);
}
