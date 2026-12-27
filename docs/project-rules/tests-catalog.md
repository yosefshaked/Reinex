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
- **Run lists** (`test:unit`, `test:finance-calendar`, `test:integration`) are described in [`00-core-rules.md`](00-core-rules.md) "Finding and running tests". `test:unit` and `test:integration` pick up a new file by themselves; a new finance test is added to `test:finance-calendar` in `package.json` by hand.
- **Tester data.** A full run (`runner.js --all`) starts from an empty test organisation (`setup.js --reset`; decision 2026-12-20). `--keep-data` keeps it. A single scenario runs on the data that is there, so a scenario creates its own records with run-unique names, dates far from other scenarios', or both, and ends or cancels what would change another scenario. For example, `charge-waiver` and `billing-from-dates` cancel their policy versions and end their template.
- **Window size.** A scenario runs at 1280x800. `config.viewport`, for example `{ "width": 375, "height": 812 }`, gives it another size.
- **Integration test data.** An integration test creates its own orgs and users, and an `after` hook removes them through [`cleanup-test-orgs.js`](../../tests/integration/cleanup-test-orgs.js). Each org goes through the purge phases of `api/org-purge/`, and then its row is deleted. A cleanup that fails fails the test, so a run leaves nothing in the local database. **Why:** orgs left from earlier runs slowed the local backup until it hit its time limit, and the cleanup also runs the purge on real data.
- **This catalog stays current.** A new, renamed or deleted test file or scenario changes its row here in the same change; [`../../tests/tests-catalog.test.js`](../../tests/tests-catalog.test.js) fails when a tracked test file or scenario has no row, or a row names a file that is gone.

## Catalog
One row per test file or scenario: what it proves, and the rules document it belongs to.

### Core: dates, money, org isolation, schema ([`00`](00-core-rules.md), [`30`](30-backend-shared-helpers.md))
| Test | What it proves |
|---|---|
| [`api/_shared/expected-values.test.js`](../../api/_shared/expected-values.test.js) | Which edited fields changed since they were loaded, and the condition that keeps a save from replacing them. |
| [`api/_shared/local-time.test.js`](../../api/_shared/local-time.test.js) | Local days, months and times in the org's zone, across clock changes. |
| [`api/_shared/clock-change-rules.test.js`](../../api/_shared/clock-change-rules.test.js) | A lesson time skipped or repeated by a clock change, and its wording. |
| [`api/_shared/query-chunks.test.js`](../../api/_shared/query-chunks.test.js) | Id lists are split into chunks (`selectInChunks`). |
| [`tests/integration/import-candidates-paging.test.js`](../../tests/integration/import-candidates-paging.test.js) | The pages of the import candidates hold every row once; a page past the end is empty with the real total. |
| [`tests/integration/import-commit.test.js`](../../tests/integration/import-commit.test.js) | Approving imported rows links guardians from a Hebrew file, keeps a saved relationship, and matches a service by its exact name. |
| [`tests/integration/import-flow.test.js`](../../tests/integration/import-flow.test.js) | One Hebrew file from its rows to saved clients: a known client is found with or without the first zero, repeats are found past 1,000 rows, a shared e-mail does not stop a correction. |
| [`tests/integration/import-link-search.test.js`](../../tests/integration/import-link-search.test.js) | The search that links an imported row to a client: by a parent, first ten by name, a failed part is an error. |
| [`tests/integration/record-dates.test.js`](../../tests/integration/record-dates.test.js) | Every request that saves a typed date refuses the year 0026 and 31 February, and nothing is written; a break that was already deleted is not found; a service lasts whole minutes, up to a day. |
| [`api/_shared/history-actor.test.js`](../../api/_shared/history-actor.test.js) | The actor headers every history-writing client sends. |
| [`api/_shared/error-events.test.js`](../../api/_shared/error-events.test.js) | A 5xx is saved with its support code; the system-admin error list. |
| [`api/_shared/session-form-metadata.test.js`](../../api/_shared/session-form-metadata.test.js) | Saving the report questions keeps the stored metadata, cleans and caps the ready answers, and refuses when what is stored cannot be read. |
| [`api/_shared/tenant-audit.test.js`](../../api/_shared/tenant-audit.test.js) | Record-access audit events; a refused attempt of a user outside the org stays out of that org's log and is limited per hour. |
| [`api/_shared/birth-date.test.js`](../../api/_shared/birth-date.test.js) | The age on a day, and which birth dates the API takes. |
| [`api/_shared/audit-content.test.js`](../../api/_shared/audit-content.test.js) | The audit helpers keep ids, codes, amounts and field names, and drop a personal value at any depth. |
| [`tests/audit-writers.test.js`](../../tests/audit-writers.test.js) | No call in `api/` passes a personal value, a whole row or an error message to the audit log, or writes to it around the helpers. |
| [`tests/integration/audit-content.test.js`](../../tests/integration/audit-content.test.js) | A refused attempt to open a record is in the audit log, and the entries of the waiting list, the intake form, a lesson, an employee, a document and a form hold ids and field names only. |
| [`api/_shared/time-grid.test.js`](../../api/_shared/time-grid.test.js) | Clock times round up to the 15-minute grid. |
| [`tests/round.test.js`](../../tests/round.test.js) | Non-money rounding and the agorot/shekel helpers. |
| [`tests/org-scope-reads.test.js`](../../tests/org-scope-reads.test.js) | Shared readers filter by the org (pay, leave, students, sessions, ledger reversal). |
| [`tests/error-tracking-routes.test.js`](../../tests/error-tracking-routes.test.js) | Mixed-status routes track only server failures. |
| [`api/_shared/env-contract.test.js`](../../api/_shared/env-contract.test.js) | Every setting the code reads is listed, the local example has them all, and a missing or malformed one is named. |
| [`api/_shared/schema-version.test.js`](../../api/_shared/schema-version.test.js) | The API expects exactly the files of `database/migrations/`. |
| [`api/_shared/service-key.test.js`](../../api/_shared/service-key.test.js) | A machine call without the right service key is refused. |
| [`api/health-ready/index.test.js`](../../api/health-ready/index.test.js) | What makes a deployment not ready, a generic public answer, and one check a minute. |
| [`scripts/migrate.test.js`](../../scripts/migrate.test.js) | The migration runner: order, gaps, changed files, and connection settings that are never printed. |
| [`tests/workflows.test.js`](../../tests/workflows.test.js) | The GitHub workflows: pinned actions, minimal rights, one Node version, tests before a deploy, migrations only by hand. |
| [`tests/integration/migrate.test.js`](../../tests/integration/migrate.test.js) | The runner on a real database: one transaction per file, stop at a failure, one run at a time, a new database (`test:migrations`). |
| [`tests/integration/migrations-upgrade.test.js`](../../tests/integration/migrations-upgrade.test.js) | An older schema with data, after every migration and the snapshot, equals a new database (`test:migrations`). |
| [`tests/function-privileges.test.js`](../../tests/function-privileges.test.js) | The function privilege matrix in the snapshot, and the migrations that drop functions. |
| [`tests/history-log.test.js`](../../tests/history-log.test.js) | Every column of a tracked table is tracked or listed as untracked. |
| [`tests/integration/history-log.test.js`](../../tests/integration/history-log.test.js) | Every tracked change leaves a `history_log` row with its actor, whatever path wrote it. |
| [`tests/table-privileges.test.js`](../../tests/table-privileges.test.js) | The snapshot opens nothing to the browser roles beyond the lists, the browser code uses only what they open, and the API's database clients use the service key. |
| [`tests/integration/browser-access.test.js`](../../tests/integration/browser-access.test.js) | On a live database, over every table, view and function in the catalog: a browser role holds only the listed privileges, a new object starts closed, and a member or visitor is refused everywhere but their own profile row. |
| [`tests/integration/browser-access-migration.test.js`](../../tests/integration/browser-access-migration.test.js) | Migration 0030 closes an open schema, may run ahead of the files before it, and records itself only in its place. |
| [`tests/integration/e2e-smoke.test.js`](../../tests/integration/e2e-smoke.test.js) | Main endpoints answer for a new org, and the hot queries use indexes (by hand: needs a Functions host). |
| [`tests/integration/isolation-stress-test.js`](../../tests/integration/isolation-stress-test.js) | Cross-org attacks on the endpoints fail, and a signed-in user cannot call a tenant RPC (by hand: needs a Functions host). |
| [`tests/integration/api-access.test.js`](../../tests/integration/api-access.test.js) | What an instructor, the office and an admin may read and change: documents, breaks, lesson conflicts and the identity number check; disabling an employee closes the access of the account; ids in a request body and import files belong to the same org. |
| [`tests/integration/endpoint-gate.test.js`](../../tests/integration/endpoint-gate.test.js) | Every endpoint in `api/`, found by its `function.json`, refuses a request without a session and a user of no org. A new endpoint is covered without a change here. |
| [`tests/integration/cleanup-test-orgs.js`](../../tests/integration/cleanup-test-orgs.js) | Not a test: the cleanup every integration test calls from its `after` hook. |
| [`tests/integration/students-fixture.js`](../../tests/integration/students-fixture.js) | Not a test: orgs, users and in-process endpoint calls for the integration tests. |
| [`tests/integration/schema-catalog.js`](../../tests/integration/schema-catalog.js) | Not a test: a database's public schema as lines, to compare an upgraded database with a new one. |
| [`tests/integration/old-schema-rows.js`](../../tests/integration/old-schema-rows.js) | Not a test: one farm's rows in the schema before migration 0001. |
| [`tests/integration/throwaway-database.js`](../../tests/integration/throwaway-database.js) | Not a test: a database of its own for the migration tests, dropped at the end. |

