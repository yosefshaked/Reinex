/* eslint-env node */
// logSystemAuditEvent: the audit row of an action the system runs on its own (no user), such as
// the managed-storage cleanup in api/storage-cleanup-expired.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AUDIT_ACTIONS, AUDIT_CATEGORIES, logSystemAuditEvent } from './audit-log.js';

function fakeSupabase({ insertError = null } = {}) {
  const calls = { inserts: [], errorEvents: [] };
  const client = {
    from(table) {
      return {
        insert(row) {
          calls.inserts.push({ table, row });
          if (table !== 'audit_log') {
            calls.errorEvents.push(row);
            return { select: () => ({ single: async () => ({ data: { id: 'e1' }, error: null }) }), then: (resolve) => resolve({ error: null }) };
          }
          return {
            select: () => ({
              single: async () => (insertError ? { data: null, error: insertError } : { data: { id: 'a1' }, error: null }),
            }),
          };
        },
      };
    },
  };
  return { client, calls };
}

test('a system action is recorded with no user and the Reinex system identity', async () => {
  const { client, calls } = fakeSupabase();
  const id = await logSystemAuditEvent(client, {
    orgId: 'org-1',
    actionType: AUDIT_ACTIONS.STORAGE_FILES_DELETED,
    actionCategory: AUDIT_CATEGORIES.STORAGE,
    resourceType: 'files',
    resourceId: 'org-1',
    details: { deleted_prefix: 'managed/org-1/' },
  });
  assert.equal(id, 'a1');
  const audit = calls.inserts.find((call) => call.table === 'audit_log').row;
  assert.equal(audit.org_id, 'org-1');
  assert.equal(audit.actor_user_id, null);
  assert.equal(audit.actor_email, 'system@reinex.local');
  assert.equal(audit.event_type, 'storage.files_deleted');
  assert.equal(audit.action_category, 'storage');
  assert.deepEqual(audit.details, { deleted_prefix: 'managed/org-1/' });
});

test('a failed audit write returns null and is recorded as an error event', async () => {
  const { client, calls } = fakeSupabase({ insertError: { message: 'boom', code: 'XX000' } });
  const id = await logSystemAuditEvent(client, {
    orgId: 'org-1',
    actionType: AUDIT_ACTIONS.STORAGE_FILES_DELETED,
    actionCategory: AUDIT_CATEGORIES.STORAGE,
  });
  assert.equal(id, null);
  assert.ok(calls.inserts.some((call) => call.table === 'error_events'), 'the failure is saved in error_events');
});

test('a system action without a type or category is refused', async () => {
  const { client } = fakeSupabase();
  await assert.rejects(() => logSystemAuditEvent(client, { orgId: 'org-1', actionCategory: 'storage' }));
});
