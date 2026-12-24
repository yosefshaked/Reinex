# Tests: rules and catalog

## When to read
- Adding, moving, merging or deleting a test file or a tester scenario.
- Finding which test proves a behaviour before a change ("Tests for every behaviour change" in [`../../AGENTS.md`](../../AGENTS.md)).

How to run tests and where they live: [`00-core-rules.md`](00-core-rules.md) "Finding and running tests".

## Rules
- **Every test has a reason.** A test proves a behaviour of code that runs in the product, a tool the repository runs, or a contract between two parts. A test of code nothing calls is deleted along with that code. **Why:** a test of dead code passes forever and proves nothing, and it hides that the live path has no test (issue #87 found the generation's HMO warning tested only through an old copy).
- **Deleting or merging a test** needs a written reason (in the commit), and the name of the test that still proves the behaviour, if the behaviour still exists.
- **A Node test or a scenario.**
  - A Node test (`node --test`) proves logic: a pure helper, a rule, a calculation, a contract checked against the schema snapshot or a registry.
  - An integration test (`tests/integration/`) proves what only the database does: an RPC, a trigger, RLS, a migration's effect, or work at real sizes.
  - A tester scenario (`tests/automatic-tester/scripts/`) proves a user flow from start to end through the real UI and endpoints.
  - A behaviour that is both logic and a user flow gets both.
- **Names.** A Node test is named after the module it proves (`billing-facts.test.js` for `billing-facts.js`), and sits next to it in `api/**` or `src/**`, or in `tests/`. When it proves one behaviour across modules, it is named after that behaviour (`finance-calendar-workflows.test.js`). Test titles are sentences about the behaviour, not function names alone.
- **Run lists** (`test:unit`, `test:finance-calendar`, `test:integration`) are described in [`00-core-rules.md`](00-core-rules.md) "Finding and running tests". `test:unit` picks up a new file by itself; a new finance test is added to `test:finance-calendar` in `package.json` by hand, and a new integration file to `INTEGRATION_FILES` in [`../../scripts/run-tests.js`](../../scripts/run-tests.js).
- **Tester data.** A full run (`runner.js --all`) starts from an empty test organisation (`setup.js --reset`; decision 2026-12-20). `--keep-data` keeps it. A single scenario runs on the data that is there, so a scenario creates its own records with run-unique names, dates far from other scenarios', or both, and ends or cancels what would change another scenario. For example, `charge-waiver` and `billing-from-dates` cancel their policy versions and end their template.
- **Integration test data.** An integration test creates its own orgs and users, and an `after` hook removes them through [`cleanup-test-orgs.js`](../../tests/integration/cleanup-test-orgs.js). Each org goes through the purge phases of `api/org-purge/`, and then its row is deleted. A cleanup that fails fails the test, so a run leaves nothing in the local database. **Why:** orgs left from earlier runs slowed the local backup until it hit its time limit, and the cleanup also runs the purge on real data.
- **This catalog stays current.** A new, renamed or deleted test file or scenario changes its row here in the same change; [`../../tests/tests-catalog.test.js`](../../tests/tests-catalog.test.js) fails when a tracked test file or scenario has no row, or a row names a file that is gone.

## Catalog
One row per test file or scenario: what it proves, and the rules document it belongs to.

### Core: dates, money, org isolation, schema ([`00`](00-core-rules.md), [`30`](30-backend-shared-helpers.md))
| Test | What it proves |
|---|---|
| [`api/_shared/local-time.test.js`](../../api/_shared/local-time.test.js) | Local days, months and times in the org's zone, across clock changes. |
| [`api/_shared/clock-change-rules.test.js`](../../api/_shared/clock-change-rules.test.js) | A lesson time skipped or repeated by a clock change, and its wording. |
| [`api/_shared/query-chunks.test.js`](../../api/_shared/query-chunks.test.js) | Id lists are split into chunks (`selectInChunks`). |
| [`api/_shared/history-actor.test.js`](../../api/_shared/history-actor.test.js) | The actor headers every history-writing client sends. |
| [`api/_shared/error-events.test.js`](../../api/_shared/error-events.test.js) | A 5xx is saved with its support code; the system-admin error list. |
| [`api/_shared/tenant-audit.test.js`](../../api/_shared/tenant-audit.test.js) | Record-access audit events. |
| [`api/_shared/time-grid.test.js`](../../api/_shared/time-grid.test.js) | Clock times round up to the 15-minute grid. |
| [`tests/round.test.js`](../../tests/round.test.js) | Non-money rounding and the agorot/shekel helpers. |
| [`tests/org-scope-reads.test.js`](../../tests/org-scope-reads.test.js) | Shared readers filter by the org (pay, leave, students, sessions, ledger reversal). |
| [`tests/error-tracking-routes.test.js`](../../tests/error-tracking-routes.test.js) | Mixed-status routes track only server failures. |
| [`tests/function-privileges.test.js`](../../tests/function-privileges.test.js) | The function privilege matrix in the snapshot, and the migrations that drop functions. |
| [`tests/history-log.test.js`](../../tests/history-log.test.js) | Every column of a tracked table is tracked or listed as untracked. |
| [`tests/integration/history-log.test.js`](../../tests/integration/history-log.test.js) | Every tracked change leaves a `history_log` row with its actor, whatever path wrote it. |
| [`tests/integration/rls-isolation.test.js`](../../tests/integration/rls-isolation.test.js) | RLS: a user sees and writes only their org's rows. |
| [`tests/integration/e2e-smoke.test.js`](../../tests/integration/e2e-smoke.test.js) | Main endpoints answer for a new org, and the hot queries use indexes (by hand: needs a Functions host). |
| [`tests/integration/isolation-stress-test.js`](../../tests/integration/isolation-stress-test.js) | Cross-org attacks on the endpoints fail, and a signed-in user cannot call a tenant RPC (by hand: needs a Functions host). |
| [`tests/integration/cleanup-test-orgs.js`](../../tests/integration/cleanup-test-orgs.js) | Not a test: the cleanup every integration test calls from its `after` hook. |

### Runtime config, auth and orgs ([`10`](10-runtime-auth-org.md))
| Test | What it proves |
|---|---|
| [`src/runtime/config.test.js`](../../src/runtime/config.test.js) | The frontend loads its runtime config. |
| [`api/config/index.test.js`](../../api/config/index.test.js) | `/api/config` returns the public config. |
| [`tests/supabase-client.test.js`](../../tests/supabase-client.test.js) | The shared Supabase auth client is a singleton. |
| [`api/_shared/system-admin-mfa-bypass.test.js`](../../api/_shared/system-admin-mfa-bypass.test.js) | The MFA bypass works only locally, with its flag. |

### Frontend helpers and error messages ([`20`](20-frontend-shared-helpers.md))
| Test | What it proves |
|---|---|
| [`tests/error-support.test.js`](../../tests/error-support.test.js) | The Hebrew message a user reads after a failed API call. |
| [`tests/error-display-paths.test.js`](../../tests/error-display-paths.test.js) | The duplicate check reports a failed check apart from "no duplicates". |
| [`tests/server-user-messages.test.js`](../../tests/server-user-messages.test.js) | Server-built Hebrew 4xx copy is marked and shown as written. |
| [`tests/date-input-picker.test.js`](../../tests/date-input-picker.test.js) | A click in a date field opens the picker. |
| [`tests/number-input-wheel-guard.test.js`](../../tests/number-input-wheel-guard.test.js) | Scrolling over a number field does not change it. |
| [`src/lib/analytics/posthog.test.js`](../../src/lib/analytics/posthog.test.js) | Analytics events and URLs carry no personal data. |
| [`tests/whatsapp-message-templates.test.js`](../../tests/whatsapp-message-templates.test.js) | WhatsApp form messages end with the org's signature. |
| [`accessibility`](../../tests/automatic-tester/scripts/accessibility.json) (scenario) | The readable-font mode switches the app's font and back. |
| [`admin-workflows`](../../tests/automatic-tester/scripts/admin-workflows.json) (scenario) | The main admin pages open after login. |

### Students, clients and guardians ([`40`](40-students-and-clients.md))
| Test | What it proves |
|---|---|
| [`tests/client-status.test.js`](../../tests/client-status.test.js) | A client's status on a date from its dated versions. |
| [`tests/student-status.test.js`](../../tests/student-status.test.js) | How a student's status reads on screen. |
| [`tests/students-roster.test.js`](../../tests/students-roster.test.js) | The roster's parameters, search and order. |
| [`tests/instructor-student-scope.test.js`](../../tests/instructor-student-scope.test.js) | An instructor sees only their own students. |
| [`tests/integration/client-status.test.js`](../../tests/integration/client-status.test.js) | A suspension removes and a return restores lessons; generation skips an inactive client. |
| [`student-lifecycle`](../../tests/automatic-tester/scripts/student-lifecycle.json) (scenario) | A student with a waiting-list entry, in the roster and on their profile. |
| [`student-suspension`](../../tests/automatic-tester/scripts/student-suspension.json) (scenario) | Schedule, cancel and set a suspension with a return date on the profile. |
| [`one-time-customer-lifecycle`](../../tests/automatic-tester/scripts/one-time-customer-lifecycle.json) (scenario) | A one-time customer is created and listed. |

### Employees and instructors ([`50`](50-employees-and-instructors.md))
| Test | What it proves |
|---|---|
| [`tests/instructor-capabilities.test.js`](../../tests/instructor-capabilities.test.js) | Editing one service keeps the instructor's other services as they were. |
| [`tests/employee-overview.test.js`](../../tests/employee-overview.test.js) | The employee overview's scope and working days. |
| [`tests/attendance-month-grid.test.js`](../../tests/attendance-month-grid.test.js) | The attendance month grid. |
| [`api/_shared/rate-history.test.js`](../../api/_shared/rate-history.test.js) | Dated rates: their validation and which one is cancelable. |
| [`instructor-lifecycle`](../../tests/automatic-tester/scripts/instructor-lifecycle.json) (scenario) | The roster, and an instructor who sees their own student and calendar. |
| [`employee-rates`](../../tests/automatic-tester/scripts/employee-rates.json) (scenario) | Scheduling and cancelling a rate in an employee's finance tab. |

### Calendar, templates, attendance and sessions ([`60`](60-calendar-and-sessions.md))
| Test | What it proves |
|---|---|
| [`tests/lesson-dialog-model.test.js`](../../tests/lesson-dialog-model.test.js) | The lesson dialog's pure helpers: statuses, labels, errors, conflicts, impact groups. |
| [`tests/lesson-impact-strip.test.js`](../../tests/lesson-impact-strip.test.js) | The dialog's money strip, participant links and status labels. |
| [`api/_shared/lesson-history.test.js`](../../api/_shared/lesson-history.test.js) | The lesson history tab from `history_log`. |
| [`api/_shared/calendar-hmo-coverage.test.js`](../../api/_shared/calendar-hmo-coverage.test.js) | The calendar's HMO badge from the live engine. |
| [`tests/calendar-generate-break-templates.test.js`](../../tests/calendar-generate-break-templates.test.js) | Which dates a break template generates. |
| [`tests/calendar-generate-hmo-warning.test.js`](../../tests/calendar-generate-hmo-warning.test.js) | The generation's HMO warning from the live coverage decision. |
| [`tests/finance-preview-contract.test.js`](../../tests/finance-preview-contract.test.js) | Restoring a lesson to scheduled records the status, charge and pay changes. |
| [`tests/integration/attendance-lesson-status.test.js`](../../tests/integration/attendance-lesson-status.test.js) | Marking attendance moves the lesson's own status. |
| [`lesson-dialog-regressions`](../../tests/automatic-tester/scripts/lesson-dialog-regressions.json) (scenario) | Regressions of the lesson dialog. |
| [`calendar-breaks`](../../tests/automatic-tester/scripts/calendar-breaks.json) (scenario) | An instructor break: API and the add dialog. |
| [`break-template-lifecycle`](../../tests/automatic-tester/scripts/break-template-lifecycle.json) (scenario) | A recurring break template: API and the templates page. |

### Forms and the waiting list ([`70`](70-forms-and-waiting-list.md))
| Test | What it proves |
|---|---|
| [`api/_shared/waiting-list-matching.test.js`](../../api/_shared/waiting-list-matching.test.js) | Waiting-list matches with templates and instructors. |
| [`tests/submission-subject.test.js`](../../tests/submission-subject.test.js) | Who a form submission may be about. |
| [`tests/settings.session-form.test.js`](../../tests/settings.session-form.test.js) | The session report form's saved config. |
| [`tests/automatic-tester/engine/local-mail.test.js`](../../tests/automatic-tester/engine/local-mail.test.js) | The tester's mail check reads the same link in both bodies. |
| [`form-sending`](../../tests/automatic-tester/scripts/form-sending.json) (scenario) | Sending a form from every entry point. |
| [`required-forms-workflow`](../../tests/automatic-tester/scripts/required-forms-workflow.json) (scenario) | A required form from its template to the public submission. |
| [`session-reports-gate`](../../tests/automatic-tester/scripts/session-reports-gate.json) (scenario) | With session reports off, no report form type on the forms page and no report form section in the service dialog. |

### Billing, HMO, payroll and leave ([`80`](80-finance-billing-payroll.md))
| Test | What it proves |
|---|---|
| [`tests/billing-calculation.test.js`](../../tests/billing-calculation.test.js) | What a lesson charges: price, policy, waiver, HMO split. |
| [`tests/billing-facts.test.js`](../../tests/billing-facts.test.js) | Live charges from the facts, and an authorization's slots. |
| [`tests/billing-policies.test.js`](../../tests/billing-policies.test.js) | The billing policies of the settings screens. |
| [`tests/dated-prices.test.js`](../../tests/dated-prices.test.js) | The service price and the client's price on a date. |
| [`tests/dated-settings.test.js`](../../tests/dated-settings.test.js) | The registry of dated settings and their warnings. |
| [`tests/finance-calendar-workflows.test.js`](../../tests/finance-calendar-workflows.test.js) | A lesson's status change moves its live charge. |
| [`tests/client-wallet.test.js`](../../tests/client-wallet.test.js) | The client statement and the clients overview (server). |
| [`tests/wallet-statement.test.js`](../../tests/wallet-statement.test.js) | The wallet statement on screen. |
| [`api/_shared/BillingLedgerService.test.js`](../../api/_shared/BillingLedgerService.test.js) | Money entries: validation, idempotency, the cap, reversal. |
| [`api/_shared/student-billing.test.js`](../../api/_shared/student-billing.test.js) | The intake funding notice on the student's finance tab. |
| [`tests/hmo-pipeline.test.js`](../../tests/hmo-pipeline.test.js) | The HMO month: stages, balances, open months. |
| [`tests/hmo-pipeline-view.test.js`](../../tests/hmo-pipeline-view.test.js) | The HMO screen's rows, notes and export. |
| [`tests/hmo-open-months.test.js`](../../tests/hmo-open-months.test.js) | Which of a fund's months are listed as open. |
| [`tests/hmo-post-coverage.test.js`](../../tests/hmo-post-coverage.test.js) | An authorization after its quota, by the lesson date. |
| [`tests/hmo-authorization-amounts.test.js`](../../tests/hmo-authorization-amounts.test.js) | An authorization's amounts on screen. |
| [`api/_shared/employee-finance.test.js`](../../api/_shared/employee-finance.test.js) | An instructor's payout for a lesson. |
| [`tests/pay-calculation.test.js`](../../tests/pay-calculation.test.js) | Pay computed live from facts. |
| [`tests/payroll-rules.test.js`](../../tests/payroll-rules.test.js) | The product's pay rules (PAY-*, [`../product/payroll.md`](../product/payroll.md)). |
| [`tests/pay-summary.test.js`](../../tests/pay-summary.test.js) | The pay summary on screen. |
| [`tests/leave-entitlement.test.js`](../../tests/leave-entitlement.test.js) | Leave entitlement by the legal tables. |
| [`tests/leave-pay-policy.test.js`](../../tests/leave-pay-policy.test.js) | The leave pay policy setting. |
| [`tests/leave-balance-reason.test.js`](../../tests/leave-balance-reason.test.js) | A manual leave-balance change needs a reason. |
| [`tests/integration/billing-facts.test.js`](../../tests/integration/billing-facts.test.js) | `billing_charge_facts` filters in the database, and the wallet over it. |
| [`tests/integration/billing-scale.test.js`](../../tests/integration/billing-scale.test.js) | Billing at real sizes within the URL limit. |
| [`tests/integration/charge-waiver.test.js`](../../tests/integration/charge-waiver.test.js) | The waiver is one fact on the participant. |
| [`tests/integration/dated-billing.test.js`](../../tests/integration/dated-billing.test.js) | Dated policies and prices saved and read by date. |
| [`tests/integration/hmo-track-prices.test.js`](../../tests/integration/hmo-track-prices.test.js) | HMO track amounts by date through the endpoints. |
| [`tests/integration/leave-save.test.js`](../../tests/integration/leave-save.test.js) | A leave entry is saved and cancelled in one transaction. |
| [`client-wallet`](../../tests/automatic-tester/scripts/client-wallet.json) (scenario) | The wallet: a charge, a payment, its cancellation, not charging. |
| [`charge-waiver`](../../tests/automatic-tester/scripts/charge-waiver.json) (scenario) | The waiver through the attendance endpoint. |
| [`billing-from-dates`](../../tests/automatic-tester/scripts/billing-from-dates.json) (scenario) | A policy from a date, and lessons generated for past dates. |
| [`hmo-claiming`](../../tests/automatic-tester/scripts/hmo-claiming.json) (scenario) | The HMO pipeline from authorization to the fund's payment. |
| [`pay-summary`](../../tests/automatic-tester/scripts/pay-summary.json) (scenario) | A month's pay, with an unmarked lesson counted and flagged. |
| [`leave-settings`](../../tests/automatic-tester/scripts/leave-settings.json) (scenario) | Leave set per level in settings and per employee. |

### Settings, documents, storage, backup, import and purge ([`90`](90-settings-documents-storage.md), [`org-purge.md`](org-purge.md))
| Test | What it proves |
|---|---|
| [`tests/storage-config.test.js`](../../tests/storage-config.test.js) | Own-storage (BYOS) configuration is validated. |
| [`api/_shared/backup-utils.test.js`](../../api/_shared/backup-utils.test.js) | What an org backup holds and its format version. |
| [`api/_shared/backup-history.test.js`](../../api/_shared/backup-history.test.js) | Which backup file is the latest completed one. |
| [`api/_shared/local-export-import.test.js`](../../api/_shared/local-export-import.test.js) | The local export's format and import rows. |
| [`api/_shared/import-relations.test.js`](../../api/_shared/import-relations.test.js) | How imported records are linked. |
| [`api/org-purge/purge-manifest.test.js`](../../api/org-purge/purge-manifest.test.js) | Every table with an org id is in the purge manifest, and the purge deletes a row that references another before the row it references. |
| [`api/org-purge/execute-phases.test.js`](../../api/org-purge/execute-phases.test.js) | The purge phases, the tombstone and the org's files. |
| [`tests/integration/org-purge.test.js`](../../tests/integration/org-purge.test.js) | A purge removes one org and leaves the other. |
| [`backup-lifecycle`](../../tests/automatic-tester/scripts/backup-lifecycle.json) (scenario) | The backup run and its service-key guard. |
| [`import-workspace`](../../tests/automatic-tester/scripts/import-workspace.json) (scenario) | An import workspace from upload to review. |

### System-admin console ([`95`](95-system-admin-console.md))
| Test | What it proves |
|---|---|
| [`api/_shared/email-log.test.js`](../../api/_shared/email-log.test.js) | A sent email is logged. |
| [`api/_shared/org-features.test.js`](../../api/_shared/org-features.test.js) | The features catalog matches the registry, an available feature is read by code, values are checked by kind, and a write keeps a concurrent change and is audited. |
| [`api/_shared/audit-log.test.js`](../../api/_shared/audit-log.test.js) | A system action (no user) is audited as the Reinex system, and a failed audit write is saved as an error event. |
| [`tests/integration/org-features.test.js`](../../tests/integration/org-features.test.js) | The Features tab endpoint lists, sets and audits an org feature, and refuses a wrong value or a user who is not a system admin. |

### Repository tools ([`00`](00-core-rules.md))
| Test | What it proves |
|---|---|
| [`tests/check-doc-links.test.js`](../../tests/check-doc-links.test.js) | `lint:doc-links` finds broken relative links. |
| [`tests/validate-plans-index.test.js`](../../tests/validate-plans-index.test.js) | `lint:plans` checks the plans index. |
| [`tests/validate-setup-sql.test.js`](../../tests/validate-setup-sql.test.js) | `lint:sql` finds statements that are not idempotent. |
| [`tests/validate-error-tracking.test.js`](../../tests/validate-error-tracking.test.js) | `lint:error-tracking:strict` checks statuses and wrappers. |
| [`tests/tests-catalog.test.js`](../../tests/tests-catalog.test.js) | Every test file and scenario has a row in this catalog. |
