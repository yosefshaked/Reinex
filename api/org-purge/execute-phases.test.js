/* eslint-env node */
/**
 * The org purge's storage cleanup: the import uploads in R2 (imports/{orgId}/) are removed with
 * the import tables, and a storage failure never stops the DB purge.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { executePhases } from './execute-phases.js';
import { DELETABLE_ENTRIES } from './purge-manifest.js';
import { deleteOrgImportFiles } from './storage-handler.js';

const ORG = '11111111-1111-4111-8111-111111111111';

function fakeClient(log) {
  return {
    from(table) {
      return {
        delete() {
          return { eq: async () => { log.push(`delete:${table}`); return { count: 0, error: null }; } };
        },
        update() {
          return { eq: async () => { log.push(`tombstone:${table}`); return { error: null }; } };
        },
      };
    },
  };
}

test('deleteOrgImportFiles removes the org prefix only', async () => {
  const calls = [];
  const result = await deleteOrgImportFiles(ORG, {}, {
    getDriver: (mode) => {
      assert.equal(mode, 'managed');
      return { deletePrefix: async (prefix) => { calls.push(prefix); return 3; } };
    },
  });
  assert.deepEqual(calls, [`imports/${ORG}/`]);
  assert.deepEqual(result, { prefix: `imports/${ORG}/`, deleted: 3, skipped: false, error: null });
});

test('deleteOrgImportFiles reports a failure instead of throwing', async () => {
  const result = await deleteOrgImportFiles(ORG, {}, {
    getDriver: () => ({ deletePrefix: async () => { throw new Error('r2 down'); } }),
  });
  assert.equal(result.error, 'r2 down');
  assert.equal(result.deleted, 0);
});

test('deleteOrgImportFiles skips when managed storage is not configured', async () => {
  const result = await deleteOrgImportFiles(ORG, {}, {
    getDriver: () => { throw new Error('Managed storage requires R2 environment variables (SYSTEM_R2_*)'); },
  });
  assert.equal(result.skipped, true);
  assert.equal(result.error, null);
});

test('the purge removes the import uploads right before the import tables, and goes on when it fails', async () => {
  const log = [];
  const result = await executePhases(fakeClient(log), ORG, 'חווה', {}, {
    deleteStorageFiles: async () => ({ attempted: 0, deleted: 0, failed: 0, failedPaths: [] }),
    deleteImportFiles: async (orgId) => {
      log.push(`r2:imports/${orgId}/`);
      return { prefix: `imports/${orgId}/`, deleted: 0, skipped: false, error: 'r2 down' };
    },
  });
  const r2 = log.indexOf(`r2:imports/${ORG}/`);
  assert.ok(r2 >= 0);
  assert.equal(log[r2 + 1], 'delete:import_commit_ledger');
  assert.ok(log.includes('delete:import_workspaces'), 'the DB purge went on');
  assert.equal(log.at(-1), 'tombstone:organizations');
  assert.equal(log.filter((line) => line.startsWith('delete:')).length, DELETABLE_ENTRIES.length);
  assert.equal(result.importFiles.error, 'r2 down');
  assert.deepEqual(result.phaseErrors, []);
});
