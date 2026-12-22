# Smart Nuke — Complete Org Purge Tool

**Version:** manifest-v1.5  
**Scope:** System-admin console (`/system-admin/*`)  
**Access gate:** AAL2 + `profiles.is_system_admin = true` + service-role key  
**SSOT for schema:** `database/setup-sql.js`

---

## 1. Overview

The Smart Nuke tool permanently and completely removes a single `organization_id` and all data it owns from the Reinex Supabase database. It is a two-step operation: **Prepare** (build a purge plan with a challenge token) → **Execute** (redeem the token and run the deletion sequence).

### When to use it

- An org was created for testing and must be cleaned up
- An org has formally requested account deletion with all data removed
- A corrupted or orphaned org must be surgically removed

### What it does NOT do

- It does **not** rely on `ON DELETE CASCADE` from the `organizations` row as its primary deletion mechanism. That approach is unreliable due to mixed cascade behaviour across 57 tables.
- It does **not** delete platform-control records (`profiles`, `permission_registry`, `admin_data`, `email_log`, `error_events`) that are not owned by the org.
- It does **not** hard-delete the `organizations` row. The root record is **tombstoned** — all sensitive columns are wiped to NULL/empty defaults and the name is rewritten to `'PURGED: <original name>'`. The UUID is preserved to maintain referential integrity for system-level logs (see Section 3 Phase 14).
- It does **not** hard-delete `audit_log` rows. Those are retention-governed and retain their `org_id` FK pointing to the tombstone row, providing a permanent archive link.
- It does **not** run as a single transaction. Volumes may be large. It uses an advisory lock + phased deletion with row counts surfaced per phase.

---

## 2. Architecture Decision: Why Hybrid Manifest + Drift Check

### Rejected approach: dynamic pg_catalog traversal

A dynamic approach that reads `pg_constraint` at runtime to build the deletion order was rejected because:

1. **FK graph ≠ logical data ownership.** Many FKs point to `auth.users` or cross-reference within the org, not upward to `organizations`. A pure FK graph produces wrong ordering.
2. **Mixed cascade behaviour.** Some tables have `ON DELETE CASCADE`, some `ON DELETE RESTRICT`, some no constraint. Treating them uniformly causes silent data loss or constraint violations.
3. **Storage artifacts are invisible to pg_catalog.** The org's files in managed storage (R2: documents and import uploads) must be removed separately, before any DB row is deleted (Section 8).
4. **Retention tables must not be hard-deleted.** `audit_log`, `impersonation_sessions`, and `email_log` have legal/compliance retention requirements.
5. **Large-transaction risk.** A single DELETE on `organizations` + cascades inside one transaction can time out or cause replication lag on large orgs.

### Approved approach: Versioned Purge Manifest + Drift Check Validator

- **Purge Manifest** (this document, Section 3): The human-authored, version-controlled contract that defines the exact deletion order, strategy, and retention class for every table.
- **Drift Check Validator** (Section 5): Runs against `pg_catalog` at prepare-time to detect tables that exist in the live DB but are missing from the manifest, or tables in the manifest that no longer exist. The validator _never drives_ the deletion order — it only gates the prepare step.
- **Two-Step Workflow** (Section 6): `prepare` builds the plan and returns a challenge; `execute` consumes the challenge and runs the manifest phases sequentially.

---

## 3. Purge Manifest v1

This manifest is the **authoritative contract** for what gets deleted, in what order, and how. Any schema change that adds an org-scoped table **must** update this manifest before the new table goes to production.

### 3.1 Classification key

| Field | Values |
|-------|--------|
| `ownership` | `tenant` — org-scoped data to be purged; `platform` — cross-tenant/system data to retain or archive |
| `strategy` | `hard_delete` — explicit `DELETE … WHERE org_id = $1`; `cascade_via_fk` — deleted implicitly by a parent `hard_delete` in the same wave (listed for completeness); `storage_then_delete` — delete Storage files then DB row; `tombstone` — UPDATE the row to wipe all sensitive columns, preserve the UUID and rewrite the name; `retain` — do not touch; `fk_points_to_tombstone` — FK to organizations is preserved; the tombstone row satisfies referential integrity |
| `retention` | `none` — no retention required; `archive_7y` — legal hold, do not delete; `soft` — not applicable (data retained by platform) |
| `phase` | Execution wave. Lower phases run first. |

### 3.2 Platform tables (not deleted)

These tables are **not touched** by the purge. They are listed here for completeness and to allow the drift-check validator to ignore them.

| Table | Reason | strategy |
|-------|--------|----------|
| `public.profiles` | Linked to `auth.users(id)`, not to `organizations`. User identity persists after org deletion. | `retain` |
| `public.permission_registry` | Global reference data, no `org_id` column. | `retain` |
| `public.admin_data` | System-admin console store. No `org_id` FK to `organizations`. | `retain` |
| `public.email_log` | Platform outbound email log. `org_id` is nullable, no hard FK constraint. Archived, never hard-deleted. | `retain` |
| `public.error_events` | Operational support/debug events. `org_id REFERENCES organizations(id) ON DELETE SET NULL`. Rows are retained until their 90-day expiry; `org_id` continues to point to the tombstone row while retained. | `fk_points_to_tombstone` |
| `public.audit_log` | Compliance/legal log. `org_id REFERENCES organizations(id) ON DELETE SET NULL`. Rows are retained; `org_id` continues to point to the tombstone row — the FK is satisfied and the archive link is preserved. | `fk_points_to_tombstone` |
| `public.impersonation_sessions` | Admin audit trail. `target_org_id REFERENCES organizations(id) ON DELETE SET NULL`. Rows are retained; FK points to the tombstone row. | `fk_points_to_tombstone` |

### 3.3 Tenant tables — ordered purge manifest

Phases run sequentially. Within a phase, tables run in the listed row order. Each table must complete (row count = 0 for the org) before the next phase begins.

#### Phase 1 — Lock records (must be removed before locked rows can be deleted)

