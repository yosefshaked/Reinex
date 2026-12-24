# 90 Settings Documents Storage

## When to read
- Settings page work.
- Document upload/download work.
- Storage config, backup, or audit-log work.

## Start here
These files are an entry point, not a boundary: follow imports, callers (grep the symbol), dependencies, cross-domain effects and tests as far as the change needs.
- [`../../src/pages/Settings.jsx`](../../src/pages/Settings.jsx)
- [`../../src/components/settings/`](../../src/components/settings/)
- [`../../src/features/settings/api/settings.js`](../../src/features/settings/api/settings.js)
- [`../../src/features/settings/api/storage.js`](../../src/features/settings/api/storage.js)
- [`../../src/hooks/useDocuments.js`](../../src/hooks/useDocuments.js)
- [`../../api/settings/index.js`](../../api/settings/index.js)
- [`../../api/org-settings-storage/index.js`](../../api/org-settings-storage/index.js)
- [`../../api/documents/index.js`](../../api/documents/index.js)
- [`../../api/documents-download/index.js`](../../api/documents-download/index.js)
- [`../../api/backup/index.js`](../../api/backup/index.js)
- [`../../api/local-export/index.js`](../../api/local-export/index.js)
- [`../../api/local-import/index.js`](../../api/local-import/index.js)
- [`../../api/audit-log/index.js`](../../api/audit-log/index.js)
- [`../../api/cross-platform/storage-drivers/index.js`](../../api/cross-platform/storage-drivers/index.js)
- [`../../api/_shared/backup-utils.js`](../../api/_shared/backup-utils.js)
- [`../../api/_shared/local-export-import.js`](../../api/_shared/local-export-import.js)
- [`../../api/_shared/storage-encryption.js`](../../api/_shared/storage-encryption.js)
- [`../../api/_shared/history-quota.js`](../../api/_shared/history-quota.js)

## Shared helpers to reuse
- `fetchSettings`, `fetchSettingsValue`, `fetchSettingsValueWithMeta`, `upsertSettings`, `upsertSetting`
- `fetchStorageConfiguration`, `saveStorageConfiguration`, `deleteStorageConfiguration`, `reconnectStorageConfiguration`, `testStorageConnection`
- `useDocuments` for document flows
- `getStorageDriver` and provider adapters under [`../../api/cross-platform/storage-drivers/`](../../api/cross-platform/storage-drivers/). S3/R2 drivers expose `exists(path)` for cheap server-side object availability checks without downloading the file.
- Backup helpers in [`../../api/_shared/backup-utils.js`](../../api/_shared/backup-utils.js)
- Local export/import helpers in [`../../api/_shared/local-export-import.js`](../../api/_shared/local-export-import.js); use the explicit table allow-list and import sanitizer rather than ad hoc table iteration.
- `ensureCapacity`, `computeApproxEntryBytes` in [`../../api/_shared/history-quota.js`](../../api/_shared/history-quota.js) — call before appending to versioned Settings keys; currently observe-only (logs when quota would be exceeded, never blocks)
- `normalizeExternalHttpUrl`

## Known patterns / do not reinvent
- Settings reads/writes should go through the settings API wrappers and endpoint; do not probe `Settings` directly from random components.
- Supabase connection/setup assistant is system-admin owned and should live under `/system-admin` (not the regular Settings page).
- The settings endpoint already diagnoses missing table/policy/metadata-column problems; keep that behavior centralized.
- Documents are unified under `/api/documents` with `entity_type` + `entity_id`; do not add new student/instructor/org-specific file APIs.
- For employee/instructor documents, `entity_type='instructor'` is historical naming only; the canonical entity id is the `Employees.id` row, and self-service permission checks must resolve through `Employees.user_id`.
- Storage supports managed mode and BYOS through the driver factory; do not branch provider logic in every endpoint.
  - The profile is `organizations.storage_profile` (jsonb, `mode`: `managed` or `byos`). `api/cross-platform/storage-config/` only validates and stores it (a BYOS endpoint must be `https://`); it never creates buckets.
  - Managed storage reads `SYSTEM_R2_*` from the Function App settings and keeps every object under `managed/<org_id>/…`.
  - BYOS credentials are encrypted at rest with `encryptStorageProfile` / `decryptStorageProfile` (`api/_shared/storage-encryption.js`); never store or return them in plain text.