### Runtime config, auth and orgs ([`10`](10-runtime-auth-org.md))
| Test | What it proves |
|---|---|
| [`src/auth/session-hold.test.js`](../../src/auth/session-hold.test.js) | A session that ends by itself is held while typing is unsaved; a chosen sign-out is not. |
| [`src/auth/login-return.test.js`](../../src/auth/login-return.test.js) | The way back after login: path and query, inside the app only. |
| [`src/lib/back-guard.test.js`](../../src/lib/back-guard.test.js) | The back button asks before a form with unsaved typing is left. |
| [`src/lib/release-page.test.js`](../../src/lib/release-page.test.js) | A page that was left while a menu or a dialog was closing can be clicked again; an open dialog keeps what is behind it blocked. |
| [`src/features/guide/guide.test.js`](../../src/features/guide/guide.test.js) | The user guide: every picture exists and is used, every number on a picture has a step, each role reads what it can do, people find a topic in their own words, and the guide opens on the screen it was opened from. |
| [`src/lib/access-token.test.js`](../../src/lib/access-token.test.js) | A token that is about to expire is not used for a request. |
| [`src/lib/active-org.test.js`](../../src/lib/active-org.test.js) | The active org belongs to the tab, and a switch in another tab is noticed. |
| [`src/runtime/config.test.js`](../../src/runtime/config.test.js) | The frontend loads its runtime config. |
| [`api/config/index.test.js`](../../api/config/index.test.js) | `/api/config` returns the public config. |
| [`api/contact-request/index.test.js`](../../api/contact-request/index.test.js) | The public contact form: a request is saved and mailed once, a flood is saved without mails, and a large body is refused. |
| [`api/_shared/public-app-url.test.js`](../../api/_shared/public-app-url.test.js) | The links the product sends use the configured or an allow-listed address only. |
| [`tests/integration/support-session.test.js`](../../tests/integration/support-session.test.js) | A support (impersonation) session: its sign-in works while it is open and is refused after exit, revoke and expiry; the user's own sign-in is not touched. |
| [`tests/integration/org-access.test.js`](../../tests/integration/org-access.test.js) | Only an active member with an active account gets into an org; what the organisation, invitation, account and password-reset endpoints allow and tell; which role an invitation and an admin give; the audit log names who did it; identity numbers are unique inside an org. |
| [`tests/supabase-client.test.js`](../../tests/supabase-client.test.js) | The shared Supabase auth client is a singleton. |
| [`api/_shared/system-admin-mfa-bypass.test.js`](../../api/_shared/system-admin-mfa-bypass.test.js) | The MFA bypass works only locally, with its flag. |

