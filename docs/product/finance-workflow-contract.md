# Finance Workflow Contract (Source-of-Truth Baseline)

Status: active baseline
Scope freeze date: 2026-04-19; rewritten for stage 7 (live billing) on 2026-12-16

## Objective
Freeze the cross-domain finance workflow contract so all AI agents implement from one authoritative behavior baseline before any feature edits.

## Bounded File Set (Authoritative Sources)
- `api/_shared/billing-calculation.js` (the live engine: prices, HMO slots, charges)
- `api/_shared/billing-facts.js` (the facts it reads, the wallet, the previews)
- `api/_shared/hmo-pipeline.js` (the HMO submission month)
- `api/_shared/BillingLedgerService.js` (money that moved: payments, manual entries, reversals)
- `api/calendar-attendance/index.js`
- `api/hmo-authorizations/index.js`
- `src/features/calendar/components/LessonInstanceDialog.jsx`

## The principle
Charges are computed live from the facts (the lessons, their participants and statuses, the dated
prices and policies, the authorizations and the submissions). Nothing about a lesson's charge is
written: the ledger holds only money that moved in the world (payments, manual adjustments, payments
received from a fund, and their reversals), and that is never changed. There is no lesson closure,
no period lock and no claim batch.

## Contract Details

### 1) Billing decision rules (current behavior)
Source: `api/_shared/billing-calculation.js` (`resolveParticipantCharge`, `assignHmoCoverage`)

