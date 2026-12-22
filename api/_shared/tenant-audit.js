/* eslint-env node */
import { randomUUID } from 'node:crypto';
import { reportAuditWriteFailure } from './audit-log.js';

export const TENANT_AUDIT_RETENTION = {
  CRITICAL: 'critical',
  STANDARD: 'standard',
  DIAGNOSTIC: 'diagnostic',
};

/**
 * The access record of the Privacy Protection (Data Security) Regulations, reg. 10: who opened or
 * took out sensitive information (a student's or client's file, a document, an export). It names the
 * record by type and id only, never its content. action: 'viewed' | 'downloaded' | 'exported'.
 */
export const RECORD_ACCESS_ACTIONS = Object.freeze(['viewed', 'downloaded', 'exported']);

export async function logRecordAccess(tenantClient, { orgId, userId, resourceType, resourceId = null, action }) {
  if (!RECORD_ACCESS_ACTIONS.includes(action)) {
    throw new Error(`record access action must be one of ${RECORD_ACCESS_ACTIONS.join(', ')}`);
  }
  return logTenantAuditEvent(tenantClient, {
    orgId,
    actorUserId: userId,
    eventType: `access.${resourceType}.${action}`,
    retentionCategory: TENANT_AUDIT_RETENTION.STANDARD,
    resourceType,
    resourceId: resourceId ? String(resourceId) : null,
  });
}

export async function logTenantAuditEvent(tenantClient, params) {
  const payload = {
    correlation_id: params.correlationId || randomUUID(),
    actor_user_id: params.actorUserId || null,
    event_type: params.eventType,
    retention_category: params.retentionCategory || TENANT_AUDIT_RETENTION.STANDARD,
    resource_type: params.resourceType,
    resource_id: params.resourceId,
    before_state: params.beforeState || null,
    after_state: params.afterState || null,
    details: params.details || null,
    org_id: params.orgId || null,
  };

  const { data, error } = await tenantClient
    .from('audit_log')
    .insert(payload)
    .select('id, correlation_id')
    .maybeSingle();

  if (error) {
    await reportAuditWriteFailure(tenantClient, {
      eventType: params.eventType,
      orgId: params.orgId || null,
      userId: params.actorUserId || null,
      error,
    });
    return null;
  }

  return data;
}