### Frontend helpers and error messages ([`20`](20-frontend-shared-helpers.md))
| Test | What it proves |
|---|---|
| [`src/lib/keyed-load.test.js`](../../src/lib/keyed-load.test.js) | A failed load is a failure and not an empty answer, and only the newest key's answer is shown. |
| [`src/lib/changed-fields.test.js`](../../src/lib/changed-fields.test.js) | A form sends only the fields that changed, and a refreshed record keeps what was typed. |
| [`src/lib/chunk-reload.test.js`](../../src/lib/chunk-reload.test.js) | A page file missing after a deploy reloads the tab once, never with unsaved typing or offline. |
| [`src/lib/crash-report.test.js`](../../src/lib/crash-report.test.js) | A crash report holds no text of the error and no id from the address. |
| [`src/lib/leave-prompt.test.js`](../../src/lib/leave-prompt.test.js) | The browser asks before leaving only while typing is unsaved. |
| [`src/components/layout/guarded-link.test.js`](../../src/components/layout/guarded-link.test.js) | A menu link asks before it drops unsaved typing; a new tab does not ask. |
| [`src/components/layout/nav-items.test.js`](../../src/components/layout/nav-items.test.js) | Each role gets only menu items it can use, the same on a phone. |
| [`src/features/onboarding/components/TourSteps.test.js`](../../src/features/onboarding/components/TourSteps.test.js) | Every step of the welcome tour points at an item that the menu has. |
| [`src/lib/listbox-keys.test.js`](../../src/lib/listbox-keys.test.js) | The arrow keys in the pickers with a list. |
| [`src/lib/latest-only.test.js`](../../src/lib/latest-only.test.js) | Of several overlapping requests only the newest one counts. |
| [`src/lib/unsaved-changes.test.js`](../../src/lib/unsaved-changes.test.js) | The app knows whether any open form holds unsaved typing. |
| [`tests/error-support.test.js`](../../tests/error-support.test.js) | The Hebrew message a user reads after a failed API call. |
| [`tests/error-display-paths.test.js`](../../tests/error-display-paths.test.js) | The duplicate check reports a failed check apart from "no duplicates". |
| [`tests/server-user-messages.test.js`](../../tests/server-user-messages.test.js) | Server-built Hebrew 4xx copy is marked and shown as written. |
| [`tests/date-input-picker.test.js`](../../tests/date-input-picker.test.js) | A click in a date field opens the picker. |
| [`tests/number-input-wheel-guard.test.js`](../../tests/number-input-wheel-guard.test.js) | Scrolling over a number field does not change it. |
| [`src/lib/analytics/posthog.test.js`](../../src/lib/analytics/posthog.test.js) | Analytics events and URLs carry no personal data, and what is on the screen is never collected. |
| [`api/_shared/text-escaping.test.js`](../../api/_shared/text-escaping.test.js) | Text a person typed goes into an email body and a database filter as text only. |
| [`tests/whatsapp-message-templates.test.js`](../../tests/whatsapp-message-templates.test.js) | WhatsApp form messages end with the org's signature. |
| [`leaving-unsaved-work`](../../tests/automatic-tester/scripts/leaving-unsaved-work.json) (scenario) | A menu link, another tab or shared block, and closing the settings window ask before unsaved changes are dropped. |
| [`accessibility`](../../tests/automatic-tester/scripts/accessibility.json) (scenario) | The readable-font mode switches the app's font and back. |
| [`admin-workflows`](../../tests/automatic-tester/scripts/admin-workflows.json) (scenario) | The main admin pages open after login. |

