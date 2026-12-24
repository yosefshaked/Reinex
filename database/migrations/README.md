# Migrations

[`database/setup-sql.js`](../setup-sql.js) is the snapshot of the schema as it should be. It only creates and
replaces; it never drops a table or a column and holds no one-time data fixes.

A change that an existing database needs once (dropping a table or a column, moving data,
replacing a constraint) is a numbered file here. Each file:

- is safe to run more than once;
- runs in one transaction;
- records itself in `public.schema_migrations`.

## Order

- Existing database: the new migration files in order, then `setup-sql.js`.
- New database: `setup-sql.js` only. Running the migrations on it afterwards changes nothing
  and records them as applied.

Both are applied by hand: the snapshot is copied from the Setup Assistant in the app (or from
`database/setup-sql.js`) into the Supabase SQL editor, and each migration file from this folder the
same way. Nothing applies them automatically; research on automating it is deferred (repository
restructure plan, stage 4R). A migration records itself by its version name, not its path, so the
move to `database/` (2026-11-26) changes nothing for a database that already ran it.

Files that were already applied are not edited. The comments of `0001`–`0005` were written before
that move and still name `src/lib/setup-sql.js`, which is now `database/setup-sql.js`.

## Files

- `0001_live_pay_remove_stored_copies.sql` - stored pay copies removed; pay is computed live.
- `0002_remove_legacy_rate_columns.sql` - every rate lives only in `RateHistory`.
- `0003_dated_settings.sql` - the settings that affect instructor pay (`instructor_earnings_policy`,
  `leave_pay_policy`) move from `Settings` to `SettingsHistory` as a first version from 2000-01-01;
  pay decisions the system stored by itself on attended participants and on whole-lesson
  cancellations are cleared so the policy in force on the lesson's date decides.
