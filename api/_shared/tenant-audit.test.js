import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { logRecordAccess, logTenantAuditEvent } from './tenant-audit.js';

/** A client whose inserts are recorded; audit_log inserts fail when failAudit is set. */
function fakeClient({ failAudit = false } = {}) {
  const inserts = [];
  return {
    inserts,
    from(table) {
      return {
        insert(row) {
          inserts.push({ table, row });
          const result = failAudit && table === 'audit_log'
            ? { data: null, error: { message: 'connection reset' } }
            : { data: { id: 'row-1', correlation_id: 'c-1' }, error: null };
          const chain = { select: () => chain, maybeSingle: async () => result, then: (resolve) => resolve(result) };
          return chain;
        },
        delete() {
          const chain = { lt: async () => ({ error: null }) };
          return chain;
        },
      };
    },
  };
}

describe('logRecordAccess', () => {
  it('records who opened which record, by type and id only', async () => {
    const client = fakeClient();
    await logRecordAccess(client, { orgId: 'org-1', userId: 'user-1', resourceType: 'student', resourceId: 'stu-1', action: 'viewed' });
    assert.equal(client.inserts.length, 1);
    const { table, row } = client.inserts[0];
    assert.equal(table, 'audit_log');
    assert.equal(row.event_type, 'access.student.viewed');
    assert.equal(row.resource_type, 'student');
    assert.equal(row.resource_id, 'stu-1');
    assert.equal(row.actor_user_id, 'user-1');
    assert.equal(row.org_id, 'org-1');
    assert.equal(row.before_state, null);
    assert.equal(row.after_state, null);
    assert.equal(row.details, null);
  });

  it('refuses an action outside viewed, downloaded, exported', async () => {
    await assert.rejects(
      logRecordAccess(fakeClient(), { orgId: 'org-1', userId: 'user-1', resourceType: 'student', action: 'edited' }),
      /viewed, downloaded, exported/,
    );
  });
});

describe('a failed audit_log write', () => {
  it('is saved to error_events with the event type, and the caller goes on', async () => {
    const client = fakeClient({ failAudit: true });
    const result = await logTenantAuditEvent(client, {
      orgId: 'org-1', actorUserId: 'user-1', eventType: 'access.document.downloaded', resourceType: 'document', resourceId: 'doc-1',
    });
    assert.equal(result, null);
    const tracked = client.inserts.find((entry) => entry.table === 'error_events');
    assert.ok(tracked, 'the failure is tracked');
    assert.equal(tracked.row.public_message, 'audit_log_write_failed');
    assert.equal(tracked.row.org_id, 'org-1');
    assert.equal(tracked.row.actor_user_id, 'user-1');
    assert.deepEqual(tracked.row.metadata, { event_type: 'access.document.downloaded' });
  });
});