### Students, clients and guardians ([`40`](40-students-and-clients.md))
| Test | What it proves |
|---|---|
| [`tests/client-status.test.js`](../../tests/client-status.test.js) | A client's status on a date from its dated versions. |
| [`tests/student-status.test.js`](../../tests/student-status.test.js) | How a student's status reads on screen. |
| [`tests/students-roster.test.js`](../../tests/students-roster.test.js) | The roster's parameters, search and order. |
| [`tests/instructor-student-scope.test.js`](../../tests/instructor-student-scope.test.js) | An instructor sees only their own students: of their templates, and of a single lesson until 30 days after it. |
| [`tests/integration/roles.test.js`](../../tests/integration/roles.test.js) | What an instructor, the office and an admin may do; no answer to an instructor carries money. |
| [`roles`](../../tests/automatic-tester/scripts/roles.json) (scenario) | An instructor marks attendance with no word about money and has no scheduling, finance or adding buttons; the office has the schedule, team, forms and finances without the account actions. |
| [`api/_shared/instructor-marks.test.js`](../../api/_shared/instructor-marks.test.js) | Which marks an instructor may save, and which are the office's. |
| [`tests/integration/client-status.test.js`](../../tests/integration/client-status.test.js) | A suspension removes (except documented lessons and ones sent to a fund) and a return restores lessons; generation skips an inactive client. |
| [`tests/integration/students-write.test.js`](../../tests/integration/students-write.test.js) | Creating and editing a student is all or nothing, once per request, and refuses a stale edit; tags by id; guardians for the office only. |
| [`tests/integration/sent-twice.test.js`](../../tests/integration/sent-twice.test.js) | A form sent again after a lost answer leaves one record: waiting list, breaks, guardians, clients, services. The office also plans recurring breaks. |
| [`tests/integration/cross-org-references.test.js`](../../tests/integration/cross-org-references.test.js) | Every create refuses an id of another org (client, student, instructor, service, form, kupah, parent) and saves nothing that points to it. A new create endpoint adds a case here. |
| [`tests/integration/every-endpoint-access.test.js`](../../tests/integration/every-endpoint-access.test.js) | Every endpoint in `api/` (found by its `function.json`, so a new one is covered by itself): an outsider, a removed member and an invalid sign-in learn nothing about the org, and an instructor gets no client they do not teach, no colleague's number and no money. |
| [`tests/integration/students-return.test.js`](../../tests/integration/students-return.test.js) | A return from a suspension reports the full, overlapping and missing lessons. |
| [`tests/integration/students-lists.test.js`](../../tests/integration/students-lists.test.js) | The client, report and required-form lists at 500 students, a failed read is an error, and the audit log keeps no values. |
| [`tests/integration/required-form-send-submit.test.js`](../../tests/integration/required-form-send-submit.test.js) | A required form is sent only for a student of that client and org, of two submits at once one is kept, and its built-in answers update the card by both links. |
| [`tests/integration/intake-retry.test.js`](../../tests/integration/intake-retry.test.js) | A public form is either received or can be sent again: a failed waiting list entry opens it, a failed clean-up does not fail it. |
| [`tests/integration/invitation-renew.test.js`](../../tests/integration/invitation-renew.test.js) | Inviting a person again renews an expired invitation and mails the link that is saved; two open invitations do not stop the next one; accepting keeps a member's role, closes the other invitations, and links one employee file; a removed member is invited back from the employee file. |
| [`tests/integration/student-history.test.js`](../../tests/integration/student-history.test.js) | A student's history lists changes only; the full log also keeps who opened the record. |
| [`tests/student-update.test.js`](../../tests/student-update.test.js) | An edit sends only the changed fields with the loaded version, and a refused save reads in Hebrew. |
| [`tests/return-follow-up.test.js`](../../tests/return-follow-up.test.js) | What the list after a return from suspension says about full, overlapping and missing lessons. |
| [`tests/hmo-authorization-form.test.js`](../../tests/hmo-authorization-form.test.js) | An HMO authorization draft is kept only when edited, and never over newer data. |
| [`tests/csv-import-error.test.js`](../../tests/csv-import-error.test.js) | A failed CSV import shows the file problem in Hebrew and never a raw code. |
| [`api/_shared/csv.test.js`](../../api/_shared/csv.test.js) | An uploaded CSV keeps commas, quotes and line breaks inside a cell; exported text is not run as a formula and comes back unchanged. |
| [`api/_shared/import-date.test.js`](../../api/_shared/import-date.test.js) | An imported birth date is read with dots, slashes or two-digit years, day first; an impossible or future date is refused. |
| [`api/_shared/guardian-relationship.test.js`](../../api/_shared/guardian-relationship.test.js) | A guardian relationship is read from Hebrew words, and every option the screens offer has a code. |
| [`src/lib/csv-decode.test.js`](../../src/lib/csv-decode.test.js) | The plain CSV of a Hebrew Excel is read as Hebrew, and UTF-8 as it is. |
| [`src/lib/csv-cell.test.js`](../../src/lib/csv-cell.test.js) | A CSV cell written in the browser is quoted and is not run as a formula. |
| [`src/features/import-workspaces/lib/spreadsheetValues.test.js`](../../src/features/import-workspaces/lib/spreadsheetValues.test.js) | An imported Excel sheet loses nothing quietly: columns of one name, dates, times, links, phones and identity numbers. |
| [`student-lifecycle`](../../tests/automatic-tester/scripts/student-lifecycle.json) (scenario) | A student with a waiting-list entry, in the roster and on their profile; closing an entry asks first. |
| [`tests/integration/client-leaving.test.js`](../../tests/integration/client-leaving.test.js) | A leaving from a date: lessons until it are created, the ones after go, the place and the hour are free, the waiting list closes, for a student and for a client of single lessons; a return before the date takes it back, a later one lists the places that are gone. |
| [`src/features/clients/utils/safety-note.test.js`](../../src/features/clients/utils/safety-note.test.js) | Which form answers are offered for "חשוב לדעת בשיעור", and that a copied answer is never cut. |
| [`src/features/clients/utils/leaving-summary.test.js`](../../src/features/clients/utils/leaving-summary.test.js) | The message after a leaving names only what happened. |
| [`student-suspension`](../../tests/automatic-tester/scripts/student-suspension.json) (scenario) | Schedule, cancel and set a suspension with a return date on the profile; a phone-only edit leaves it as it was; the student leaves. |
| [`one-time-customer-lifecycle`](../../tests/automatic-tester/scripts/one-time-customer-lifecycle.json) (scenario) | A one-time customer is created and listed, a lesson with a typed price is charged that price, and their next lesson in the service asks for a price again. |

### Employees and instructors ([`50`](50-employees-and-instructors.md))
| Test | What it proves |
|---|---|
| [`tests/instructor-capabilities.test.js`](../../tests/instructor-capabilities.test.js) | Editing one service keeps the instructor's other services as they were. |
| [`tests/integration/employee-create.test.js`](../../tests/integration/employee-create.test.js) | A new employee is saved with their services and break time, or not at all. |
| [`tests/integration/create-retry.test.js`](../../tests/integration/create-retry.test.js) | A service, a general form and a client: when a write or a read in the middle fails, a second attempt does not make a duplicate. |
| [`tests/employee-overview.test.js`](../../tests/employee-overview.test.js) | The employee overview's scope and working days. |
| [`tests/attendance-month-grid.test.js`](../../tests/attendance-month-grid.test.js) | The attendance month grid. |
| [`api/_shared/rate-history.test.js`](../../api/_shared/rate-history.test.js) | Dated rates: their validation and which one is cancelable. |
| [`instructor-lifecycle`](../../tests/automatic-tester/scripts/instructor-lifecycle.json) (scenario) | The roster, and an instructor who sees their own student, calendar and employee card, the card without editing. |
| [`employee-rates`](../../tests/automatic-tester/scripts/employee-rates.json) (scenario) | Scheduling and cancelling a rate in an employee's finance tab. |