| # | Table | FK dependencies | Notes |
|---|-------|-----------------|-------|
| 1.1 | `public.instance_locks` | `lesson_instance_id → lesson_instances(id) ON DELETE CASCADE`; `org_id → organizations(id)` | Explicit delete. Removes the `manual_compliance_lock` rows that would block phase-3 instance deletes. |
| 1.2 | `public.participant_locks` | `lesson_participant_id → lesson_participants(id) ON DELETE CASCADE`; `org_id → organizations(id)` | Explicit delete. |
| 1.3 | `public.calendar_instance_corrections` | `original_instance_id → lesson_instances(id) ON DELETE CASCADE`; `org_id → organizations(id)` | Explicit delete. |

#### Phase 2 — Financial leaf records

| # | Table | FK dependencies | Notes |
|---|-------|-----------------|-------|
| 2.1 | `public.ledger_transactions` | `client_profile_id → client_profiles(id) ON DELETE CASCADE`; `student_id → students(id) ON DELETE CASCADE`; `commitment_id → commitments(id) ON DELETE CASCADE` | Delete explicitly to surface row count before parents are removed. |
| 2.2 | `public.insurance_submissions` | `lesson_participant_id → lesson_participants(id) ON DELETE RESTRICT`; `hmo_authorization_id → hmo_authorizations(id) ON DELETE RESTRICT` | Must be deleted before participants and authorizations. |
| 2.3 | `public.hmo_month_closures` | `hmo_provider_id → hmo_providers(id) ON DELETE RESTRICT` | Must be deleted before the funds. |
| 2.4 | `public.finance_corrections` | `employee_id → "Employees"(id)` | No cascade on FK. Delete before employees. |

#### Phase 3 — Employee attendance and leave

| # | Table | FK dependencies | Notes |
|---|-------|-----------------|-------|
| 3.1 | `public.employee_leave_balance_events` | `employee_id → "Employees"(id)`; `leave_entry_id → employee_leave_entries(id) ON DELETE SET NULL`; `leave_day_id → employee_leave_days(id) ON DELETE SET NULL` | Delete before entries and days to avoid trigger conflicts. |
| 3.2 | `public.employee_leave_days` | `leave_entry_id → employee_leave_entries(id) ON DELETE CASCADE`; `employee_id → "Employees"(id)` | Delete before entries (also covered by cascade, but explicit for auditability). |
| 3.3 | `public.employee_leave_entries` | `employee_id → "Employees"(id)` | Delete after days. |
| 3.4 | `public.employee_attendance_records` | `employee_id → "Employees"(id)` | Standalone per employee. |

#### Phase 4 — Calendar participants and instances

| # | Table | FK dependencies | Notes |
|---|-------|-----------------|-------|
| 4.2 | `public.lesson_participants` | `lesson_instance_id → lesson_instances(id)`; `client_profile_id → client_profiles(id)`; `student_id → students(id)`; `commitment_id → commitments(id)` | Lock rows already removed. Delete before instances. |
| 4.3 | `public.lesson_instances` | `template_id → lesson_templates(id)` (nullable); `instructor_employee_id → "Employees"(id)`; `service_id → "Services"(id)`; `applied_override_id → lesson_template_overrides(id)` | Lock and participant rows already removed. |
| 4.4 | `public.instructor_breaks` | `instructor_employee_id → "Employees"(id)` (no cascade); `break_template_id → instructor_break_templates(id) ON DELETE SET NULL` | Before the employees (phase 13) and before its template. |
| 4.5 | `public.instructor_break_templates` | `instructor_employee_id → "Employees"(id)` (no cascade) | Before the employees (phase 13). |

#### Phase 5 — Lesson templates and overrides

| # | Table | FK dependencies | Notes |
|---|-------|-----------------|-------|
| 5.1 | `public.lesson_template_participants` | `template_id → lesson_templates(id) ON DELETE CASCADE`; `student_id → students(id)` | Multi-student template membership SSOT. Delete before templates and students. |
| 5.2 | `public.lesson_template_overrides` | `template_id → lesson_templates(id)`; `new_instructor_employee_id → "Employees"(id)`; `new_service_id → "Services"(id)` | Delete before templates. |
| 5.3 | `public.lesson_templates` | `student_id → students(id)`; `instructor_employee_id → "Employees"(id)`; `service_id → "Services"(id)`; `supersedes_template_id → lesson_templates(id)` (self-ref) | Delete after participants, overrides, and instances. |

#### Phase 6 — HMO records (RESTRICT constraints require careful ordering)

| # | Table | FK dependencies | Notes |
|---|-------|-----------------|-------|
| 6.1 | `public.hmo_authorizations` | `student_id → students(id)`; `service_id → "Services"(id)`; `provider_id → hmo_providers(id) ON DELETE RESTRICT`; `provider_track_id → hmo_provider_tracks(id) ON DELETE RESTRICT` | Commitments reference this; delete before commitments. |
| 6.2 | `public.commitments` | `student_id → students(id)`; `service_id → "Services"(id)`; `hmo_provider_id → hmo_providers(id) ON DELETE RESTRICT`; `hmo_provider_track_id → hmo_provider_tracks(id) ON DELETE RESTRICT`; `hmo_authorization_id → hmo_authorizations(id)` | Ledger transactions already deleted in phase 2. |

#### Phase 7 — Forms and waiting list

| # | Table | FK dependencies | Notes |
|---|-------|-----------------|-------|
| 7.1 | `public.form_shared_block_links` | `form_id → forms(id) ON DELETE CASCADE`; `shared_block_id → shared_form_blocks(id) ON DELETE CASCADE` | Delete before forms. |
| 7.2 | `public.form_submissions` | `form_id → forms(id)`; `client_profile_id → client_profiles(id)`; `student_id → students(id)`; `submitted_by_guardian_id → guardians(id)` | Delete before forms, clients, students, guardians. |
| 7.3 | `public.otp_challenges` | `client_profile_id → client_profiles(id)`; `student_id → students(id)` | Delete before clients and students. |
| 7.4 | `public.waiting_list_entries` | `client_profile_id → client_profiles(id)`; `student_id → students(id)`; `desired_service_id → "Services"(id)`; `latest_submission_id → form_submissions(id)` | Delete before clients, students, and submissions. |
| 7.5 | `public.forms` | `org_id → organizations(id)` | After link records and submissions. |
| 7.6 | `public.shared_form_blocks` | `org_id → organizations(id)` | After link records. |

