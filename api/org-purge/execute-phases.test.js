/* eslint-env node */
/**
 * The org purge's storage cleanup (owner decision 2026-12-16: no orphaned files): the org's files
 * in managed storage (R2) go first, and a failure stops the purge before any row is deleted.
 */
import assert from 'node:assert/strict';
import { SETUP_SQL_SCRIPT } from '../../database/setup-sql.js';
import { test } from 'node:test';

import { executePhases, TOMBSTONE_PRESERVED_COLUMNS } from './execute-phases.js';
import { DELETABLE_ENTRIES } from './purge-manifest.js';
import { deleteOrgManagedFiles } from './storage-handler.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const PREFIXES = [`managed/${ORG}/`, `imports/${ORG}/`];

function fakeClient(log, { documents = [], documentsError = null } = {}) {
  return {
    from(table) {
      return {
        select() {
          return { eq: async () => ({ data: documentsError ? null : documents, error: documentsError }) };
        },
        delete() {
          return { eq: async () => { log.push(`delete:${table}`); return { count: 0, error: null }; } };
        },
        update(values) {
          log.updates = [...(log.updates || []), { table, values }];
          return { eq: async () => { log.push(`tombstone:${table}`); return { error: null }; } };
        },
      };
    },
  };
}

function fakeDriver({ files = {}, failOn = null, keep = null } = {}) {
  const calls = [];
  return {
    calls,
    async deletePrefix(prefix) {
      calls.push(`deletePrefix:${prefix}`);
      if (prefix === failOn) throw new Error('r2 down');
      const count = files[prefix] || 0;
      if (prefix !== keep) files[prefix] = 0;
      return count;
    },
    async listByPrefix(prefix) {
      return Array.from({ length: files[prefix] || 0 }, (_, index) => ({ key: `${prefix}${index}` }));
    },
  };
}

test('the managed files: both prefixes of the org are removed and checked empty', async () => {
  const driver = fakeDriver({ files: { [PREFIXES[0]]: 4, [PREFIXES[1]]: 2 } });
  const result = await deleteOrgManagedFiles(fakeClient([], {
    documents: [{ storage_provider: 'managed' }, { storage_provider: 'byos' }],
  }), ORG, {}, { getDriver: (mode) => { assert.equal(mode, 'managed'); return driver; } });
  assert.deepEqual(driver.calls, PREFIXES.map((prefix) => `deletePrefix:${prefix}`));
  assert.deepEqual(result, {
    prefixes: [{ prefix: PREFIXES[0], deleted: 4 }, { prefix: PREFIXES[1], deleted: 2 }],
    deleted: 6, byosFilesKept: 1, skipped: false, error: null,
  });
});

test('the managed files: a failure, or a file left behind, is an error', async () => {
  const failed = await deleteOrgManagedFiles(fakeClient([]), ORG, {}, { getDriver: () => fakeDriver({ failOn: PREFIXES[1] }) });
  assert.match(failed.error, /r2 down/);
  const left = await deleteOrgManagedFiles(fakeClient([]), ORG, {}, {
    getDriver: () => fakeDriver({ files: { [PREFIXES[0]]: 3 }, keep: PREFIXES[0] }),
  });
  assert.match(left.error, /^files_remaining: 3/);
  const unreadable = await deleteOrgManagedFiles(fakeClient([], { documentsError: { message: 'boom' } }), ORG, {}, {
    getDriver: () => fakeDriver(),
  });
  assert.match(unreadable.error, /^documents_read_failed/);
});

test('the managed files: no managed storage is skipped, unless a document is stored there', async () => {
  const noDriver = () => { throw new Error('Managed storage requires R2 environment variables (SYSTEM_R2_*)'); };
  const empty = await deleteOrgManagedFiles(fakeClient([], { documents: [{ storage_provider: 'byos' }] }), ORG, {}, { getDriver: noDriver });
  assert.equal(empty.skipped, true);
  assert.equal(empty.error, null);
  const stored = await deleteOrgManagedFiles(fakeClient([], { documents: [{ storage_provider: 'managed' }] }), ORG, {}, { getDriver: noDriver });
  assert.match(stored.error, /^managed_storage_unavailable/);
});

test('the purge removes the files first, then every table, then the tombstone', async () => {
  const log = [];
  const result = await executePhases(fakeClient(log), ORG, 'חווה', {}, {
    deleteManagedFiles: async () => { log.push('storage'); return { prefixes: [], deleted: 0, byosFilesKept: 0, skipped: false, error: null }; },
  });
  assert.equal(log[0], 'storage');
  assert.equal(log.filter((line) => line.startsWith('delete:')).length, DELETABLE_ENTRIES.length);
  assert.equal(log.at(-1), 'tombstone:organizations');
  assert.equal(result.aborted, false);
});

test('a storage failure stops the purge before any row is deleted', async () => {
  const log = [];
  const result = await executePhases(fakeClient(log), ORG, 'חווה', {}, {
    deleteManagedFiles: async () => ({ prefixes: [], deleted: 0, byosFilesKept: 0, skipped: false, error: 'r2 down' }),
  });
  assert.equal(result.aborted, true);
  assert.equal(result.tombstonedOrg, null);
  assert.deepEqual(log, [], 'no delete and no tombstone');
});

function organizationsColumns() {
  const created = /CREATE TABLE IF NOT EXISTS public\.organizations \(([\s\S]*?)\n\);/.exec(SETUP_SQL_SCRIPT)[1];
  const columns = new Set(
    created.split('\n').map((line) => line.trim()).filter((line) => /^[a-z_]+ /.test(line)).map((line) => line.split(' ')[0]),
  );
  for (const [, name] of SETUP_SQL_SCRIPT.matchAll(/ALTER TABLE public\.organizations\s+ADD COLUMN IF NOT EXISTS ([a-z_]+)/g)) columns.add(name);
  for (const [, name] of SETUP_SQL_SCRIPT.matchAll(/ALTER TABLE public\.organizations DROP COLUMN IF EXISTS ([a-z_]+)/g)) columns.delete(name);
  return columns;
}

test('the tombstone wipes every organizations column except the preserved ones, and marks the purge time', async () => {
  const log = [];
  const before = Date.now();
  await executePhases(fakeClient(log), ORG, 'חווה', {}, {
    deleteManagedFiles: async () => ({ prefixes: [], deleted: 0, byosFilesKept: 0, skipped: false, error: null }),
  });
  const tombstone = log.updates.find((update) => update.table === 'organizations').values;
  const columns = organizationsColumns();
  const written = Object.keys(tombstone);
  for (const key of written) {
    assert.ok(columns.has(key), `the tombstone writes ${key}, which organizations does not have`);
    assert.ok(!TOMBSTONE_PRESERVED_COLUMNS.includes(key), `the tombstone writes the preserved column ${key}`);
  }
  for (const column of columns) {
    assert.ok(
      written.includes(column) || TOMBSTONE_PRESERVED_COLUMNS.includes(column),
      `organizations.${column} is neither wiped by the tombstone nor in TOMBSTONE_PRESERVED_COLUMNS`,
    );
  }
  assert.equal(tombstone.slug, `purged-${ORG}`);
  assert.ok(new Date(tombstone.purged_at).getTime() >= before);
  assert.deepEqual(tombstone.backup_history, []);
});