### Calendar, templates, attendance and sessions ([`60`](60-calendar-and-sessions.md))
| Test | What it proves |
|---|---|
| [`tests/lesson-dialog-model.test.js`](../../tests/lesson-dialog-model.test.js) | The lesson dialog's pure helpers: statuses, labels, errors, conflicts, impact groups. |
| [`src/features/calendar/hooks/drag-edge-scroll.test.js`](../../src/features/calendar/hooks/drag-edge-scroll.test.js) | A drag near an edge of the calendar scrolls toward it, faster near the edge, and a lesson picked up beside an edge does not run away. |
| [`src/features/calendar/utils/participantDisplay.test.js`](../../src/features/calendar/utils/participantDisplay.test.js) | A cancelled participant is not counted on the lesson's card. |
| [`src/features/calendar/utils/lessonMoveRequest.test.js`](../../src/features/calendar/utils/lessonMoveRequest.test.js) | A dragged lesson is sent with its version and without a status. |
| [`src/features/calendar/utils/lessonEditForm.test.js`](../../src/features/calendar/utils/lessonEditForm.test.js) | When the edit form counts as changed, and the version it saves with. |
| [`src/features/calendar/utils/futureLessons.test.js`](../../src/features/calendar/utils/futureLessons.test.js) | The lessons a student who joined a template could not enter are named by date and reason. |
| [`src/features/calendar/utils/calendarRefresh.test.js`](../../src/features/calendar/utils/calendarRefresh.test.js) | When the open calendar refreshes itself. |
| [`src/features/calendar/utils/calendarLoad.test.js`](../../src/features/calendar/utils/calendarLoad.test.js) | A failed silent refresh keeps the lessons; a failed load is shown. |
| [`src/features/calendar/utils/calendarWorkspace.test.js`](../../src/features/calendar/utils/calendarWorkspace.test.js) | A deactivated instructor who still has lessons keeps a column in the calendar. |
| [`src/features/calendar/utils/breakOptions.test.js`](../../src/features/calendar/utils/breakOptions.test.js) | The free length of a break and the names of the break types. |
| [`src/features/calendar/utils/addLessonModel.test.js`](../../src/features/calendar/utils/addLessonModel.test.js) | The new lesson form: its participants, request key, shown overlaps, price and messages. |
| [`tests/lesson-impact-strip.test.js`](../../tests/lesson-impact-strip.test.js) | The dialog's money strip, participant links and status labels. |
| [`api/_shared/lesson-history.test.js`](../../api/_shared/lesson-history.test.js) | The lesson history tab from `history_log`. |
| [`tests/integration/calendar-generation.test.js`](../../tests/integration/calendar-generation.test.js) | A month of 500 templates is generated in a safe time; one lesson per template and week after a rerun, two runs at once, a move or a template change; a student who cancelled another lesson gets theirs; a lesson is saved with all its participants or not at all; breaks once. |
| [`tests/integration/schedule-stays-true.test.js`](../../tests/integration/schedule-stays-true.test.js) | Random office work from a seed (`SCHEDULE_SEED`): templates start, move, change students and end, students are suspended, leave and return, generation overlaps, some presses doubled. After each round the calendar holds exactly the lessons and students that the templates and statuses say, with nobody in two lessons at one time. |
| [`tests/integration/template-changes.test.js`](../../tests/integration/template-changes.test.js) | A template change asks about generated lessons, applies the choice and keeps marked and documented ones; a student who joins enters the open lessons that have room; a waiting-list assignment is all or nothing; one instructor has one template at a time. |
| [`tests/integration/template-access.test.js`](../../tests/integration/template-access.test.js) | An instructor reads templates of their own students only; every id in a template write is of the org. |
| [`tests/integration/calendar-fixture.js`](../../tests/integration/calendar-fixture.js) | Not a test: the org, students, templates and handler calls the three tests above share. |
| [`api/_shared/calendar-hmo-coverage.test.js`](../../api/_shared/calendar-hmo-coverage.test.js) | The calendar's HMO badge from the live engine. |
| [`tests/calendar-generate-break-templates.test.js`](../../tests/calendar-generate-break-templates.test.js) | Which dates a break template generates. |
| [`tests/calendar-generate-hmo-warning.test.js`](../../tests/calendar-generate-hmo-warning.test.js) | The generation's HMO warning from the live coverage decision. |
| [`tests/finance-preview-contract.test.js`](../../tests/finance-preview-contract.test.js) | Restoring a lesson to scheduled records the status, charge and pay changes. |
| [`tests/integration/attendance-lesson-status.test.js`](../../tests/integration/attendance-lesson-status.test.js) | Marking attendance moves the lesson's own status; a lesson sent to a fund does not go back to unmarked. |
| [`tests/integration/remove-participant.test.js`](../../tests/integration/remove-participant.test.js) | A participant added by mistake is taken out by the office only; a mark, a report, a fund line or being the only one refuses it; a voided report stays in the file. |
| [`tests/integration/whole-org-exports.test.js`](../../tests/integration/whole-org-exports.test.js) | The students file and the ZIP of files hold every row of an org with more than 1000; a failed read gives an error, not empty columns; a sealed client's files are left out. |
| [`tests/integration/lesson-create.test.js`](../../tests/integration/lesson-create.test.js) | A lesson is created once per request key, with ids of the org only, without an unseen overlap or a suspended client, at the typed price, which stays with that lesson when it moves or changes service; long ranges are read whole; marks made at once are all kept; the pay answer of a waiver. |
| [`lesson-dialog-regressions`](../../tests/automatic-tester/scripts/lesson-dialog-regressions.json) (scenario) | Regressions of the lesson dialog. |
| [`calendar-breaks`](../../tests/automatic-tester/scripts/calendar-breaks.json) (scenario) | An instructor break: API and the add dialog. |
| [`calendar-phone`](../../tests/automatic-tester/scripts/calendar-phone.json) (scenario) | At 375px a lesson is visible, opens, and its attendance is marked; what is important to know is written on the card, with the red flag answer offered, and shown in the lesson window only. |
| [`phone-pages`](../../tests/automatic-tester/scripts/phone-pages.json) (scenario) | At 375px the employees list and one employee take turns, and a new student is saved with a birth date or an explicit "not known". |
| [`template-future-lessons`](../../tests/automatic-tester/scripts/template-future-lessons.json) (scenario) | Moving a template, or adding a student to it, asks about the lessons already generated: keep them or change them too. |
| [`break-template-lifecycle`](../../tests/automatic-tester/scripts/break-template-lifecycle.json) (scenario) | A recurring break template: API and the templates page. |