#### Phase 8 — Documents (storage-aware)

| # | Table | FK dependencies | Strategy | Notes |
|---|-------|-----------------|----------|-------|
| 8.1 | `public."Documents"` | `org_id → organizations(id)` | `storage_then_delete` | Their files in managed storage (`managed/{orgId}/`) were deleted before phase 1; a storage failure stops the purge there (Section 8). Then DELETE rows. |

#### Phase 9 — Org settings and dashboard tasks

| # | Table | FK dependencies | Notes |
|---|-------|-----------------|-------|
| 9.1 | `public.dashboard_tasks` | `org_id → organizations(id)` | Standalone. |
| 9.2 | `public."Settings"` | `org_id → organizations(id)` | Standalone. |
| 9.3 | `public.ledger_accounts` | `org_id → organizations(id)` | v2 ledger chart-of-accounts. Ledger transactions already deleted. |
| 9.4 | `public."SettingsHistory"` | `org_id → organizations(id)` | Standalone. |
| 9.5 | `public.import_commit_ledger` | `workspace_id → import_workspaces(id)`, `candidate_id → import_candidates(id)` (CASCADE) | The import staging tables cascade from the organization, which is only tombstoned, so they are deleted explicitly. Their uploaded files (`imports/{orgId}/`) were deleted before phase 1 (Section 8). |
| 9.6 | `public.import_candidates` | `workspace_id → import_workspaces(id)` (CASCADE) | |
| 9.7 | `public.import_rows` | `workspace_id → import_workspaces(id)` (CASCADE) | |
| 9.8 | `public.import_workspaces` | `org_id → organizations(id) ON DELETE CASCADE` | Its uploaded source files were removed at 9.5. |

#### Phase 10 — Instructor profiles

| # | Table | FK dependencies | Notes |
|---|-------|-----------------|-------|
| 10.1 | `public.instructor_service_capabilities` | `employee_id → "Employees"(id)`; `service_id → "Services"(id)` | Delete before employees and services. |
| 10.2 | `public.instructor_profiles` | `employee_id → "Employees"(id)` | Delete before employees. |
| 10.3 | `public."RateHistory"` | `employee_id → "Employees"(id)`; `service_id → "Services"(id)` | Delete before employees and services. |
| 10.4 | `public.service_price_history` | `org_id → organizations(id)`; `service_id → "Services"(id) ON DELETE CASCADE` | The dated service price. Delete explicitly before services to surface the row count. |
| 10.5 | `public.hmo_track_price_history` | `org_id → organizations(id)`; `track_id → hmo_provider_tracks(id) ON DELETE CASCADE` | The dated HMO track amounts. Delete explicitly before tracks (11.1) to surface the row count. |

#### Phase 11 — HMO provider hierarchy (RESTRICT constraints)

| # | Table | FK dependencies | Notes |
|---|-------|-----------------|-------|
| 11.1 | `public.hmo_provider_tracks` | `provider_id → hmo_providers(id) ON DELETE RESTRICT`; `service_id → "Services"(id)` | All referencing records (commitments, authorizations) are deleted in phases 6+. Delete before providers. |
| 11.2 | `public.hmo_providers` | `org_id → organizations(id)` | After tracks deleted. |

#### Phase 12 — Core client and student entities

| # | Table | FK dependencies | Notes |
|---|-------|-----------------|-------|
| 12.1 | `public.students` | `org_id → organizations(id)`; `client_profile_id → client_profiles(id)` (added via ALTER TABLE) | Lesson templates, participants, commitments, HMO authorizations all deleted in earlier phases. |
| 12.2 | `public.client_guardians` | `org_id → organizations(id)`; `client_profile_id → client_profiles(id)`; `guardian_id → guardians(id)` | Delete before client_profiles and guardians. |
| 12.3 | `public.guardians` | `org_id → organizations(id)` | After client_guardians and form_submissions deleted. |
| 12.4 | `public.client_settings_history` | `org_id → organizations(id)`; `client_profile_id → client_profiles(id) ON DELETE CASCADE` | The dated client status and personal price. Delete explicitly before client_profiles to surface the row count. |
| 12.5 | `public.history_log` | `org_id → organizations(id)` | The entity history (renamed from `money_change_history` by migration 0017). Its triggers write rows while the tracked tables are deleted above (the purge passes the system admin as the actor), so it is deleted after all of them. The table is append-only; the purge client sends `x-reinex-log-delete: org_purge` (`historyLogDeleteOptions`), the only header that lets it delete the org's rows. |
| 12.6 | `public.client_profiles` | `org_id → organizations(id)` | All FK references deleted in earlier phases. |

#### Phase 13 — Employee and service roots

| # | Table | FK dependencies | Notes |
|---|-------|-----------------|-------|
| 13.1 | `public."Employees"` | `org_id → organizations(id)` | All employee-referencing tables deleted in earlier phases. |
| 13.2 | `public."Services"` | `org_id → organizations(id)` | All service-referencing tables deleted in earlier phases. |

#### Phase 14 — Org root (tombstone)

| # | Table | FK dependencies | Strategy | Notes |
|---|-------|-----------------|----------|-------|
| 14.1 | `public.active_routing` | `org_id → organizations(id) ON DELETE CASCADE` | `hard_delete` | Explicit delete before tombstone write for auditability. |
| 14.2 | `public.org_invitations` | `org_id → organizations(id) ON DELETE CASCADE` | `hard_delete` | Explicit delete before tombstone write. |
| 14.3 | `public.org_memberships` | `org_id → organizations(id) ON DELETE CASCADE` | `hard_delete` | Explicit delete before tombstone write. |
| 14.4 | `public.organizations` | Root record | `tombstone` | **Tombstone last.** Run `UPDATE public.organizations SET ... WHERE id = $orgId`. Preserves the UUID so `audit_log.org_id` and `impersonation_sessions.target_org_id` FKs continue to resolve to the now-dead stub. See Section 14.5 for the exact UPDATE statement. |