- `0004_leave_entitlement_default.sql` - `Employees.annual_leave_days` loses its default of 12 and
  becomes the manual yearly leave number (null = the organisation's `leave_entitlement_policy`);
  existing 12s (the old default) become null, once.
- `0005_employee_leave_pay_method_dated.sql` - `Employees.leave_pay_method` becomes a dated setting:
  `SettingsHistory` gets `employee_id` (all-zero = the organisation) with a new unique index, each
  employee's current method becomes a first version from 2000-01-01, and the column is dropped.
- `0006_function_execute_privileges.sql` - drops three unused `SECURITY DEFINER` functions
  (`schema_run_selects_v1`, `schema_execute_statements_v1`, `get_my_org_ids`) without `CASCADE`;
  revokes each of the other 12 from `PUBLIC`, `anon`, `authenticated`, `service_role` and
  `app_user` and grants only the roles listed in [`database/function-privileges.js`](../function-privileges.js)
  (the snapshot ends with the same statements); then checks the effective privileges of each role
  and raises, rolling back, if anything differs from the list.
- `0007_settings_history_foreign_keys.sql` - a `SettingsHistory` version of the whole organisation
  gets `employee_id` NULL instead of the all-zero id, the unique index becomes `NULLS NOT DISTINCT`,
  and `employee_id` references `Employees` and `created_by` references `auth.users` (`ON DELETE SET
  NULL`). Stops, rolling back, if a version names an employee that does not exist; an author that
  no longer exists becomes NULL.
- `0008_client_status_dated.sql` - the client status becomes dated: a new `client_settings_history`
  table (key `status`, value "active" or "inactive" from an effective date; no row means active).
  Every profile that is inactive in `client_profiles.is_active` gets an opening "inactive" row from
  2000-01-01, and then the column and its index are dropped. Run it before `setup-sql.js`, which
  adds the `client_status_today` view and the `set_client_profile_status` function.
- `0009_billing_policies_dated.sql` - the student billing policies (`billing_consumption_policy`,
  `hmo_non_attendance_billing_policy`) move from `Settings` to `SettingsHistory` as a first version
  from 2000-01-01, as `0003` did for the pay settings. Run it before `setup-sql.js`, whose lesson
  functions then read the version in force on the lesson's date.
- `0010_dated_prices.sql` - the lesson prices become dated. Creates `service_price_history` (a
  version per service and effective date, in agorot) from `"Services".default_customer_charge_amount`,
  and moves `students.special_rate` into `client_settings_history` under the key `price`
  (`{"amount": <agorot>}`); both as a first version from 2000-01-01, then drops the two columns. It
  stops if a student with a special rate has no client profile. Run it before `setup-sql.js`.
- `0011_copay_only_policy.sql` - the HMO non-attendance billing policy value `hmo_coverage` becomes
  `copay_only` in every stored version (a no-show of a covered student pays only the copay, and
  nothing is claimed from the fund).
- `0012_participant_charge_waiver.sql` - the waiver ("ביטול גבייה") becomes the columns
  `charge_waived_at`, `charge_waiver_reason` and `charge_waived_by` on `lesson_participants`; each
  participant's latest row in `grace_cancellation_requests` is copied into them, and that table is
  dropped (both skipped when the table does not exist).
- `0013_hmo_track_price_history.sql` - the HMO track amounts move into `hmo_track_price_history`
  (a version from 2000-01-01 with today's amounts) and the track columns are dropped. An
  authorization amount equal to its track's becomes empty, so it follows the track from now on; one
  that differs stays its own.
- `0014_insurance_submissions.sql` - the HMO pipeline's `insurance_submissions` (one active row per
  submitted participant; a mistaken mark is voided) receives every submitted claim batch item, the
  latest per participant; `ledger_transactions.service_month` (first day of the month) is filled for
  HMO payments recorded against a batch; `hmo_providers.requires_authorization_reference` is added.
  The batch tables stay until their code is removed.
- `0015_remove_claim_batches.sql` - the claim batches are removed: submitted batch items that 0014 did
  not carry over become `insurance_submissions` (an active one is never replaced); the `claim_batch`
  locks are deleted and the lock tables accept only `manual_compliance_lock`; corrections blocked by a
  paid claim and their `blocked_by_paid_claim` column, and the claim dashboard tasks, are deleted;
  `hmo_invoice_batch_items`, `hmo_invoice_batches` and `claim_batches` are dropped. Run it before
  `setup-sql.js`, which re-creates the lesson RPCs without the `claim_batch` checks.
- `0016_hmo_rejections.sql` - a partly paid HMO month: `insurance_submissions` keeps a fund's
  rejection on the row (`rejected_at`, `rejected_by`, `rejection_reason`, the client's charge
  `client_charge`, and how it ended: `resolution` 'resubmitted' or 'closed', with who, when and a
  note); the active-row unique index also excludes rejected rows; `hmo_month_closures` holds a fund's
  month closed with a gap. Run it before `setup-sql.js`, which adds the closures' active index, RLS,
  grants and the RPC `resubmit_insurance_submission`.
- `0017_history_log.sql` - `money_change_history` becomes `history_log`, the general entity history:
  `source_table`/`source_id` become `entity_table`/`entity_id`; the three typed foreign keys become
  `related_ids` (filled from each row's own values); `changed_by_system` and `request_id` are added,
  and "who changed" becomes mandatory (`changed_by` or `changed_by_system`, exactly one; rows that
  recorded no user get 'unrecorded'). The old triggers and `record_money_change` are dropped. Run it
  before `setup-sql.js`, which creates `record_history` and the triggers, now also on `lesson_instances`.
- `0018_history_scope_and_log_protection.sql` - drops `lesson_templates.supersedes_template_id` (never
  written or read; a template's earlier states are now in `history_log`) and gives `audit_log` rows
  with a shorter expiry `created_at + 24 months`. Run it before `setup-sql.js`, which adds the history
  triggers on templates, session reports, the pay facts and `insurance_submissions`, makes `audit_log`
  and `history_log` append-only (`protect_log_rows`), and adds `purge_expired_audit_log()`.
- `0019_hmo_authorization_start_date.sql` - an HMO authorization without a start date gets the local day
  it was created on, and `hmo_authorizations.valid_from` becomes NOT NULL: without one, every earlier
  lesson of the student in the service took its slots.
- `0020_remove_legacy_billing.sql` - stage 7 S8, what the live billing engine replaced: the `lesson_charge`
  ledger rows and their reversals are deleted (money events stay); `direction` and `effective_at` become
  required and the old ledger columns (`commitment_id`, `transaction_type`, `usage_type`, `source_ref`,
  `posted_at`, `posted_at_migrated`) are dropped; `commitments`, `instance_locks`, `participant_locks`,
  `calendar_instance_corrections` and `dashboard_tasks` are dropped with the lock triggers; the lessons lose
  `is_closed`/`closed_*` and `metadata.workflow_state`, the participants `price_charged`, `pricing_breakdown`,
  `commitment_id` and `metadata.workflow.student_billing`/`hmo_claim`; the finance RPCs that wrote commitments
  and lesson charges and `get_student_remaining_balance` are dropped (it fails if one is still there), and
  `client_profiles.is_active` where 0008 left it. Run it before `setup-sql.js`, which adds the ledger owner
  trigger and the history trigger of `lesson_participants` without `commitment_id`.
- `0021_org_feature_registry.sql` - `invitation_expiry_seconds` is removed from `permission_registry` and from
  every org's permissions (no code read it), and the registry texts of `can_use_custom_logo_on_exports` no
  longer name the old product.
- `0022_remove_legacy_report_reupload.sql` - `can_reupload_legacy_reports` is removed from
  `permission_registry` and from every org's permissions, with the dead `students-legacy-import`
  endpoint that read it.