### Forms and the waiting list ([`70`](70-forms-and-waiting-list.md))
| Test | What it proves |
|---|---|
| [`src/features/waiting-list/lib/entry-form.test.js`](../../src/features/waiting-list/lib/entry-form.test.js) | The waiting-list form's values, its request body and the names it shows. |
| [`tests/integration/stale-edits.test.js`](../../tests/integration/stale-edits.test.js) | A waiting-list entry or a service is not saved over a newer change, and an entry takes only ids of its own org. |
| [`api/_shared/waiting-list-matching.test.js`](../../api/_shared/waiting-list-matching.test.js) | Waiting-list matches with templates and instructors. |
| [`api/_shared/one-off-matching.test.js`](../../api/_shared/one-off-matching.test.js) | Who fits a free time or an open seat: hours, leave, breaks, suspension, the order, and refusals. |
| [`src/features/calendar/utils/oneOffOffers.test.js`](../../src/features/calendar/utils/oneOffOffers.test.js) | The badge's number and what a booking is filled with. |
| [`tests/integration/one-off-offers.test.js`](../../tests/integration/one-off-offers.test.js) | Offers are for the office only and of the org only; the calls are saved with who made them; a booked lesson takes the person off the offers. |
| [`one-off-offers`](../../tests/automatic-tester/scripts/one-off-offers.json) (scenario) | An entry joins the offers, a refusal is recorded, a free hour is booked with the details filled in, and an open seat is filled. |
| [`tests/submission-subject.test.js`](../../tests/submission-subject.test.js) | Who a form submission may be about. |
| [`tests/settings.session-form.test.js`](../../tests/settings.session-form.test.js) | The session report form's saved config. |
| [`tests/automatic-tester/engine/viewport.test.js`](../../tests/automatic-tester/engine/viewport.test.js) | The window size a tester scenario asks for. |
| [`tests/automatic-tester/engine/local-mail.test.js`](../../tests/automatic-tester/engine/local-mail.test.js) | The tester's mail check reads the same link in both bodies. |
| [`form-sending`](../../tests/automatic-tester/scripts/form-sending.json) (scenario) | Sending a form from every entry point. |
| [`required-forms-workflow`](../../tests/automatic-tester/scripts/required-forms-workflow.json) (scenario) | A required form from its template to the public submission; a refresh keeps the answers. |
| [`src/features/forms/lib/answers-draft.test.js`](../../src/features/forms/lib/answers-draft.test.js) | Answers of a public form stay in the tab without the signature, and nothing is left after sending or after some hours. |
| [`tests/session-report-draft.test.js`](../../tests/session-report-draft.test.js) | A report form shows only for the participant it was loaded for, and when it counts as filled. |
| [`session-report-draft`](../../tests/automatic-tester/scripts/session-report-draft.json) (scenario) | A filled session report asks before it closes, a saved one leaves the pending list, and the office corrects and voids it from the student's page. |
| [`tests/integration/session-reports.test.js`](../../tests/integration/session-reports.test.js) | A saved report is corrected by its writer or the office, one save wins, and a voided one no longer blocks a new report or an absence. |
| [`tests/session-report-actions.test.js`](../../tests/session-report-actions.test.js) | Which actions a saved report offers to whom. |
| [`session-reports-gate`](../../tests/automatic-tester/scripts/session-reports-gate.json) (scenario) | With session reports off, no report form type on the forms page and no report form section in the service dialog. |
| [`tests/form-builder-section.test.js`](../../tests/form-builder-section.test.js) | A new question joins the selected section of the form builder. |
| [`tests/integration/form-names.test.js`](../../tests/integration/form-names.test.js) | A form name is used once in an org, whatever its spaces and case. |
| [`tests/integration/form-access.test.js`](../../tests/integration/form-access.test.js) | Wrong codes of a sent form are counted one by one and lock the link, and a code opens only its own form. |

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
| [`api/_shared/insert-once.test.js`](../../api/_shared/insert-once.test.js) | A money or balance row is saved once per request, also in a race. |
| [`tests/entry-key.test.js`](../../tests/entry-key.test.js) | The key a money form sends: when it stays and when it changes. |
| [`api/_shared/BillingLedgerService.test.js`](../../api/_shared/BillingLedgerService.test.js) | Money entries: validation, idempotency, the cap, reversal. |
| [`api/_shared/student-billing.test.js`](../../api/_shared/student-billing.test.js) | The intake funding notice on the student's finance tab. |
| [`tests/hmo-pipeline.test.js`](../../tests/hmo-pipeline.test.js) | The HMO month: stages, balances, open months. |
| [`tests/hmo-pipeline-view.test.js`](../../tests/hmo-pipeline-view.test.js) | The HMO screen's rows, notes and export. |
| [`tests/scroll-to-first-event.test.js`](../../tests/scroll-to-first-event.test.js) | A week of the calendar opens on its earliest lesson, so none hides above it. |
| [`tests/hmo-open-months.test.js`](../../tests/hmo-open-months.test.js) | Which of a fund's months are listed as open. |
| [`tests/hmo-post-coverage.test.js`](../../tests/hmo-post-coverage.test.js) | An authorization after its quota, by the lesson date. |
| [`tests/hmo-authorization-amounts.test.js`](../../tests/hmo-authorization-amounts.test.js) | An authorization's amounts on screen. |
| [`api/_shared/employee-finance.test.js`](../../api/_shared/employee-finance.test.js) | An instructor's payout for a lesson. |
| [`tests/pay-calculation.test.js`](../../tests/pay-calculation.test.js) | Pay computed live from facts. |
| [`tests/payroll-rules.test.js`](../../tests/payroll-rules.test.js) | The product's pay rules (PAY-*, [`../product/payroll.md`](../product/payroll.md)). |
| [`tests/payroll-export.test.js`](../../tests/payroll-export.test.js) | The Excel files for the accountant and the funds, written and read back: totals, dates, text that looks like a formula. |
| [`tests/pay-summary.test.js`](../../tests/pay-summary.test.js) | The pay summary on screen. |
| [`tests/leave-entitlement.test.js`](../../tests/leave-entitlement.test.js) | Leave entitlement by the legal tables. |
| [`tests/leave-pay-policy.test.js`](../../tests/leave-pay-policy.test.js) | The leave pay policy setting. |
| [`tests/leave-balance-reason.test.js`](../../tests/leave-balance-reason.test.js) | A manual leave-balance change needs a reason. |
| [`tests/integration/billing-facts.test.js`](../../tests/integration/billing-facts.test.js) | `billing_charge_facts` filters in the database, and the wallet over it. |
| [`tests/integration/billing-scale.test.js`](../../tests/integration/billing-scale.test.js) | Billing at real sizes within the URL limit. |
| [`tests/integration/billing-stale-statistics.test.js`](../../tests/integration/billing-stale-statistics.test.js) | `billing_charge_facts` stays fast right after a year of lessons was inserted. |
| [`tests/integration/charge-waiver.test.js`](../../tests/integration/charge-waiver.test.js) | The waiver is one fact on the participant. |
| [`tests/integration/dated-billing.test.js`](../../tests/integration/dated-billing.test.js) | Dated policies and prices saved and read by date. |
| [`tests/integration/hmo-track-prices.test.js`](../../tests/integration/hmo-track-prices.test.js) | HMO track amounts by date through the endpoints. |
| [`tests/integration/hmo-setup.test.js`](../../tests/integration/hmo-setup.test.js) | Fund and track setup: taken names, references to the own org only, no track without a price. |
| [`tests/integration/money-once.test.js`](../../tests/integration/money-once.test.js) | One pay correction, balance change, reversal and active authorization when two requests arrive together; cancelling, shrinking and completing an authorization with submissions; the warning before a submitted lesson is changed; money actions in the audit log. |
| [`tests/integration/money-screens-agree.test.js`](../../tests/integration/money-screens-agree.test.js) | After a random, repeatable sequence of marks, waivers, payments, adjustments, cancellations, pay corrections, moved lessons, prices and rates from a date, and a fund quota that runs out (`MONEY_SEED`), the wallet, the clients overview, the pay of the month and the fund's month agree to the agora. |
| [`tests/integration/money-fund-agree.test.js`](../../tests/integration/money-fund-agree.test.js) | A random sequence of submissions, rejections, second submissions, moves and payments of a fund: its month, the funds rail and the clients' wallets agree with a small model. `MONEY_SEED` runs another sequence. |
| [`tests/integration/leave-save.test.js`](../../tests/integration/leave-save.test.js) | A leave entry is saved and cancelled in one transaction. |
| [`client-wallet`](../../tests/automatic-tester/scripts/client-wallet.json) (scenario) | The wallet: a charge, a payment, its cancellation, not charging. |
| [`charge-waiver`](../../tests/automatic-tester/scripts/charge-waiver.json) (scenario) | The waiver through the attendance endpoint, with the answer about the instructor's pay. |
| [`billing-from-dates`](../../tests/automatic-tester/scripts/billing-from-dates.json) (scenario) | A policy from a date, and lessons generated for past dates. |
| [`hmo-claiming`](../../tests/automatic-tester/scripts/hmo-claiming.json) (scenario) | The HMO pipeline from authorization to the fund's payment. |
| [`pay-summary`](../../tests/automatic-tester/scripts/pay-summary.json) (scenario) | A month's pay, with an unmarked lesson counted and flagged. |
| [`leave-settings`](../../tests/automatic-tester/scripts/leave-settings.json) (scenario) | Leave set per level in settings and per employee. |