#### Phase 14.5 — Tombstone UPDATE contract

The `organizations` row is rewritten to a zero-data-footprint stub:

```sql
UPDATE public.organizations
SET
  name                 = 'PURGED: ' || name,
  slug                 = 'purged-' || id::text,
  purged_at            = now(),
  verified_at          = NULL,
  permissions          = '{}'::jsonb,
  logo_url             = NULL,
  storage_profile      = '{}'::jsonb,
  storage_grace_ends_at = NULL,
  backup_history       = '[]'::jsonb,
  policy_links         = NULL,
  legal_settings       = NULL,
  metadata             = NULL,
  updated_at           = now()
WHERE id = $1;
```

**Preserved columns** (intentional — read the reasoning before changing):

| Column | Reason |
|--------|--------|
| `id` | Primary key. Preserved so all FK references in `audit_log`, `impersonation_sessions`, etc. remain valid. |
| `created_by` | NOT NULL FK to `auth.users`. The user account may still exist independently. Kept to avoid orphaned FK violation. |
| `created_at` | Historical timestamp — not personal data. |

The preserved list is `TOMBSTONE_PRESERVED_COLUMNS` in [`api/org-purge/execute-phases.js`](../../api/org-purge/execute-phases.js). `execute-phases.test.js` fails when an `organizations` column in `database/setup-sql.js` is neither written by the tombstone nor in that list, so a new column must be classified here. [`tests/integration/org-purge.test.js`](../../tests/integration/org-purge.test.js) runs the purge on a real database in the "Tests" workflow: no row of the purged org left in any manifest table, no phase error, the tombstone applied, and another org untouched.

**Self-identifying archive requirement:** The `original_org_name` (captured before the tombstone write) must be stamped into:
1. The root of the JSON export/backup payload as `"org_name": "<original name>"`.
2. The backup file name: `org-purge-<slug>-<ISO8601-date>.json`.
3. The `before_state` object in the `audit_log` entry.

---

## 4. Manifest Table Count

| Phase | Tables | Description |
|-------|--------|-------------|
| 1 | 3 | Lock records |
| 2 | 7 | Financial leaf records |
| 3 | 4 | Employee attendance & leave |
| 4 | 3 | Calendar participants & instances |
| 5 | 3 | Lesson templates, participants & overrides |
| 6 | 2 | HMO records |
| 7 | 6 | Forms & waiting list |
| 8 | 1 | Documents (storage-aware) |
| 9 | 3 | Settings, dashboard tasks, ledger accounts |
| 10 | 3 | Instructor profiles & rate history |
| 11 | 2 | HMO provider hierarchy |
| 12 | 5 | Core client/student entities |
| 13 | 2 | Employee & service roots |
| 14 | 4 | Org root — 3 hard deletes + 1 tombstone |
| **Total** | **48 tables touched** | 47 hard-deleted + 1 tombstoned |

**7 platform tables retained:** `profiles`, `permission_registry`, `admin_data`, `email_log`, `error_events` (FK → tombstone), `audit_log` (FK → tombstone), `impersonation_sessions` (FK → tombstone).

Total manifest coverage: **57 tables** = 49 hard-deleted + 1 tombstoned (`organizations`) + 7 platform.

---

## 5. Drift Check Validator

The validator runs **before** the purge plan is returned to the caller (inside the `prepare` handler). It does **not** drive the deletion order — it only gates the operation when drift is detected.

### 5.1 Check definitions

| # | Check | Failure action |
|---|-------|----------------|
| C1 | **Coverage:** All tables in the live DB with an `org_id` column referencing `public.organizations(id)` must appear in the manifest. | Block prepare; return `{ check: 'C1_COVERAGE_GAP', missing_from_manifest: [...] }` |
| C2 | **Manifest existence:** All tenant tables listed in the manifest must physically exist in the live DB. | Block prepare; return `{ check: 'C2_MANIFEST_GHOST', missing_from_db: [...] }` |
| C3 | **FK behaviour audit:** For each tenant table in the manifest, verify the `org_id → organizations(id)` FK action matches expectations. Tables expected to have `CASCADE` must have `CASCADE`; `RESTRICT` tables must not have silently changed to `CASCADE` (which would alter safe ordering). | Warn only (do not block). Return `{ check: 'C3_FK_DRIFT', warnings: [...] }` in plan metadata. |
| C4 | **Retention table guard:** The six platform tables (`profiles`, `permission_registry`, `admin_data`, `email_log`, `audit_log`, `impersonation_sessions`) must NOT appear as org-FK-referenced tables in pg_catalog with `ON DELETE CASCADE`. | Block prepare; return `{ check: 'C4_RETENTION_CASCADE_RISK', affected: [...] }` |
| C5 | **External artifact check:** `public."Documents"` must exist and have a `path` column of type `text`. If the table or column is missing, the storage handler cannot run. | Block prepare; return `{ check: 'C5_STORAGE_HANDLER_BROKEN' }` |
| C6 | **Preflight row count:** Count total tenant rows across all manifest tenant tables for the target org. Return counts per table in the plan. If any table that should be empty (e.g. `instance_locks`, `participant_locks`) has rows, surface as a warning in the plan so the operator can review before executing. | Never block — informational only. Counts included in `prepare` response. |
| C7 | **Backup guard:** Verify that a completed managed backup of the org exists, was created within the last 30 days, and the referenced encrypted object still exists in managed storage (check `organizations.backup_history` plus `backups/<org_id>/YYYY-MM-DD.enc`). If no recent backup exists, block with `{ check: 'C7_NO_RECENT_BACKUP', last_backup_at: null }`. If history exists but the storage object is missing/unverified, block with `C7_BACKUP_FILE_MISSING` or `C7_BACKUP_STORAGE_UNVERIFIED`. | Block prepare unless `force_skip_backup_check: true` is passed in the request (requires explicit acknowledgement). |

### 5.2 SQL catalog queries for each check

#### C1 — Coverage gap (tables in DB not in manifest)

