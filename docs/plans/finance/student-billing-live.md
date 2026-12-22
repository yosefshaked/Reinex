# Student billing: live charges, one wallet, HMO pipeline (stage 7)

## Resume here
- **Stage:** S0 to S6 are done (S5 on 2026-12-13, S6 on 2026-12-16). The plan was written on 2026-12-07 after the owner's decisions below.
- **Next subtask:** S7f, the entity history (`history_log`): the tracked list, the lesson history tab and the `audit_log` rules done on 2026-12-22; open: removing the audit states (waits for the owner's client-details decision, tied to the erasure flow: issue #91); then S8, cleanup and documents. S7 is done: S7e (the anomaly from the change history, who and when) on 2026-12-20. Done on 2026-12-17: the funds screen of the approved mockups (the funds rail with progress, the four steps, the next step, the filters, rejecting a line, submitting it again or closing it, closing a month with its gap and reopening it) and "open previous months" (computed live on every entry, never cached, with real progress; owner decision 2026-12-17).
- **Migrations** run by hand on the shared database before `setup-sql.js`, as every migration. 0007 to 0016 have run on the local tester database and on the isolated stack; 0017 on the local tester database.
- **Failing tests:** none. `npm run test:billing-scale` passes on a local stack since the S6 screens (2026-12-13); it needs a database, so it stays out of `test:finance-calendar`.
- **Integration tests on a local stack:** `npm run test:billing-scale`, `npm run test:client-status-integration`, `npm run test:dated-billing-integration`, `npm run test:history-log-integration`, `npm run test:charge-waiver-integration`, `npm run test:hmo-track-prices-integration` and `npm run test:billing-facts-integration`.
- **Blockers:** none.
- **Branch:** `feat/stage7-student-billing` (PR #85 to `staging`). It came from `origin/staging` at `4b08590` and becomes one large PR to `staging`, with one commit per subtask.

## Why
Finance and students must behave correctly and predictably at every edge before any new feature is added. The stage 7 research found these problems.

**Proven by running them,** on an isolated local Supabase stack with Kong's regular URL limit:
- **Saving the billing policy in Financials rewrites past months.** Saving runs `resync_billing_policy_participants`, which re-prices every marked participant with today's policy. In the test, no-shows from September to November were charged ₪150 each after a policy change made today.
- **The resync fails completely at about 250 marked participants in an org.** It sends every participant id in the request URL, and the server answers 400 "URI too long". The cap of 2,000 is never reached.
- **A student's billing page returns 500 at about 250 lessons.** The student's participant ids are sent in the URL.
- **A lesson on 1.12 at 00:30 Israel time disappears from both November and December** in the student billing page. The filter cuts the day in UTC.

**Read in the code:**
- **Suspension marks every future lesson `cancelled_student`.** An org that charges late cancellations charges the suspended student for all of them.
  - A suspension from a future date makes the student inactive at once, and the date is not stored.
  - The suspension is made of two separate calls, so it is not atomic.
  - Week generation brings a suspended student back (#58).
- **The waiver ("ביטול גבייה") does not stop the student charge** (#57).
- **A past unmarked lesson does not count against an HMO authorization,** so later lessons can be covered beyond the authorized number.
- **The service price is not dated.** Re-marking an old lesson charges today's price.
- **The Financials overview loads only the 200 most recent students** and computes them one by one.
- **Three places decide whether a participant is charged, by different rules:** the ledger, lesson closure and the lesson dialog. The decision is also copied into `metadata.workflow.student_billing`.
- **Generating lessons for past dates** gives no warning.
- **Changing a student's status is not written to any history.**

## Decisions (owner, 2026-12-02 to 2026-12-07)
The decisions were made with two outside reviews: Codex through the CLI, and Gemini, with the owner relaying. Both reviewed rounds 1 to 3 of a design brief, with their answers kept in the session.

1. **The principle, for billing and payroll alike.** Charges and pay are computed live from facts. Money that moved in the world is never changed. There is no period lock and no month closing.
2. **The money is the truth.** Each customer has one shekel wallet. There are no punch cards or units.
   - The balance is payments − refunds ± manual adjustments − live lesson charges.
   - "≈ X lessons left" is a possible later display, not part of the MVP.
   - The wallet belongs to the client profile (`org_id`, `client_profile_id`). Every student has one, so a one-time customer who paid in advance and later became a student keeps the same balance, and the student page and the client page show the same number.
3. **A past unmarked lesson counts as attended,** as in payroll (PD14). It is inside the balance, highlighted as "₪X from lessons not marked", with the list of those lessons and a jump to each date.
4. **The price of a lesson** is the customer's own price on the lesson date when there is one; otherwise it is the service price on that date. Both are dated.
   - A lesson covered by an HMO authorization charges the copay. The personal price applies only to a private lesson: no authorization, or after the quota is used up (decided 2026-12-08). Personal prices stay, because pay rates, authorizations and reports are keyed by service.
   - The lesson line shows where its amount came from with a small tag (fund, personal or price list); hovering explains it, for example that the personal price ₪100 applies to private lessons.
   - The field keeps the short label "מחיר אישי". When the student has an HMO authorization, one line under the field says what it means for them, for example: "בשיעורים בכיסוי כללית התלמיד משלם ₪30 השתתפות עצמית. המחיר האישי חל כשאין כיסוי." Without an authorization, nothing extra is shown.
5. **The billing policies are dated.** A change applies from its effective date. Nothing re-prices the past, and nothing runs a resync. The two settings screens save through one path.
6. **A correction changes the live charge.** The money returns to the wallet or leaves it, and is shown as an explained line built from the change history.
   - A lesson line has "לא לחייב על השיעור" in the wallet, which asks one question, "השיעור התקיים?" (decided 2026-12-08). No: the user picks the status and the participant is corrected, so pay and HMO follow. Yes: a waiver with a reason, which leaves pay and HMO unchanged. No reversal row is written.
   - A payment line keeps "cancel payment": a linked reversal row, protected against a second cancellation.
7. **A charge that is not a lesson** stays a manual adjustment.
8. **Lesson closure is removed** (`is_closed` and its reasons). The only lock that remains is a submitted HMO claim, and even that does not block editing (see 10).
9. **Generating lessons for past dates is allowed,** with a clear warning that the range includes past dates.
10. **HMO submission is a pipeline,** per student and per date. It is computed live, and nothing is locked.
    - Marking a line "submitted" stores that fact, its date and the authorization it was submitted against, linked to the lesson participant. The authorization is stored because it is a fact of the submission and cannot be derived later; everything else is read from the lesson, not copied.
    - A participant changed after its submission shows as an anomaly.
    - The amount received is entered per provider and month, not per line, in the MVP. A broad mismatch between received and expected is visible, and you can drill into it.
    - Only lessons marked attended are included. Unmarked ones are listed prominently with a way to mark them (owner chose option 1).
    - A no-show or a cancellation is never submitted to the fund and never takes a slot (decided 2026-12-08). The option `hmo_non_attendance_billing_policy = hmo_coverage` ("לפי פיצול גורם מממן") is replaced by `copay_only`: the student pays only the copay and nothing is claimed. `student_private_rate` stays the default. Every reader of the setting (Settings, Financials, the lesson dialog, coverage) moves together.
    - Coverage order: lessons marked attended take the authorization's slots before unmarked ones, and a submitted line keeps its slot.
    - The treatment code is not stored. The office finds it in the fund's form. Clalit needs the service provider, which is the instructor, so the screen shows the instructor's name.
    - Funds in the MVP: Clalit and Meuhedet. Maccabi is not included, but adding it must need no schema change.
    - Views: a month view, grouped by student, by date or by weekday.
    - Stages of a line: waiting for marking → exception → ready → submitted and waiting (the reminder after 60 days waits for notifications, issue #88).
    - Payment status is shown per provider and service month: paid in full, partly paid or not paid. A monthly amount cannot say which line it paid.
    - **Exception reasons, computed live:**
      - the authorization is not valid on the date, for example the fund's waiting period;
      - the quota is used up;
      - the authorization has expired;
      - the authorization number is missing (Meuhedet requires it);
      - the identity number is missing.
11. **Suspension removes the student from lessons from its date** (decided 2026-11-17; the template part changed on 2026-12-08). It does not mark them `cancelled_student`.
    - The student stays in the recurring templates, so the group they return to is kept. Lesson generation skips every student who is not active on the lesson date, including through the old `lesson_templates.student_id` fallback.
    - Lessons already generated after the date lose the student.
    - The template shows a temporarily suspended student in a muted style with the return date when one is set, so the office does not give the slot away by mistake. A student who is inactive with no return date is hidden, with an option to show them.
    - A lesson left with no participants is deleted.
    - It never touches a marked lesson, a documented lesson, or any lesson before the date.
    - Reactivation returns the student to the recurring lessons only from its date. Nothing in the templates has to change.
    - The tests cover the whole flow and fail on any deviation.
12. **A student's status is dated.** It lives in a new table, `client_settings_history`, which is meant to grow to other per-client dated settings, such as a customer price.
    - `client_profiles.is_active` is removed. "Active today" comes from a database view over the history, so nothing needs to run on the suspension date.
    - A profile that is inactive today gets an opening "inactive" row, noted as carried over from the old column, with no invented suspension date.
    - Every reader and writer of `is_active` moves to the view or the history before the column is removed.
13. **Change history for the money sources of truth.** A database trigger writes it in the same transaction as the change: participant status, the waiver, HMO authorizations and the student's status. `audit_log` is a user-action log, written best-effort and with retention categories, so it is not used for this.
    - Each history row has a foreign key to its source row.
14. **Unbounded id lists move to RPC** (a POST body) instead of URL filters or chunking. This replaces the planned `selectInChunks` sweep for the paths touched here.
15. **`"SettingsHistory"` gets real foreign keys,** as a dedicated commit in this PR.
    - `created_by` → `auth.users` with `ON DELETE SET NULL`.
    - `employee_id` → `"Employees"`, after the all-zero "whole org" value becomes `NULL` and the unique index becomes `NULLS NOT DISTINCT`. Prod runs Postgres 17.6.
16. **There is no production billing data,** so nothing old has to be migrated or kept.

## Database changes
This is the starting list. Each item is checked against every reader before it is removed, as in the payroll plan.

**Added:**
- `client_settings_history`: client profile (FK), key, effective date, value, notes, `created_by` (FK `auth.users`). It holds the student status and the customer price.
- A view of each client's status today, which replaces `client_profiles.is_active`.
- A dated service price: the table `service_price_history` (decided in S3).
- The billing policies become dated keys in `"SettingsHistory"`: `billing_consumption_policy` and `hmo_non_attendance_billing_policy`.
- One waiver fact on the participant, read by pay, billing and HMO.
- A change-history table written by triggers (decision 13).
- `insurance_submissions`: the participant (FK), the HMO authorization (FK), the submission date and `created_by`. A resubmission is a new row. It is added in S7 with the HMO pipeline that writes it and replaces `hmo_invoice_batch_items`, which S7 removes with the batch tables and all their code (owner decision 2026-12-13: no support for the old shape in the code; the S7 migration copies each submitted item, not draft and not cancelled, as a row of participant, authorization, submission date and submitter); until then the engine reads those items, through one function.
- A `service_month` column on `ledger_transactions`: the month of lessons a payment from an HMO pays for. It is required for an HMO payment and empty otherwise. It stores the first day of the month, enforced by a check constraint; the user picks only a month and a year and never sees the day. `effective_at` keeps the date the money arrived. Money received from an HMO already lands in this table today, as a credit on the provider's `hmo_provider` ledger account (the `record_hmo_claim_payment` action), so no new table is added.
- RPC functions for the student billing page, the Financials overview and the HMO pipeline, each added to the function privilege matrix.

**Removed.** Owner decision 2026-12-13: an old path is removed in the same stage that lands its replacement, with no compatibility layer in the code. Its data moves by a migration when that migration is simple; only when it would be complex is the data dropped. Old backups are not converted (a backup of an older format is refused: `BACKUP_FORMAT_VERSION` 3.0 for stage 7, 3.1 since the claim batches were removed). S8 only removes what an earlier stage could not:
- the `lesson_charge` rows in `ledger_transactions` and the `reversal` rows whose original row is a lesson charge (a reversal of a payment stays), including the claim charges on `hmo_provider` accounts (payments received from an HMO stay);
- the legacy ledger columns `commitment_id`, `transaction_type`, `usage_type`, `source_ref`, `posted_at` (always a copy of `effective_at`; sorting moves to `effective_at` and `created_at`) and `posted_at_migrated`, together with the code that writes them;
- the `commitments` table;
- `lesson_participants.price_charged`, `pricing_breakdown` and `commitment_id`;
- `lesson_instances.is_closed`, `closed_reason`, `closed_by` and `closed_at`, the lesson-closure maintenance and the closure reasons in the UI;
- `metadata.workflow.student_billing` and `hmo_claim`. `instructor_compensation` stays: checked 2026-12-13, pay reads it (`shouldParticipantTriggerInstructorCompensation`), because it holds the pay choice a person made for an absence, a fact no other column records;
- ~~`grace_cancellation_requests`~~, replaced by the waiver fact: dropped in S5 (migration 0012), with the old backup conversions;
- `hmo_invoice_batches` and `hmo_invoice_batch_items`;
- `claim_batches` (see #43 and #44);
- the `dashboard_tasks` table: nothing has created a task since the claim batches went, and the dashboard with its endpoint was removed on 2026-12-20 (owner decision: the calendar is the home page);
- `resyncBillingPolicyParticipants` and its endpoint action;
- the old-ledger readers and writers nothing calls (found 2026-12-22): `get_student_remaining_balance`, `batch_sync_lesson_ledger_entries`, `src/features/finance/utils/ledgerPresentation.js`, and `buildLiveCommitmentLessonCounts` with `resolveEntitlementUsageDelta` (`api/_shared/commitment-behavior.js`);
- `client_profiles.is_active`;
- the lesson locks (`participant_locks`, `instance_locks`, their triggers) and the correction flow (`calendar_instance_corrections`, `api/calendar-corrections`, `LockedCorrectionPanel`) (owner decision 2026-12-16, "Open questions").

**Kept:**
- `ledger_transactions`, for money events only: payments, refunds, voids and manual adjustments, plus payments received from an HMO on the provider's `hmo_provider` ledger account.
- Until S8, `participant_locks` and `instance_locks` for `manual_compliance_lock` only (the `claim_batch` source was removed in S7), with the correction flow; nothing in the product creates a lock. S8 removes both ("Removed").

## Stages
Each subtask is one commit, and the tests run before the next one starts.

### S0: tests that fail on today's code
- [x] S0.1 Node tests that state the rules, each failing today because the module does not exist yet. The engine follows the payroll shape: pure functions in `api/_shared/billing-calculation.js`, fed by loaders that read through RPC or paged queries, never URL id lists.
  - `tests/billing-calculation.test.js`: the price and policy on the lesson date, a policy change that does not re-price the past, the waiver, unmarked as attended and its flag, the personal price against the copay, a no-show under `student_private_rate` and `copay_only`, what is claimable, the slot order (an unmarked lesson takes a slot, marked lessons first, no slot for a no-show, a submitted line keeps its slot), the local month of a lesson at 00:30 on the 1st, the wallet sum, and a cancelled payment cancelled twice.
  - `tests/client-status.test.js` (`api/_shared/client-status.js`): the status on a date, the owner's Monday example, a future suspension, the template display (suspended with a return date, inactive), generation skipping, and the opening row for a profile inactive today.
- [x] S0.2 `tests/integration/billing-scale.test.js` (`npm run test:billing-scale`), on a local stack at the regular URL limit. Today it fails both ways: the billing page of a student with 300 lessons returns 500 "URI too long", and the overview lists 200 of 250 students. The policy-save case is not kept as a regression test, because S3 removes the resync that failed.
- [ ] Still to write with the stage that builds the code: concurrent submissions on the last slot (S5, against the database), the client-profile wallet across a one-time customer who becomes a student (S6), two partial HMO payments for one month (S7), and the suspension RPC (S2: done, `tests/integration/client-status.test.js` and the tester scenario `student-suspension`).

### S1: foreign keys on `"SettingsHistory"` (dedicated commit)
- [x] Migration 0007 and the snapshot: `created_by` → `auth.users` (`ON DELETE SET NULL`) and `employee_id` → `"Employees"` (no action on delete, as `RateHistory`; the migration stops if a version names a missing employee); the all-zero value → `NULL`; the index is now `settings_history_version_uidx`, `NULLS NOT DISTINCT`.
- [x] `api/_shared/dated-settings.js` works with `NULL`; the local export maps the old all-zero value to `NULL`; a backup restore turns it into `NULL` and restores `SettingsHistory` after `Employees`; the tests are updated.
- [x] The org-purge manifest already deletes `SettingsHistory` (9.4) before `Employees`.
- [x] Proven on the isolated stack: the migration twice, the snapshot twice, a duplicate organisation version refused, and the real save, replace and cancel through PostgREST with a `NULL` employee.

### S2: student status by date and suspension
- [x] `client_settings_history`, with its FKs, RLS and the purge manifest (v1.3, step 12.4). Backups list every table with `org_id`, so no backup list changes.
- [x] The `client_status_today` view and the opening rows for profiles inactive in the old column (migration 0008, which then drops `client_profiles.is_active`). The roster RPC, search, check-id, link search, maintenance export and import, bulk create, imports, waiting-list matches and erasure read and write through it. The roster list is compared for an active client, a client suspended today and a suspension ahead in the integration test.
- [x] One atomic RPC, `set_client_profile_status`: the dated status (with an optional return date); removes the student from scheduled, undocumented lessons in the range and deletes a lesson left empty; the templates are not changed. A return is "active from the date onward": it removes a suspension scheduled ahead and adds the student back to the scheduled lessons of their templates.
- [x] `calendar-generate` skips a client who is not active on the lesson date, also through the `lesson_templates.student_id` fallback, and reports `skipped_inactive_students`.
- [x] Templates: a temporarily suspended student is shown muted with the return date; an inactive student is hidden, with "הצג N תלמידים לא פעילים".
- [x] A warning in the generate dialog when the range starts in the past, and the skipped count in its result.
- [x] Tests: `tests/client-status.test.js` and `tests/student-status.test.js` (in `test:finance-calendar`); `tests/integration/client-status.test.js` with the owner's example moved into 2027 (suspended Sunday 31.1, back Tuesday 2.3, Mondays: last lesson 25.1, first back 8.3), a group template, a legacy template, a documented lesson, regeneration and the roster; the tester scenario `student-suspension` (schedule, cancel, suspend with a return date).

### S3: dated policies and prices
- [x] Billing policies as dated keys; one save path for Settings and Financials, with an effective date; the resync is removed. Migration 0009.
- [x] A dated service price, and a dated customer price in `client_settings_history`, with an effective-date prompt and a warning when the date is in the past. Migration 0010; the backup and the local export include both history tables, and a restore turns an older backup's columns into versions.
- [x] Tests: `tests/billing-policies.test.js`, `tests/dated-prices.test.js` and the lesson-date price case in `BillingLedgerService.test.js` (in `test:finance-calendar`); `tests/integration/dated-billing.test.js` (`npm run test:dated-billing-integration`). The tester scenarios that set a service price use `PUT /api/services`; a scenario for a policy and price change from a date is in S8.

### S4: change history
- [x] The history table and its triggers on the participant status, HMO authorizations and client status, with FKs to the source rows: `money_change_history`, written only by `record_money_change` (rule 80, "Money change history"). The waiver is not a column yet; its field joins the participant trigger in S5, where the waiver fact is added.
- [x] A test fails if a write path bypasses the history: `tests/money-change-history.test.js` checks each trigger and fails on an unclassified HMO authorization column; `tests/integration/money-change-history.test.js` writes through a direct update, the lesson-completion RPC, a delete, `set_client_profile_status` and the price helper, and checks a no-change write leaves nothing.

### S5: one live charge engine, run beside the ledger
- [x] The charge engine as pure functions, `api/_shared/billing-calculation.js`; `tests/billing-calculation.test.js` passes (30 tests: the S0 rules and the edges) and is in `test:finance-calendar`. The S0 fixtures were aligned with S3: the policies object is the real one, and the personal price is per client, as stored in `client_settings_history`.
- [x] `hmo_coverage` is replaced by `copay_only` in every reader (settings, Financials, the ledger, the preview) and in the stored versions (migration 0011).
- [x] The waiver fact on the participant (migration 0012, rule 80 "The waiver"), tracked by the money change history trigger. Pay: a waiver of a lesson that took place leaves the instructor's pay unchanged (rule 6); a waiver of a non-attendance stays an excused absence, which pays nothing (PD4, PD20). The ledger frees the student and keeps the fund side, and unchecking the waiver now removes it (before, the grace row stayed). Product call (PM, within the principles): the screen offers a waiver only on an absence, so a move to attended or scheduled removes it; the S7 wallet action "השיעור התקיים? כן" will set a waiver on an attended lesson through its own path. Proven on a real DB by `tests/integration/charge-waiver.test.js`; the `charge-waiver` tester scenario passes on the tester DB (2026-12-13).
- [x] A single function decides a participant's charge from the facts: the policy and price on the lesson date, the waiver, unmarked-as-attended, and HMO coverage in a fixed order (marked attended first, a submitted line keeps its slot).
- [x] It runs as an RPC per student, per org overview and per period, with no URL id lists: `billing_charge_facts` and `api/_shared/billing-facts.js` (rule 80, "Loading the live charges"). It is per client profile rather than per student, because the wallet is keyed by the client profile. Proven on a real DB by `tests/integration/billing-facts.test.js` (a client, the organisation, a period; the HMO slots counted over lessons before the period; a submitted line keeps its slot).
- [x] The HMO track copay, claim and post-coverage amounts are dated (owner decision 2026-12-10, "Open questions"): the track price on the lesson date unless the authorization has its own amount. Migration 0013, `api/_shared/hmo-track-prices.js`, rule 80. The owner's case is proven on a real DB by `tests/integration/hmo-track-prices.test.js` (December keeps ₪45 / ₪50, January takes ₪35 / ₪155, an own copay stays and is listed). The track form saves from a date with its history; the authorization form leaves the amounts empty to follow the track, with the track amount as the hint. `hmo-claiming` checks that a new authorization follows its track and that a future track price lists none it does not reach; it passes on the tester DB (2026-12-13), and both forms were checked in the browser.
  - An authorization amount equal to its track's amount when the change ships becomes "follows the track"; one that differs stays its own. **Why:** the owner's case (2026-12-10): from 1.1.2027 every lesson costs ₪35 copay and ₪155 from the HMO, with 40 lessons already in the calendar; open authorizations must follow, and an amount set on purpose must not.
  - Saving a track price from a date lists the open authorizations with their own amount, which the new price does not reach.
  - A lesson already submitted to the HMO keeps its submitted amount; the difference shows as an anomaly (S7).
- [x] A submitted line keeps its slot (proven by `tests/integration/billing-facts.test.js`): in S5 and S6 the engine reads the submissions from `hmo_invoice_batch_items` (a non-draft, non-cancelled item holds the participant, the authorization and the date), because that is where the current submit action records them. **Changed 2026-12-10 (one fact in one place):** `insurance_submissions` is created in S7 together with its writer, the HMO pipeline; creating it in S5 would leave it empty or need a double write, and would break the S5.7 comparison against today's claims. Owner, 2026-12-13: accepted, on the condition that S7 removes the old batch tables and their code entirely; the submitted items move by the S7 migration. Concurrent submissions on the last slot are serialised in the S7 RPC.
- [x] A comparison against today's ledger on the QA data; every difference is explained before S6. Run 2026-12-13 on the local tester database (one org, 357 participants, 206 ledger charge and reversal rows) with a one-off read-only script: for each participant, the ledger's net per side (student, fund) against `computeLiveCharges`. 241 participants agree on both sides; 116 differ, all explained:
  - 114 past lessons nobody marked: the engine charges them at the service price as attended and flags them `unmarked` (rule 1, PD14); the ledger charges a lesson only once it is marked. Intended.
  - 2 HMO lessons marked attended, covered by an authorization with free slots: the engine claims ₪100 from the fund; the ledger has no row. The ledger's own read-only check (`inspectHmoClaimReadiness`) expects that claim too (`desired_hmo_entry: ok`, `primary_reason: receivable_rows`): the lessons were never synced after they were marked (an old `hmo-claiming` run). The stored ledger went stale; the live engine cannot.
  - No participant has a ledger charge the engine does not know.
  The QA data is narrow (one service price, a fully-paid HMO track, no personal prices, policy changes or waivers); those rules are proven by the integration tests on a real database (`billing-facts`, `dated-billing`, `charge-waiver`, `hmo-track-prices`).

### S6: switch billing to the wallet
- **Mockup first (2026-12-13).** An expert review of the owner's UI history found the S6 screens need an approved mockup before they are built, as payroll's did: the layout changes from four summary cards and separate ledger sections to one wallet statement, and the owner has rejected a screen made of approved features before. The S6 and S7 mockups go to the owner in one review. The work with no screen goes ahead meanwhile.
- **Mockup approved (owner, 2026-12-13)** with these changes: the Finance tab is "חיובי לקוחות" (clients include students); its total is "יתרות לגבייה" and says how much of it comes from unmarked lessons, which it includes; the student page and the client page share one wallet component; the product's Hebrew avoids gendered forms ("היעדרות", not "לא הגיעה"). The co-payment comes from the HMO track and can be ₪0 (for example, Clalit charges one and Meuhedet pays in full by commitment), which the engine already supports. "לא לחייב על השיעור" asks only what happened, "היעדרות" or "ביטול מראש", with a required reason; this replaces the "השיעור התקיים?" question of decision 6, so a lesson that took place is not waived from the wallet. Mockup: the "Reinex — Wallet and HMO pipeline mockups" canvas.
- [x] The wallet on the server: `billing_charge_facts` also returns the clients' money events, and `computeClientWallets` (rule 80, "Loading the live charges") gives one balance per client profile against the live charges of all time. Proven by `tests/billing-facts.test.js` and `tests/integration/billing-facts.test.js` (a payment, a cancelled payment and an adjustment; the old lesson charge rows are ignored).
- **Order of removal (PM, 2026-12-13):** S6 stops writing the student-side `lesson_charge` rows. The fund-side claim rows on `hmo_provider` accounts stay until S7, because every `hmo_invoice_batch_items` line points to one (`ledger_transaction_id` is NOT NULL) and the claims tab runs on them until the S7 pipeline replaces it; S7 removes them with the batches.
- [x] Student and client billing pages: the live wallet balance, the "₪X from lessons not marked" highlight with its drill-down, and an explained line per correction. `api/billing` `view=wallet` and `view=clients` (rule 80); one component, `ClientWalletWorkspace`, on both pages; the Financials tab "חיובי לקוחות". Proven by `tests/client-wallet.test.js`, `tests/wallet-statement.test.js`, `npm run test:billing-scale` (both cases pass on 2026-12-13) and the tester scenario `client-wallet`.
- [x] Payments, refunds, voids and manual adjustments stay in `ledger_transactions`, protected against duplicates (2026-12-16): the wallet form sends one idempotency key per confirmed entry and the unique index `ledger_transactions_idempotency_uidx` refuses a second row with it, so a double click or a retry returns the row already saved; a reversal was already saved once per row. The wallet is keyed by the client profile. Proven by `api/_shared/BillingLedgerService.test.js` (a repeated key and two racing requests) and the tester scenario `client-wallet` (the same payment sent twice counts once).
- [x] A lesson line's "לא לחייב על השיעור" marks an absence or an advance cancellation with a reason (the waiver, through the calendar attendance route, so its side effects run). A payment line's "ביטול התשלום" writes a linked reversal and the line stays, marked cancelled. Proven by the tester scenario `client-wallet`.
- [x] Lesson closure is removed (2026-12-13): nothing evaluates or stores it, the closure re-sync admin tool is gone, the calendar drops its "חיוב פתוח", "תביעת גורם מממן" and "בדיקת סגירה" actions, and a settled lesson stays editable. The columns are dropped by the S8 migration. Proven by the tester scenario `client-wallet` (the settled lesson still offers "סימון כנוכח/ת") and `tests/lesson-dialog-model.test.js`. The lesson dialog's charge line already comes from the server preview.
- [x] Writing the client-side `lesson_charge` rows and the `metadata.workflow` billing decisions (`student_billing`, `hmo_claim`) stops (2026-12-16); `instructor_compensation` is the pay choice and stays. The calendar sync keeps only the fund's claim rows until S7; client rows written before stay, unread, for the S8 migration. The lesson dialog's charge line (`billing_charge` / `billing_reversal` / `billing_update`) is the live charge before and after the change. Proven by `api/_shared/BillingLedgerService.test.js`, `tests/finance-calendar-workflows.test.js`, `tests/billing-facts.test.js` and the tester scenario `charge-waiver` (it reads the wallet balance).
- [x] The previews read only the live engine (2026-12-16): the lesson dialog's charge, HMO split, post-coverage price and "needs attention" lines, and a correction's charge difference (the live charge of the corrected lesson minus the live charge of the stored lesson and the adjustments of earlier corrections; it had read client ledger rows, which are no longer written). `buildBillingDecision`, `buildDirectClientBillingDecision` and the commitment stubs are removed. Proven by `tests/billing-facts.test.js` (`projectLessonCharges`) and the tester scenario `client-wallet` (the dialog and correction previews of a charged lesson).
- [x] A waived absence asks no instructor pay choice, in the calendar's absence form and in "לא לחייב": it pays nothing (payroll PD4, PD20), so the choice had no effect. Proven by `tests/lesson-dialog-model.test.js`.

### S7: the HMO pipeline (after the mockup is approved)
- [x] A mockup of the month view: grouped by student, date or weekday; the stages; exceptions with their reasons; the unmarked list; the instructor's name for Clalit (approved with the S6 screens, 2026-12-13; artboards "HmoMonth" and "HmoReceived").
- [x] The data (2026-12-16, `migrations/0014`): `insurance_submissions` (participant, authorization, submission date, submitter; a mistaken mark is voided, one active row per participant) receives the submitted batch items; the engine reads the submissions from it; `ledger_transactions.service_month`; `hmo_providers.requires_authorization_reference` for a fund that needs the authorization number (Meuhedet), so a new fund needs no schema change. Proven by `tests/integration/billing-facts.test.js` (a submitted line keeps its slot).
- [x] The API (2026-12-16): `view=hmo_month` (the stages, the exception reasons, the submitted lines with their anomaly, received against expected per service month) and the actions mark submitted (serialised by the RPC `mark_insurance_submissions`, only lines that are ready now), void a mark, record a fund payment with its service month. Proven by `tests/hmo-pipeline.test.js`, the integration test (two marks at once) and the tester workflow `api-hmo-pipeline-month`.
- [x] The screen (2026-12-16): Financials tab "גורמים מממנים" (`HmoPipelineWorkspace`, replacing the batch workspace and its provider ledger) per the approved mockups: the fund, the page's month as the service month, the four cards, grouping by student, date or weekday, the stage of each line with its reasons or what changed, the authorization number and slot, the instructor; mark the selected ready lines submitted, void a mark, export the ready and submitted lines to Excel, and "התקבל מ..." records the fund's payment for the month with a preview of paid in full, partly paid (the gap) or not paid. HMO setup has the fund's "חובה מספר אישור בהגשה". Proven by `tests/hmo-pipeline-view.test.js` and the `hmo-claiming` tester workflows `ui-pipeline-open` and `ui-pipeline-mark-and-pay` (2026-12-16).
- [x] A partly paid month, data and API (2026-12-16, owner decisions in "Open questions"): migration 0016 keeps a fund's rejection on the `insurance_submissions` row (the client's charge, copay or full, and how it ended, submitted again or closed) and adds `hmo_month_closures`; the engine gives a rejected line no slot and charges the client by its choice; the month has the stages `rejected` and `closed` and closes with a gap only when no rejected line is open; the API actions and the RPC `resubmit_insurance_submission` are in rule 80. Proven by `tests/hmo-pipeline.test.js`, `tests/integration/billing-facts.test.js` (two resubmits at once on the last slot, two closures at once) and the tester workflow `api-hmo-pipeline-rejection` (2026-12-16).
- [x] A partly paid month, the screen: mark a line rejected, the client's charge, submit again, close the line, close the month with a gap (2026-12-17, mockups approved). Proven by `tests/hmo-pipeline-view.test.js` and the `hmo-claiming` tester workflow `ui-pipeline-reject-resubmit`.
- [x] Submitting by hand on the fund's website (2026-12-17, owner request): each line shows the identity number, and a click on it or on the authorization number copies it. The header's "רישום תשלום" stays and turns primary when the payment is the next step; the next-step banner then has no button of its own. Proven by `tests/hmo-pipeline-view.test.js` and the `hmo-claiming` tester workflows `ui-pipeline-open` and `ui-pipeline-mark-and-pay`.
- [x] An anomaly appears when a participant changes after its submission (2026-12-20): the live facts say what is different, the change history (now `history_log`) says when and by whom, and adds a move to another lesson or student. Proven by `tests/hmo-pipeline.test.js`, `tests/hmo-pipeline-view.test.js`, `tests/integration/billing-facts.test.js` (the trigger records the change and the month reads it) and the `hmo-claiming` tester workflow `ui-anomaly-after-submission`.
- [x] The claim batches are removed (2026-12-16, `migrations/0015`), with all their code and UI and no compatibility path: the batch views and actions of `api/billing` and their `BillingLedgerService` methods; the fund's `lesson_charge` writes (the calendar sync and the authorization re-sync; after a lesson save the API returns `billing_warnings` from the live charge instead); the `claim_batch` locks and every edit block only they triggered (the lesson RPCs' `locked` outcome, the paid-claim correction block); the claim dashboard tasks; the system-admin "Admin Tools" page and the hidden UAT tools, which served only the batches. The migration first copies the submitted batch items into `insurance_submissions`, then drops `hmo_invoice_batches`, `hmo_invoice_batch_items` and `claim_batches`; the backup format is 3.1. The fund's old `lesson_charge` rows stay for S8. Proven by `tests/finance-calendar-workflows.test.js` (a status change moves the live charge), `tests/billing-facts.test.js` (the lesson warnings), the integration tests `charge-waiver` and `hmo-track-prices` (now on the live charge) and the tester scenarios `hmo-claiming`, `client-wallet` and `charge-waiver`.

### S7f: the entity history, `history_log` (owner decisions 2026-12-22)
The owner approved a general entity history in place of `money_change_history`, a mandatory "who changed", and moving the lesson history out of `audit_log`, whose purpose is who did what for usage and terms-of-use review, with no student data. A half-built version is not shipped.
- [x] Migration 0017 and the snapshot: `history_log` with generic columns, `related_ids`, the mandatory actor (`changed_by` or `changed_by_system`) and `request_id`; `record_history` and the triggers, now also on lessons and on a participant joining and its reminder; the actor helper `api/_shared/history-actor.js` in every writer endpoint, restore, local import and the org purge (rule 30, "Who changed: history_log"). Proven by `tests/history-log.test.js`, `api/_shared/history-actor.test.js`, `tests/integration/history-log.test.js` (a tracked change without an actor fails) and the full tester run, 151/151 (2026-12-22).
- [x] The tracked list (owner decisions 2026-12-22, migration 0018): recurring templates, session reports (their edits after submission), the pay facts (`employee_attendance_records`, `finance_corrections`, `employee_leave_entries`, manual `employee_leave_balance_events`) and the in-place fields of `insurance_submissions`; not tracked, so nothing repeats: `hmo_month_closures` (a row per closure), a line's dated columns, rows rebuilt from a leave request. `lesson_templates.supersedes_template_id` was dropped. Proven by `tests/history-log.test.js` and `tests/integration/history-log.test.js` (11).
- [x] The lesson dialog's history tab reads `history_log` instead of `audit_log` (2026-12-22): one entry per changed row, notes and the creation's participants from the request id; new entries for a participant who left or moved and for "לא לחייב". Proven by `api/_shared/lesson-history.test.js` and the tester workflow `p3-history-tab` (the group lesson's attendance marks with who made them).
- [x] The HMO pipeline: "what was submitted" is derived from the history (the lesson's date at the submission, `hmo_moved_submissions`), so a submitted line stays in its month and shows what changed; an anomaly only for a change that harms the submission (date, amount, status, authorization). Done 2026-12-22.
- [x] `audit_log` rules (rule 90, "The audit log"; owner decisions 2026-12-22, toward reg. 10 of the data security regulations): both logs append-only, `audit_log` kept at least 24 months and purged by the nightly job, access to a student's or client's file, a document or an export recorded, a failed audit write tracked. Proven by `tests/integration/history-log.test.js`, `api/_shared/tenant-audit.test.js` and `tests/history-log.test.js`.
- [ ] Remove the before/after states from every `audit_log` writer and drop the two columns: waits for the owner's decision whether client details (client and guardian) get an entity history in `history_log`, because today their only record is those states.
- [x] The rest of the data security regulations is tracked in issue [#90](https://github.com/yosefshaked/Reinex/issues/90) (the owner asked that it not be missed).

### S8: cleanup and documents
- [ ] A migration that removes everything in "Removed", after every reader is gone.
- [ ] Docs:
  - [`docs/product/finance-workflow-contract.md`](../../product/finance-workflow-contract.md) and [`docs/project-rules/80-finance-billing-payroll.md`](../../project-rules/80-finance-billing-payroll.md), with the rules above;
  - [`docs/project-rules/40-students-and-clients.md`](../../project-rules/40-students-and-clients.md), for the status and suspension;
  - the app workflow tree.
- [ ] Tester scenarios, from start to end: unmarked lessons in the balance, a waiver, suspension and reactivation, a policy change from a date, the HMO pipeline, and generating lessons for past dates.

## Not in the MVP
- the "≈ X lessons" display;
- snapshots of a sent payment demand or of an accountant export;
- an invoice linked to an obligation rather than to a payment;
- debt aging and due dates;
- credit split by kind (refundable, goodwill, opening balance);
- an accountant sign-off on corrections;
- the received amount per HMO line;
- a reminder for a submitted month not paid 60 days after its submission (owner, 2026-12-20: there is no dashboard, and it returns with notifications, issue #88; until then "open previous months" marks such a fund in red);
- a submission file in a fund's own format (owner, 2026-12-17: Meuhedet may accept an uploaded file; Clalit is typed on its website); a printed submission form only if the office pushes back on working digitally;
- Maccabi.

## Open questions
- **Decided (owner, 2026-12-16): the lesson locks and the correction flow are removed in S8.** With the claim batches gone, the only lock source is `manual_compliance_lock`, nothing in the product creates one, and a live charge already follows any edit of the lesson.
- **Decided in S3 (owner, 2026-12-09):** the dated service price is a dedicated table, `service_price_history`; the customer price is the key `price` in `client_settings_history`.
- **Decided (owner, 2026-12-10): the HMO track amounts become dated, built in S5.** Today they are only defaults copied into an authorization when it is created, so a tariff change never reaches an open authorization. In S5 it follows the price model: the track price on the lesson date is the default (as the service price), and an amount set on the authorization itself overrides it (as the personal price). Existing authorizations keep the amounts copied into them, so no existing charge changes.

- **Decided (owner, 2026-12-16): a partly paid HMO month.**
  - A submitted line can be marked "rejected by the fund", with an optional reason; who and when are kept. It leaves the expected amount and frees its slot in the authorization.
  - A rejected line then either is "submitted again" once the problem is fixed (a new submission; it counts as expected again), or is closed without a claim (it really should not have been submitted, or there was a fine). It stays in the history.
  - The client keeps paying what they paid before the rejection (the copay) unless the office chooses "full charge" (the regular price) on the line.
  - No "no charge" on a rejected line (owner, 2026-12-16): the waiver stays for an absence or a cancellation only, and the calendar is the source of truth.
    - A lesson that took place and was submitted to the fund by mistake, when only the client should have been charged: the line goes through the rejection flow with "full charge" and is closed.
    - A submitted lesson the client did not attend: the calendar records the absence; the submitted line then shows as an anomaly, which the office voids or marks rejected. The instructor's pay follows the absence as recorded (an excused absence pays nothing; an unexcused one pays by the pay rules).
    - The calendar is never changed to clear a charge.
  - "Closing the month with a gap" records the amount and a reason, apart from the money received, changes no client charge, and stops the 60-day reminder for that month. It is offered only when no rejected line of the month is still open (neither submitted again nor closed), so it cannot be a shortcut around the rejections.

## Verification
- **After each subtask,** run the checks in the AGENTS.md table: `lint:sql`, `lint:upsert-conflicts`, `lint:api`, `lint:error-tracking:strict`, `lint`, `test:finance-calendar` and `build`.
- **The migrations** run on the local QA database, followed by the snapshot twice. On an empty database the snapshot runs twice. Both end with the same schema.
- **The isolated stack** runs the regression scripts at the regular URL limit.

## Progress log
- 2026-12-07: the plan was written. No code has changed yet.
- 2026-12-08: S1 done: `SettingsHistory` foreign keys, migration 0007.
- 2026-12-08: S0 written; the new Node tests fail on the missing modules, and `test:billing-scale` fails on the isolated stack with "URI too long" and 200 of 250 students.
- 2026-12-08: S2 done: the dated client status, migration 0008. The tester scenario passed against a Functions host of this checkout; the shared tester database got 0007, 0008 and the snapshot, and `client_profiles.is_active` was added back there only, so other local checkouts that still write it keep working.
- 2026-12-08: Codex reviewed the plan. Added: the payment-reversal distinction, the wallet keyed by client profile, the authorization on a submission (moved to S5), opening rows for inactive profiles, payment status per provider and month, and suspension that keeps the student in the template.
- 2026-12-10: S3 done: dated billing policies (migration 0009; the resync removed; a saved `hmo_coverage` policy was ignored before and is now read) and dated prices (migration 0010). Both migrations and the snapshot ran twice on the isolated stack; `test:dated-billing-integration` 5/5. The backup had failed for every org since S2, because `client_settings_history` was missing from its table list; fixed. The price after an authorization is used up no longer falls back to the track's amount today (`tests/hmo-post-coverage.test.js`).
- 2026-12-10: S4 done: `money_change_history` and its triggers (no migration: a new table and triggers only). A first draft made the trigger function SECURITY DEFINER to check the actor against `auth.users`; that broke a re-run of migration 0006, so the actor is stored without a foreign key instead. On the isolated stack: the snapshot twice, 0006 re-run, `test:money-history-integration` 4/4.
- 2026-12-22: S7f started: migration 0017 renames `money_change_history` to `history_log` with generic columns and a mandatory actor; lessons and a participant's joining and reminder are tracked; every writer endpoint, restore, local import and the purge pass the actor through `api/_shared/history-actor.js`. Integration 59/59, unit 941/0, full tester run 151/151.
- 2026-12-22: S7f, migration 0018: history for templates, session reports, the pay facts and submission lines; both logs append-only; audit_log kept 24 months and purged nightly; access to files, documents and exports recorded; failed audit writes tracked; issue #90 for the rest of the data security regulations. Integration 64/64, unit 951/0, full tester run 151/151.
- 2026-12-22: owner report from staging (a student with an authorization and slots left charged as after the quota). Reproduced on this branch for an authorization without a start date: every earlier lesson of the student in the service, paid privately, took its slots. Migration 0019 makes `valid_from` required (existing rows get their creation day; owner decision). Found with it: the calendar HMO badge and the generation warnings counted old ledger rows nothing writes, so the badge always showed the quota full; both now read the live engine (`calendar-hmo-coverage.js`) and `resolveLessonCoverageDecision` is removed. Also: a covered lesson with no copay or claim on its date was charged zero; it is now blocked (`missing_authorization_pricing`). The old-ledger code nothing calls is added to the S8 list.
- 2026-12-22: point 1 of the S7f review (actions that write in several steps): the key money actions were already single RPCs; the one real risk was the leave save (an edit deleted the days and usage unchecked and rebuilt them). Saving and cancelling a leave are now `save_employee_leave_entry` and `cancel_employee_leave_entry`, one transaction each (owner decision), proven by `tests/integration/leave-save.test.js`; the rule is in rule 30 "Rows that must agree: one transaction".
- 2026-12-22: the HMO derived submission. A submitted line stays in the month of its lesson date at the submission, derived from history_log by `hmo_moved_submissions` (nothing copied at submission), with the new date and who moved it; anomalies only for date, status, coverage or authorization, and amount (new `amount_changed`); `lesson_changed` is gone (a same-date move harms nothing). Proven by `tests/hmo-pipeline.test.js` and `tests/integration/billing-facts.test.js`.