### Settings, documents, storage, backup, import and purge ([`90`](90-settings-documents-storage.md), [`org-purge.md`](org-purge.md))
| Test | What it proves |
|---|---|
| [`src/features/services/lib/service-form.test.js`](../../src/features/services/lib/service-form.test.js) | The service form's values, its request body and what changed in it. |
| [`tests/storage-config.test.js`](../../tests/storage-config.test.js) | Own-storage (BYOS) configuration is validated. |
| [`api/_shared/org-table-reader.test.js`](../../api/_shared/org-table-reader.test.js) | A table over 1000 rows is read in full, and missing rows or a failed read is an error. |
| [`api/_shared/backup-utils.test.js`](../../api/_shared/backup-utils.test.js) | An org backup is complete or fails, is read back after the upload, and lists its tables in restore order with their real keys. |
| [`api/_shared/backup-restore.test.js`](../../api/_shared/backup-restore.test.js) | The restore knows every column that references a user or its own table. |
| [`tests/integration/backup-restore.test.js`](../../tests/integration/backup-restore.test.js) | A purged org with rows in every table and over 1000 lessons comes back row for row; a restore over data is refused or replaces it after a copy; a failed one is reported. |
| [`api/backup/org-backup-run.test.js`](../../api/backup/org-backup-run.test.js) | A failed org backup records no success and deletes no old file; a group of orgs stops at its time budget. |
| [`scripts/nightly-backup.test.js`](../../scripts/nightly-backup.test.js) | The nightly job is red on anything but a real success and prints counts only. |
| [`api/_shared/backup-history.test.js`](../../api/_shared/backup-history.test.js) | Which backup file is the latest completed one, that a history that cannot be read is not replaced, and which old files may be deleted. |
| [`api/_shared/local-export-import.test.js`](../../api/_shared/local-export-import.test.js) | The local export's format and import rows, over 1000 rows a table too, and ids remapped in columns and JSON settings. |
| [`api/_shared/import-relations.test.js`](../../api/_shared/import-relations.test.js) | How imported records are linked. |
| [`api/org-purge/purge-manifest.test.js`](../../api/org-purge/purge-manifest.test.js) | Every table with an org id is in the purge manifest, and the purge deletes a row that references another before the row it references. |
| [`api/org-purge/departure.test.js`](../../api/org-purge/departure.test.js) | A farm that leaves is deleted only after its export was delivered and it signed. |
| [`api/org-purge/execute-phases.test.js`](../../api/org-purge/execute-phases.test.js) | The purge phases, the tombstone and the org's files. |
| [`tests/integration/org-purge.test.js`](../../tests/integration/org-purge.test.js) | A purge removes one org and leaves the other. |
| [`tests/integration/storage-endpoints.test.js`](../../tests/integration/storage-endpoints.test.js) | The storage connection test runs for an org admin only; the grace period is audited, reconnecting ends it, and the cleanup deletes only disconnected managed storage; the access keys are shown masked. |
| [`api/cross-platform/storage-drivers/storage-drivers.test.js`](../../api/cross-platform/storage-drivers/storage-drivers.test.js) | Every file address is signed and expires, and an org's own storage is on the public internet. |
| [`api/_shared/storage-profile-view.test.js`](../../api/_shared/storage-profile-view.test.js) | The browser gets the storage settings without the keys, and the mask keeps the stored ones. |
| [`api/_shared/document-file-type.test.js`](../../api/_shared/document-file-type.test.js) | The type of a document comes from its content. |
| [`api/_shared/import-object-keys.test.js`](../../api/_shared/import-object-keys.test.js) | A file key belongs to an import workspace only inside its own folder. |
| [`backup-lifecycle`](../../tests/automatic-tester/scripts/backup-lifecycle.json) (scenario) | The backup run and its service-key guard. |
| [`import-workspace`](../../tests/automatic-tester/scripts/import-workspace.json) (scenario) | An import workspace from upload to review. |