```sql
-- Returns tables that have an org_id FK to organizations but are NOT in the known manifest list.
-- Run with service_role. Substitute :manifest_tables with the array of known manifest table names.
SELECT
  c.table_name,
  c.column_name,
  rc.update_rule,
  rc.delete_rule
FROM information_schema.referential_constraints rc
JOIN information_schema.key_column_usage kcu
  ON kcu.constraint_name = rc.constraint_name
  AND kcu.constraint_schema = rc.constraint_schema
JOIN information_schema.columns c
  ON c.table_schema = kcu.table_schema
  AND c.table_name = kcu.table_name
  AND c.column_name = kcu.column_name
JOIN information_schema.constraint_column_usage ccu
  ON ccu.constraint_name = rc.unique_constraint_name
  AND ccu.constraint_schema = rc.unique_constraint_schema
WHERE kcu.table_schema = 'public'
  AND c.column_name = 'org_id'
  AND ccu.table_name = 'organizations'
  AND kcu.table_name NOT IN (
    -- Inline the manifest table list here (or pass as array from JS)
    'instance_locks','participant_locks','calendar_instance_corrections',
    'ledger_transactions','insurance_submissions','hmo_month_closures','finance_corrections',
    'employee_leave_balance_events','employee_leave_days','employee_leave_entries',
    'employee_attendance_records','lesson_participants',
    'lesson_instances','instructor_breaks','instructor_break_templates','lesson_template_overrides','lesson_templates',
    'hmo_authorizations','commitments','form_shared_block_links','form_submissions',
    'otp_challenges','waiting_list_entries','forms','shared_form_blocks',
    'dashboard_tasks','Documents','Settings','ledger_accounts',
    'import_commit_ledger','import_candidates','import_rows','import_workspaces','instructor_service_capabilities',
    'instructor_profiles','RateHistory','hmo_provider_tracks','hmo_providers',
    'students','client_guardians','guardians','client_settings_history','client_profiles',
    'Employees','Services','active_routing','org_invitations','org_memberships','organizations',
    -- Platform retain list (these appear in pg_catalog but are intentionally excluded)
    'audit_log','impersonation_sessions','email_log'
  )
ORDER BY c.table_name;
```

#### C2 — Manifest ghost (tables in manifest not in DB)

```sql
-- Returns which manifest table names do not exist in information_schema.
-- In JS: run pg_tables query and diff against MANIFEST_TABLES array.
SELECT tablename
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename = ANY(:manifest_tables_array);
-- The missing ones are those in :manifest_tables_array but NOT in this result.
```

#### C3 — FK action drift

```sql
-- Returns org_id FK action for every public tenant table.
SELECT
  kcu.table_name,
  rc.delete_rule,
  rc.update_rule
FROM information_schema.referential_constraints rc
JOIN information_schema.key_column_usage kcu
  ON kcu.constraint_name = rc.constraint_name
  AND kcu.constraint_schema = rc.constraint_schema
JOIN information_schema.constraint_column_usage ccu
  ON ccu.constraint_name = rc.unique_constraint_name
  AND ccu.constraint_schema = rc.unique_constraint_schema
WHERE kcu.table_schema = 'public'
  AND kcu.column_name = 'org_id'
  AND ccu.table_name = 'organizations'
ORDER BY kcu.table_name;
```

#### C4 — Retention table cascade risk

```sql
-- Check if any retention-class table has acquired ON DELETE CASCADE on its org_id FK.
SELECT
  kcu.table_name,
  rc.delete_rule
FROM information_schema.referential_constraints rc
JOIN information_schema.key_column_usage kcu
  ON kcu.constraint_name = rc.constraint_name
  AND kcu.constraint_schema = rc.constraint_schema
JOIN information_schema.constraint_column_usage ccu
  ON ccu.constraint_name = rc.unique_constraint_name
  AND ccu.constraint_schema = rc.unique_constraint_schema
WHERE kcu.table_schema = 'public'
  AND kcu.column_name = 'org_id'
  AND ccu.table_name = 'organizations'
  AND kcu.table_name IN ('audit_log', 'impersonation_sessions', 'email_log')
  AND rc.delete_rule = 'CASCADE';
-- Result must be empty. Any row here is a C4 violation.
```

#### C5 — Storage handler check

```sql
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name = 'Documents'
  AND column_name = 'path';
-- Must return exactly one row with data_type = 'text'.
```

#### C6 — Preflight row counts

```sql
-- Run one per manifest table. Example for lesson_instances:
SELECT COUNT(*)::bigint AS row_count
FROM public.lesson_instances
WHERE org_id = $1;
-- Repeat for all 46 tenant tables. Aggregate results in JS, not in SQL.
```

#### C7 — Backup guard

```sql
-- Read backup_history from the organizations row.
SELECT
  id,
  name,
  backup_history
FROM public.organizations
WHERE id = $1;
-- In JS: parse backup_history JSONB array, find entries within last 30 days.
-- In JS: use api/_shared/backup-history.js to find completed managed
-- backup entries for this org within 30 days.
-- Then list managed storage under backups/<org_id>/ and verify the exact
-- encrypted file from backup_history still exists and has non-zero size.
-- Block if history is empty, all entries are older than 30 days, or the
-- referenced storage object is missing/unverified.
```

---

## 6. Two-Step Admin Workflow

```
Admin UI                           /api/org-purge/prepare          /api/org-purge/execute
   │                                        │                               │
   │──── POST /prepare { org_id } ─────────▶│                               │
   │                                        │── run C1..C7 drift checks ───▶│
   │                                        │── count rows per table         │
   │                                        │── generate plan_id (UUID)      │
   │                                        │── generate challenge token     │
   │                                        │   (HMAC-SHA256 of plan_id +    │
   │                                        │    org_id + timestamp)         │
   │◀──── 200 { plan_id, challenge, counts, warnings } ──────────────────────│
   │                                                                          │
   │  Admin reviews counts, warnings, enters org name to confirm             │
   │                                                                          │
   │──── POST /execute { plan_id, challenge, org_name_confirm } ────────────▶│
   │                                                                          │── verify challenge not expired (15 min TTL)
   │                                                                          │── verify org_name_confirm matches org.name
   │                                                                          │── acquire pg_advisory_lock(org_id_as_bigint)
   │                                                                          │── delete the org's managed-storage files; on failure 502, no row deleted
   │                                                                          │── run phases 1–13 sequentially (hard deletes)
   │                                                                          │── phase 14: delete active_routing, invitations, memberships
   │                                                                          │── phase 14.4: tombstone UPDATE on organizations row
   │                                                                          │── write audit_log entry (org_id = tombstone UUID)
   │                                                                          │── release advisory lock
   │◀──── 200 { deleted_counts, tombstoned_org, storage, duration_ms } ────────│
```