- Billable participant statuses are resolved from finance policy and resolved statuses; a non-billable status is not counted. A lesson that has ended and was not marked counts as attended and is flagged `unmarked`.
- The service price is the version in force on the lesson's date (`service_price_history`); if there is none, the result is blocked: `missing_service_default_customer_charge_amount`.
- If participant has no `client_profile_id`, the result is blocked: `missing_client_profile_id`.
- One-time customer path (`!student_id`) charges the client the service price (or the client's personal price in force).
- A student without matching active coverage is charged the service price (or the personal price).
- Student coverage is resolved by `assignHmoCoverage` over every lesson of the authorization's student and service inside its dates.
- `covered`:
	- live covered pricing comes from the explicit authorization snapshot:
		- `covered_customer_charge_amount`
		- `covered_insurer_claim_amount`
	- the client is charged the covered customer amount (the copay); the fund's claim is the covered insurer amount (`hmo_claim_amount`); both follow the track's dated amounts unless the authorization has its own
- Billable non-attendance statuses (`no_show`, `cancelled_student`, `cancelled_clinic`) use org setting `hmo_non_attendance_billing_policy`, the version in force on the lesson's date (like `billing_consumption_policy`, a change applies from its effective date and never re-prices earlier lessons):
	- `student_private_rate` (default): if coverage is still active, charge the student the service list price and do not create an HMO receivable or consume HMO entitlement
	- `copay_only`: the student pays only the authorization's copay; nothing is claimed from the fund and no authorization slot is used (replaced `hmo_coverage` in stage 7, migration 0011)
- `post_coverage`:
	- applies only when a matching active in-range authorization has no remaining entitlement
	- `post_coverage_policy = service_default` charges the service list price on `student`
	- `post_coverage_policy = explicit_customer_charge` charges `post_coverage_customer_charge_amount` on `student`
	- `post_coverage_policy = manual_block` blocks billing with `authorization_exhausted_manual_block`
- `blocked`:
	- used for explicit coverage-data conflicts/failures such as `authorization_conflict`, `missing_authorization_pricing` (no copay or claim on the lesson date), `missing_post_coverage_amount` and `post_coverage_manual_block`
- `authorized_lessons` is enforced live: slots go first to lines already submitted to the fund against the authorization (`insurance_submissions`, a submitted line keeps its slot), then to lessons marked attended, then to past unmarked ones, each by date. A voided submission frees its slot.
- An authorization always has a start date (`valid_from`, required by the API and NOT NULL, migration 0019; owner decision 2026-12-22): only lessons from that date take its slots. Without it, lessons paid privately before the authorization was entered used up its quota, and its first lesson was charged as after the quota.
- no billing path may derive student copay from `service default - insurer amount`

### 2) Ledger rules (current behavior)
Source: `api/_shared/BillingLedgerService.js`

- The ledger is append-only and holds money that moved: `manual_payment` and `manual_adjustment` (credit or debit) on a client, `hmo_invoice_payment` on a fund (with `metadata.service_month`), and `reversal` rows. A payment may carry an idempotency key; the same key saves one row.
- Nothing writes a `lesson_charge` row. Rows written before stage 7 are not read and are removed by the S8 migration; they cannot be reversed through the generic reversal (`lesson_charge_reversal_must_use_calendar`).
- A wallet is the client's money events against the client's live charges (`computeClientWallets`).

### 3) Attendance coupling rules (current behavior)
Source: `api/calendar-attendance/index.js`

- Preview actions:
	- `preview-restore-to-scheduled`
	- `preview-participant-status-change`
- Preview payload includes projected impacts across:
	- participant status
	- lesson status
	- billing amount change
	- instructor earnings change
	- instructor attendance change
- The billing amounts of the preview are the live charge before and after the change (`projectParticipantCharge`), the same engine the wallet reads.
- Applying an attendance change writes only the participant and lesson rows (and the waiver fact). The charge and the pay follow live; the response lists the participants whose live charge is blocked or has no price (`billing_warnings`, from `loadLessonBillingWarnings`), and the lesson dialog shows them.
- Instructor earnings contract:
	- canonical rate source is `instructor_service_capabilities.base_rate`
	- preserved UI input may also exist at `instructor_service_capabilities.metadata.compensation_input`, but it is not the finance math source
	- payout always scales by lesson duration
	- `Services.payment_model = fixed_rate` pays once per lesson when any compensation-eligible participant triggers instructor compensation
	- `Services.payment_model = per_student` multiplies payout by the number of compensation-eligible participants
- There is no claim task: what to submit to a fund is the HMO pipeline month (section 6).

### 4) HMO authorization coupling rules (current behavior)
Source: `api/hmo-authorizations/index.js`

- Creating, updating or cancelling an authorization writes only the authorization: the charges of its lessons follow live.
- An authorization's lesson counts (consumed, reserved, available) come from the live charges (`summarizeAuthorizationUsage`): a covered lesson is consumed; a scheduled lesson that has not ended, inside the dates of exactly one matching active authorization, is reserved in date order up to the remaining slots.

### 5) Frontend preview consumption rules (current behavior)
Source: `src/features/calendar/components/LessonInstanceDialog.jsx`

- Frontend calls `calendar/attendance` preview actions via `openAttendancePreview(...)`.
- Preview impacts are grouped by type into UI domains:
	- billing: `billing_reversal`, `billing_charge`, `billing_update`, `billing_blocked`, `post_coverage_charge`
	- payroll: `instructor_earning_reversal`, `instructor_earning_add`, `instructor_earning_update`
	- attendance: `instructor_attendance_remove`, `instructor_attendance_update`, `instructor_attendance_add`
	- hmo: `hmo_split_detail`
	- workflow: all others
- Preview exposes explicit covered customer vs insurer split details from shared billing metadata, surfaces `post_coverage_charge` when entitlement is exhausted, and shows blocked billing reasons when preview cannot price the lesson.

### 6) HMO submission pipeline (current behavior)
Source: `api/_shared/hmo-pipeline.js`, `api/billing` (`view=hmo_month`, `mark_hmo_submitted`, `void_hmo_submission`, `record_hmo_payment`, `reject_hmo_submission`, `set_hmo_rejection_charge`, `resubmit_hmo_line`, `close_hmo_rejection`, `close_hmo_month`, `reopen_hmo_month`)

- A fund's month is computed live from the charges: each covered line is `unmarked`, an `exception` with its reason, `ready`, or `submitted` (with an anomaly only when a change after the submission harms the claim: its date, status, authorization or amount; owner decision 2026-12-22).
- A submitted line stays in the month of its lesson date at the submission, even when the lesson moves later; the line shows the new date and who moved it. That date is derived from the change history, not copied at submission (owner decision 2026-12-22).
- Marking lines submitted writes `insurance_submissions` rows for the ready lines only (recomputed on the server, one active row per participant); voiding a submission frees the line and its slot.
- A payment from a fund is a ledger credit on the fund with its service month; the month's payment status compares it with the submitted amount.
- A partly paid month (owner decisions 2026-12-16): a line the fund rejected keeps its submission row with the rejection. It leaves the expected amount and frees its slot; the client pays the copay for it, or the regular price when the office chose a full charge. It is submitted again (only if it could be submitted now, against the authorization that covers the lesson today, so a quota the fund raised or a replacing authorization opens it; the quota is checked again under the lock) or closed, and stays in the history. A rejection is never voided.
- What a fund owes for a past month is computed live from the facts, like the current month; the claimed amount is not stored on the submission and the screen caches nothing (owner decision 2026-12-17: a stored or cached amount cannot know for sure that no fact behind it changed). The open months before this one are listed per fund, loaded on every entry with visible progress.
- A month paid less than submitted is closed with its gap and a reason (`hmo_month_closures`) only when no rejected line of the month is open; the closure changes no client charge and can be reopened.

## Explicit Non-Goals
- No full generic `tracks/authorizations` migration outside the HMO domain.
- No automatic resolution of overlapping active authorizations.
- No fallback copay derivation from service price minus insurer amount.

## Verification Command Set
Use these checks to verify this contract remains mapped to code before finance edits:

1. Confirm the anchor functions still exist: `resolveParticipantCharge`, `assignHmoCoverage`, `computeLiveCharges`, `projectParticipantCharge`, `summarizeAuthorizationUsage`, `buildHmoMonth`, `buildParticipantStatusPreview`, `openAttendancePreview`.
2. Confirm nothing writes `lesson_charge` rows: `git grep -n "'lesson_charge'" -- api` finds only readers and the reversal guard.
3. Run `npm run test:finance-calendar` and the tester scenarios `client-wallet`, `charge-waiver` and `hmo-claiming`.

## Rollback Note
This artifact is documentation-only. Rollback is to remove or replace this contract file if future code-level discovery shows a mismatch.

## Implementation Guidance For AI Agents
- Treat this file as read-only baseline until Step 2 acceptance criteria are committed.
- Any agent proposing behavior that conflicts with this contract must raise a change request first (do not silently alter behavior assumptions).