### System-admin console ([`95`](95-system-admin-console.md))
| Test | What it proves |
|---|---|
| [`src/admin/admin-gate.test.js`](../../src/admin/admin-gate.test.js) | No admin page shows before the second factor is approved for the current user. |
| [`api/_shared/email-log.test.js`](../../api/_shared/email-log.test.js) | A sent email is logged. |
| [`api/_shared/org-features.test.js`](../../api/_shared/org-features.test.js) | The features catalog matches the registry, an available feature is read by code, values are checked by kind, and a write keeps a concurrent change and is audited. |
| [`api/_shared/audit-log.test.js`](../../api/_shared/audit-log.test.js) | A system action (no user) is audited as the Reinex system, and a failed audit write is saved as an error event. |
| [`tests/integration/setup-suggestions.test.js`](../../tests/integration/setup-suggestions.test.js) | The account form of an invited employee is filled from the employee file, only for the invited address and only while the invitation is open. |
| [`tests/integration/org-features.test.js`](../../tests/integration/org-features.test.js) | The Features tab endpoint lists, sets and audits an org feature, and refuses a wrong value or a user who is not a system admin. |
| [`api/_shared/pii-sealing.test.js`](../../api/_shared/pii-sealing.test.js) | Sealed details open to the same values, a replaced key still opens, and a missing or wrong key fails with a code. |
| [`tests/integration/client-retention.test.js`](../../tests/integration/client-retention.test.js) | When a client's period ends, and that the nightly run deletes that client from every table and nothing of anyone else. |
| [`tests/integration/client-privacy.test.js`](../../tests/integration/client-privacy.test.js) | Sealing a client, with the forms, documents and other records, writes all or nothing, a system admin recovers the original values with a legal basis, and a legal hold stops the sealing and the org purge. |

### Repository tools ([`00`](00-core-rules.md))
| Test | What it proves |
|---|---|
| [`tests/check-doc-links.test.js`](../../tests/check-doc-links.test.js) | `lint:doc-links` finds broken relative links. |
| [`tests/validate-plans-index.test.js`](../../tests/validate-plans-index.test.js) | `lint:plans` checks the plans index. |
| [`tests/toaster-at-root.test.js`](../../tests/toaster-at-root.test.js) | The toast container is mounted once at the root, so every page shows messages. |
| [`tests/validate-api-endpoints.test.js`](../../tests/validate-api-endpoints.test.js) | Every endpoint passes `validate:api`: `function.json`, handler shape, membership errors caught. |
| [`tests/validate-setup-sql.test.js`](../../tests/validate-setup-sql.test.js) | `lint:sql` finds statements that are not idempotent. |
| [`tests/function-entry-points.test.js`](../../tests/function-entry-points.test.js) | Every API function has one export, so the host can load it. |
| [`tests/query-columns.test.js`](../../tests/query-columns.test.js) | `lint:query-columns` finds a table or column that is not in the snapshot, and the API has none. |
| [`tests/validate-error-tracking.test.js`](../../tests/validate-error-tracking.test.js) | `lint:error-tracking:strict` checks statuses and wrappers. |
| [`tests/tests-catalog.test.js`](../../tests/tests-catalog.test.js) | Every test file and scenario has a row in this catalog. |