### Advisory lock strategy

The advisory lock key is derived from the org UUID:

```js
// Derive a stable int64 from the org UUID for pg_advisory_lock
const lockKey = BigInt('0x' + orgId.replace(/-/g, '').slice(0, 16));
await client.rpc('pg_advisory_lock', { key: lockKey });
// ... run phases ...
await client.rpc('pg_advisory_unlock', { key: lockKey });
```

This prevents two concurrent execute calls for the same org.

---

## 7. API Contracts

### `POST /api/org-purge/prepare`

**Auth:** Bearer token → `resolveBearerAuthorization(req)` → `supabase.auth.getUser(token)` → verify `profiles.is_system_admin = true`  
**Client:** `createSingleClient(env)` (service-role)  
**Function:** `api/org-purge/prepare/index.js` (route `org-purge/prepare`)

#### Request body

```jsonc
{
  "org_id": "uuid",                      // Required. The org to purge.
  "force_skip_backup_check": false       // Optional. Set true to bypass C7 backup guard. Defaults to false.
}
```

#### Response 200 — plan ready

```jsonc
{
  "plan_id": "uuid",
  "org_id": "uuid",
  "org_name": "string",
  "challenge": "string",                 // HMAC-SHA256 hex. Valid for 15 minutes.
  "challenge_expires_at": "ISO8601",
  "row_counts": {
    "instance_locks": 0,
    "participant_locks": 0,
    "calendar_instance_corrections": 12,
    "ledger_transactions": 847,
    "insurance_submissions": 40,
    "hmo_month_closures": 2,
    "finance_corrections": 14,
    "employee_leave_balance_events": 88,
    "employee_leave_days": 92,
    "employee_leave_entries": 24,
    "employee_attendance_records": 430,
    "lesson_participants": 3421,
    "lesson_instances": 1140,
    "lesson_template_overrides": 55,
    "lesson_templates": 18,
    "hmo_authorizations": 9,
    "commitments": 22,
    "form_shared_block_links": 4,
    "form_submissions": 63,
    "otp_challenges": 5,
    "waiting_list_entries": 2,
    "forms": 3,
    "shared_form_blocks": 1,
    "dashboard_tasks": 0,
    "Documents": 74,
    "Settings": 4,
    "ledger_accounts": 0,
    "instructor_service_capabilities": 8,
    "instructor_profiles": 3,
    "RateHistory": 11,
    "hmo_provider_tracks": 0,
    "hmo_providers": 0,
    "students": 15,
    "client_guardians": 9,
    "guardians": 7,
    "client_profiles": 15,
    "Employees": 3,
    "Services": 5,
    "active_routing": 0,
    "org_invitations": 2,
    "org_memberships": 4,
    "organizations": 1
  },
  "drift_warnings": [],                  // Array of C3 warning objects, if any.
  "manifest_version": "v1",
  "storage_file_count": 74              // Count of Documents.path values to be deleted from Storage.
}
```

#### Response 400 — drift check failed

```jsonc
{
  "error": "DRIFT_CHECK_FAILED",
  "checks": [
    {
      "check": "C1_COVERAGE_GAP",
      "missing_from_manifest": ["new_table_added_without_update"]
    },
    {
      "check": "C7_NO_RECENT_BACKUP",
      "last_backup_at": null,
      "hint": "Pass force_skip_backup_check: true to bypass."
    }
  ]
}
```

#### Response 404 — org not found

```jsonc
{ "error": "ORG_NOT_FOUND" }
```

---

### `POST /api/org-purge/execute`

**Auth:** Same as prepare — Bearer + `is_system_admin = true`  
**Client:** service-role  
**Function:** `api/org-purge/execute/index.js` (route `org-purge/execute`)

#### Request body

```jsonc
{
  "plan_id": "uuid",                     // Required. Must match a valid unexpired prepare response.
  "challenge": "string",                 // Required. The HMAC token from prepare.
  "org_name_confirm": "string"           // Required. Must exactly match organizations.name (case-sensitive).
}
```

#### Response 200 — purge complete

```jsonc
{
  "org_id": "uuid",
  "org_name": "string",
  "purged_at": "ISO8601",
  "duration_ms": 4823,
  "manifest_version": "v1",
  "deleted_counts": {
    "instance_locks": 0,
    "ledger_transactions": 847,
    // ... one entry per hard-deleted manifest tenant table
    "org_memberships": 4,
    "org_invitations": 2,
    "active_routing": 0
    // organizations is NOT in deleted_counts — it is tombstoned, not deleted
  },
  "tombstoned_org": {
    "id": "uuid",
    "original_name": "Acme Clinic",
    "tombstone_name": "PURGED: Acme Clinic",
    "tombstone_slug": "purged-<uuid>"
  },
  "storage": {
    "prefixes": [{ "prefix": "managed/<uuid>/", "deleted": 74 }, { "prefix": "imports/<uuid>/", "deleted": 3 }],
    "deleted": 77,
    "byos_files_kept": 0,   // documents in the org's own storage: the customer's, not deleted
    "skipped": false        // true: managed storage is not configured and holds nothing of the org
  },
  "audit_log_event_id": "uuid"
}
```

#### Response 400 — validation failure

```jsonc
{
  "error": "EXECUTE_VALIDATION_FAILED",
  "reason": "CHALLENGE_EXPIRED" | "ORG_NAME_MISMATCH" | "CHALLENGE_INVALID" | "PLAN_NOT_FOUND"
}
```