- **Permissions registry.** `permission_registry` (in the shared schema) lists every org permission with its default; an org's values are `organizations.permissions`. `initialize_org_permissions(org_id)` fills missing keys from the defaults. Read them in the API with `ensureOrgPermissions` (`api/_shared/permissions-utils.js`); metadata for screens comes from `GET /api/permissions-registry`. A new permission is a registry row in `database/setup-sql.js` plus its server-side check.
- Backup permissions live on `organizations.permissions` and are enforced server-side.
- Backup history lives on `organizations.backup_history`. Use `api/_shared/backup-history.js` for appending, summarizing, and deciding whether a history row represents a real managed encrypted backup.
- Backup export in `api/_shared/backup-utils.js` performs a runtime schema coverage check before each export via `rpc('get_public_base_tables')` (defined in `database/setup-sql.js` as `SECURITY DEFINER` with `SET search_path = public`). Missing live tenant tables in `EXPORT_TABLES` hard-fail export, while `EXPORT_TABLES` entries missing from live schema only warn (for pending migrations). If this RPC fails, backup hard-fails (no silent skip), because this is an infrastructure/configuration issue.
- A backup carries the format `BACKUP_FORMAT_VERSION` (`'3.1'` since the claim batches were removed in stage 7), and a restore refuses any other format before it writes anything (`unsupported_manifest_version`; the backup screen says so in Hebrew). An old backup is not converted (owner decision 2026-12-13: old shapes are not supported). **Why:** a backup from before a schema change carries columns and tables that no longer exist, and restoring it table by table would stop halfway. When a schema change makes the backups unrestorable, raise the format in the same change.
- Backup retention is decided only by `isBackupFileExpired` in `api/_shared/backup-history.js`, which the nightly backup run (`api/backup`) applies: a live org keeps 14 days of backups; a purged org (`organizations.purged_at` set) gets no new backups, and its last ones stay 30 days after the purge, then go (owner decision 2026-12-17). **Why:** a purge made by mistake can be restored for 30 days, and no backup of a purged org stays forever.
- Org purge's C7 backup guard must verify both the recent completed `backup_history` row and the existence of the referenced encrypted object under `backups/<org_id>/YYYY-MM-DD.enc` in managed storage. History alone is not enough to prove the backup is restorable.
- Execute permission for `public.get_public_base_tables()` is intentionally restricted to `service_role` only; do not grant it to `authenticated` or `app_user`.
- Local export/import is an MVP data portability aid, not a full backup/restore mechanism. UI copy must use `ייצוא מקומי` / `ייבוא מקומי`, not backup/restore claims.
- Local export/import endpoints must remain org-scoped, owner/admin only, audit-logged, and non-destructive. Import must dry-run first, must never trust file `org_id`, must force the current authorized org, and must not implement `clearExisting`.
- Document binary files are excluded from local export/import v1. Only `Documents` metadata may be included, and imported metadata must not point to the original provider URL/path as if the binary was available.
- Audit logs redact sensitive values before returning them.

## The audit log
`audit_log` records who did what: the user and role, the action (`event_type`), the record by type and id, the org and when. It serves usage and terms-of-use review and the access record of the Privacy Protection (Data Security) Regulations, reg. 10 (owner decisions 2026-12-22). What an entity looked like before and after a change is the entity history, `history_log` ([`30-backend-shared-helpers.md`](30-backend-shared-helpers.md) "Who changed: history_log").
- **No content.** A new audit write names the record by type and id and carries no personal or clinical values and no `beforeState` / `afterState`. **Limit today:** existing writers still pass states; they are removed together with the two columns once the owner decides whether client details get an entity history, which depends on how the erasure flow treats it (issue [#91](https://github.com/yosefshaked/Reinex/issues/91); plan [`student-billing-live.md`](../plans/finance/student-billing-live.md) S7f).
- **Access to sensitive records is recorded** with `logRecordAccess(client, { orgId, userId, resourceType, resourceId, action })` from [`../../api/_shared/tenant-audit.js`](../../api/_shared/tenant-audit.js) (`action` 'viewed', 'downloaded' or 'exported'; event `access.<type>.<action>`): opening a student's file (`students-list/{id}`) or a client's file (`client-profiles/{id}`), viewing or downloading a document, exporting a student's PDF or the students' maintenance file. A new read of a whole file, a document or an export calls it.
- **Kept at least 24 months** (reg. 10): `set_audit_log_expiry` gives a row 24 months, or 7 years for a critical event, and `purge_expired_audit_log()`, run by the nightly job (`api/backup`), deletes the expired rows. Nothing else deletes them.
- **Append-only:** `protect_log_rows` refuses an update or a delete (the foreign key's `ON DELETE SET NULL` on `org_id` is the one update allowed).
- **A failed write is tracked:** `logAuditEvent`, `logSystemAuditEvent` and `logTenantAuditEvent` save the failure to `error_events` (`audit_log_write_failed`) through `reportAuditWriteFailure` in [`../../api/_shared/audit-log.js`](../../api/_shared/audit-log.js), and the action goes on.

The rest of the regulations (procedures, reviews, sign-ins, restore tests) is open in issue [#90](https://github.com/yosefshaked/Reinex/issues/90).

**Why:** the access record must show who opened sensitive information, survive 24 months and not be changeable, or it proves nothing after a breach; and a copy of personal data in a log nobody reads is exposure with no use.