#### Response 502 — the storage cleanup failed

```jsonc
{ "error": "ORG_PURGE_STORAGE_FAILED", "error_id": "..." }
```

No row was deleted (files already removed stay removed). The details (prefix, count, error) are in the support event under `error_id`. The plan is consumed: fix storage, then run prepare again.

#### Response 409 — advisory lock held (concurrent execute)

```jsonc
{
  "error": "ORG_PURGE_IN_PROGRESS",
  "hint": "Another purge for this org is currently running. Wait and retry."
}
```

---

## 8. External Artifact Handler (managed storage)

The org's files live in managed storage (R2), under two prefixes:

| Prefix | What | Written by |
|---|---|---|
| `managed/{orgId}/` | the documents (`Documents.path`, `storage_provider = 'managed'`) | `api/documents` |
| `imports/{orgId}/` | the files uploaded to import workspaces | `api/import-workspaces-upload-url` |

`deleteOrgManagedFiles` in [`api/org-purge/storage-handler.js`](../../api/org-purge/storage-handler.js) runs **before any phase**: it deletes each prefix (`deletePrefix`), then lists it again and fails if anything is left (a bulk delete can drop single objects without throwing).

**Failure policy (owner decision 2026-12-16: no orphaned files):** any failure (the documents cannot be read, managed storage is not configured while a document is stored there, a delete throws, a file is left) stops the purge before any row is deleted, and execute answers 502 `ORG_PURGE_STORAGE_FAILED`. Deleting a prefix again is harmless, so the purge runs again once storage works.

Not deleted:
- documents in the org's own storage (BYOS, `storage_provider = 'byos'`): they belong to the customer, as in `api/storage-cleanup-expired`; the count is `storage.byos_files_kept`;
- the backups (`backups/{orgId}/`): the purge requires a recent one (check C7). They stay 30 days after the purge, so a purge made by mistake can be restored, and then the nightly backup run (`api/backup`) deletes them; a purged org (`organizations.purged_at` set) gets no new backups (owner decision 2026-12-17). The rule is `isBackupFileExpired` in [`api/_shared/backup-history.js`](../../api/_shared/backup-history.js).

---

## 9. Security and Operational Guardrails

| Guardrail | Enforcement |
|-----------|-------------|
| AAL2 required | Middleware must check `amr` claim in JWT for MFA factor before reaching prepare/execute. |
| `is_system_admin` required | Always call `resolveBearerAuthorization(req)` → `supabase.auth.getUser(token)` → fetch `profiles.is_system_admin`. Reject with 403 if false. |
| Service-role only | `createSingleClient(env)` with `SUPABASE_SERVICE_ROLE_KEY`. Never use the anon key. RLS is bypassed. |
| Challenge TTL | HMAC challenge expires in **15 minutes**. After expiry, the operator must call prepare again. |
| Org name confirmation | Execute requires the operator to type the exact org name. This is the final human gate before irreversible deletion. |
| Advisory lock | Prevents two concurrent executes for the same org. Returns 409 if lock cannot be acquired. |
| Audit log entry | Write a `system_admin.org_purge_executed` event to `audit_log` with `retention_category = 'critical'` and `org_id = <tombstone UUID>` (the org row still exists as a stub — the FK is valid). Include `before_state` with `original_org_name`, total row counts, storage counts, and tombstone column snapshot. |
| No route named `admin/*` | The Azure Functions host reserves the `admin` route prefix. The route must be `/api/org-purge/*`, not `/api/admin-org-purge/*`. |
| No `resolveTenantClient()` | Deprecated. Always use `createSingleClient(env)`. |
| `respond()` for all returns | All Azure Function responses must go through `respond(context, statusCode, body)`. |
| Row-count verification | After each phase, assert that the deleted count matches the preflight count (from prepare). Log discrepancies as warnings in the execute response — do not abort. |

---

## 10. Challenge Token Implementation

The challenge is a time-bound HMAC-SHA256 token so that:
1. A prepare call can only be executed once (the token embeds the plan_id and timestamp).
2. Tokens cannot be forged by the caller.

```js
import { createHmac } from 'crypto';

const CHALLENGE_SECRET = env.ORG_PURGE_CHALLENGE_SECRET; // 32+ char random secret in Azure Function settings
const CHALLENGE_TTL_MS = 15 * 60 * 1000; // 15 minutes

export function generateChallenge(planId, orgId) {
  const ts = Date.now();
  const payload = `${planId}:${orgId}:${ts}`;
  const sig = createHmac('sha256', CHALLENGE_SECRET).update(payload).digest('hex');
  // Encode as base64url: payload + sig
  return Buffer.from(JSON.stringify({ payload, sig, ts })).toString('base64url');
}

export function verifyChallenge(token, planId, orgId) {
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'CHALLENGE_INVALID' };
  }
  const { payload, sig, ts } = parsed;
  if (Date.now() - ts > CHALLENGE_TTL_MS) {
    return { valid: false, reason: 'CHALLENGE_EXPIRED' };
  }
  const expectedPayload = `${planId}:${orgId}:${ts}`;
  if (payload !== expectedPayload) {
    return { valid: false, reason: 'CHALLENGE_INVALID' };
  }
  const expectedSig = createHmac('sha256', CHALLENGE_SECRET).update(payload).digest('hex');
  // Constant-time comparison to prevent timing attacks
  if (!timingSafeEqual(Buffer.from(sig, 'hex'), Buffer.from(expectedSig, 'hex'))) {
    return { valid: false, reason: 'CHALLENGE_INVALID' };
  }
  return { valid: true };
}
```

The `plan_id` and `row_counts` from prepare are stored **in memory / process-local cache keyed by `plan_id`** for the 15-minute TTL. This is sufficient because the Azure Function host is single-tenant for admin operations. If multi-instance caching is needed in future, store the plan in a `admin_data` row instead.

---

## 11. Required Environment Variables

| Variable | Purpose |
|----------|---------|
| `SUPABASE_URL` | Standard Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Service-role key (bypasses RLS) |
| `ORG_PURGE_CHALLENGE_SECRET` | HMAC secret for challenge token. Must be ≥32 characters. Generate with `openssl rand -hex 32`. |
| `SYSTEM_R2_ENDPOINT`, `SYSTEM_R2_ACCESS_KEY`, `SYSTEM_R2_SECRET_KEY`, `SYSTEM_R2_BUCKET_NAME` | Managed storage (R2), where the org's files are deleted (Section 8). |

---

## 12. File Locations

| File | Purpose |
|------|---------|
| `api/org-purge/prepare/index.js` | Azure Function `org-purge/prepare`: drift checks C1–C7, row counts, challenge token. |
| `api/org-purge/execute/index.js` | Azure Function `org-purge/execute`: challenge check, advisory lock, phases, storage, audit. |
| `api/org-purge/purge-manifest.js` | Exports `PURGE_MANIFEST` array (ordered phase/table records) and `PLATFORM_TABLES` set. |
| `api/org-purge/drift-check.js` | Exports `runDriftChecks(client, orgId, options)` → `{ passed, errors, warnings }`. |
| `api/org-purge/execute-phases.js` | Exports `executePhases(client, orgId, manifest)` → `{ deletedCounts, errors }`. |
| `api/org-purge/storage-handler.js` | Exports `deleteOrgManagedFiles(client, orgId, env)` → `{ prefixes, deleted, byosFilesKept, skipped, error }` (Section 8). |
| `api/org-purge/challenge.js` | Exports `generateChallenge`, `verifyChallenge`. |
| `src/admin/modules/OrgPurgeView.jsx` | Admin UI at `/system-admin/org-purge`: two-step form (prepare → review counts → confirm org name → execute). |
| `api/org-purge/purge-manifest.test.js` | Static coverage test: every `org_id` table in `database/setup-sql.js` must be in the manifest or the platform list. |

---

## 13. Maintaining the purge

The tool is built (files in Section 12; endpoints also listed in [`95-system-admin-console.md`](95-system-admin-console.md) "Org Purge"). What a change must keep:

- **A new org-scoped table** in `database/setup-sql.js` goes into `PURGE_MANIFEST` (its phase follows its foreign keys, Section 3) or into `PLATFORM_TABLES` with the reason, in the same change. Bump the manifest version and add a row to Section 14. Otherwise drift check C1 blocks every purge.
- **After any manifest or schema change,** run `node --test api/org-purge/purge-manifest.test.js`. It is in no npm script, so nothing runs it for you.
- **The drift checks (Section 5) run on every `prepare`.** Only C7 can be bypassed, and only through the explicit `force_skip_backup_check` request field; do not add other bypasses. The C7 backup guard reads `organizations.backup_history` through `api/_shared/backup-history.js` and checks the encrypted object in managed storage.
- **`ORG_PURGE_CHALLENGE_SECRET`** must be set (Section 11); it is in `api/local.settings.example.json`.
- **Routes stay under `org-purge/*`** (never `admin*`, Section 9).

**Known gaps** ([#71](https://github.com/yosefshaked/Reinex/issues/71)):
- six tables are missing from the manifest today (`purge-manifest.test.js` names them);
- there is no end-to-end integration test (seed one row per table, `prepare`, `execute`, verify zero rows).

---

## 14. Manifest Version History

| Version | Date | Changes |
|---------|------|---------|
| v1 | Initial | Full 52-table manifest. 46 tenant tables, 6 platform tables. 14 deletion phases. Hard-delete on organizations root. |
| v1.1 | 2026-05-03 | **Tombstone pivot.** Phase 14.4 changed from `hard_delete` to `tombstone` UPDATE on organizations row. UUID preserved for FK integrity. Added Phase 14.5 (tombstone SQL contract). Updated platform table classification for audit_log and impersonation_sessions (FK → tombstone, not SET NULL). Added self-identifying archive requirement (original org name in export, filename, and audit entry). Updated API execute response shape (tombstoned_org field). |
| v1.2 | 2026-05-14 | Added `lesson_template_participants` to Phase 5 as the multi-student template membership table. Classified `error_events` as retained platform/support data pointing to the tombstone while retained. Coverage is now 54 tables: 46 hard-deleted, 1 tombstoned, 7 retained platform tables. |
| v1.8 | 2026-12-22 | `money_change_history` is now `history_log` (migration 0017), still step 12.5; its only foreign key is `org_id`. The phases run through a client that carries the system admin as the actor. |
| v1.8 | 2026-12-22 | `history_log` is append-only (migration 0018): the purge client also sends `x-reinex-log-delete: org_purge`. The manifest is unchanged. |
| v1.7 | 2026-12-13 | Removed `grace_cancellation_requests` (step 4.1; dropped by migration 0012, replaced by the waiver columns on `lesson_participants`). Phase 4 starts at 4.2. Coverage is now 57 tables: 49 hard-deleted, 1 tombstoned, 7 retained platform tables. |
| v1.6 | 2026-12-10 | Added `hmo_track_price_history` (the dated HMO track amounts) to Phase 10 as step 10.5, before `hmo_provider_tracks`. Coverage is now 58 tables: 50 hard-deleted, 1 tombstoned, 7 retained platform tables. |
| v1.5 | 2026-12-10 | Added `money_change_history` to Phase 12 as step 12.5, after every table its triggers track; `client_profiles` is now 12.6. Coverage is now 57 tables: 49 hard-deleted, 1 tombstoned, 7 retained platform tables. |
| v1.4 | 2026-12-10 | Added `service_price_history` (the dated service price) to Phase 10 as step 10.4, before `Services`. Coverage is now 56 tables: 48 hard-deleted, 1 tombstoned, 7 retained platform tables. |
| v1.3 | 2026-12-08 | Added `client_settings_history` (the dated client status) to Phase 12 as step 12.4, before `client_profiles` (now 12.5). Coverage is now 55 tables: 47 hard-deleted, 1 tombstoned, 7 retained platform tables. |

> **Important:** When a new org-scoped table is added to `database/setup-sql.js`, this manifest **must be updated before the table ships to production**. Failure to do so will cause the drift check (C1) to block all future org purge operations until the manifest is updated.
