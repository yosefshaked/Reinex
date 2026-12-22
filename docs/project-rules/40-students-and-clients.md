# 40 Students And Clients

## When to read
- Student roster or student detail work.
- Client profiles, one-time customers, guardians, tags, filters, or student search work.

## Start here
These files are an entry point, not a boundary: follow imports, callers (grep the symbol), dependencies, cross-domain effects and tests as far as the change needs.
- [`../../src/features/students/pages/StudentsPage.jsx`](../../src/features/students/pages/StudentsPage.jsx)
- [`../../src/features/students/pages/StudentDetailPage.jsx`](../../src/features/students/pages/StudentDetailPage.jsx)
- [`../../src/features/students/components/`](../../src/features/students/components/)
- [`../../src/features/clients/pages/OneTimeCustomersPage.jsx`](../../src/features/clients/pages/OneTimeCustomersPage.jsx)
- [`../../api/students-list/index.js`](../../api/students-list/index.js)
- [`../../api/client-profiles/index.js`](../../api/client-profiles/index.js)
- [`../../api/guardians/index.js`](../../api/guardians/index.js)
- [`../../api/_shared/client-profiles.js`](../../api/_shared/client-profiles.js)
- [`../../api/_shared/student-validation.js`](../../api/_shared/student-validation.js)
- [`../../api/_shared/student-search.js`](../../api/_shared/student-search.js)
- [`../../api/_shared/instructor-student-scope.js`](../../api/_shared/instructor-student-scope.js)
- [`../../api/_shared/students-roster.js`](../../api/_shared/students-roster.js)
- [`../../src/features/students/utils/`](../../src/features/students/utils/)

## Shared helpers to reuse
- `useStudents`, `useClientProfiles`, `useGuardians`
- `createOrReuseClientProfile`, `createOrReuseGuardian`, `upsertClientGuardianLink`, `fetchPrimaryGuardianForClientProfile`
- Student validators/search helpers in [`../../api/_shared/student-validation.js`](../../api/_shared/student-validation.js) and [`../../api/_shared/student-search.js`](../../api/_shared/student-search.js)
- `normalizeTagIdsForWrite`, `normalizeTagCatalog`, `buildTagDisplayList`
- `updateStudentFromForm`, `changeStudentStatus`, `fetchStudentById` in [`../../src/features/students/api/students.js`](../../src/features/students/api/students.js) for student detail/status updates; keep edit modals on the shared PUT form path and header/suspend status actions on `changeStudentStatus`. Header status actions must verify with a fresh student read before showing success.
- The client status, API side: [`../../api/_shared/client-status.js`](../../api/_shared/client-status.js) (`withStatusToday`, `withEmbeddedStatusToday`, `applyStatusToday`, `setClientProfileStatus`, `clientStatusOnDate`, `loadClientStatusRows`). Screen side: `describeStudentStatus` and `splitTemplateParticipants` in [`../../src/features/students/utils/student-status.js`](../../src/features/students/utils/student-status.js).
- `saveFilterState`, `loadFilterState`
- `describeSchedule`, `formatDefaultTime`, `formatStudentName`

## Known patterns / do not reinvent
- **Contact rule.** A student needs their own phone unless a guardian is linked: `api/students-list` refuses with `phone_required_without_guardian`, and `api/students-bulk-create` reports the same code per row. Email is always optional. A guardian needs a first name, a valid Israeli phone (`invalid_phone` otherwise, `api/guardians`) and a relationship (`missing_guardian_phone` in the bulk import). With a guardian linked, the guardian's phone is the primary contact.
- Student responses are composed from `students` + `client_profiles` + optional guardian data; keep the merged shape consistent.
- **The roster list (`GET /api/students-list`) is filtered, sorted and paged in Postgres** by `public.list_students_roster` (`database/setup-sql.js`, "Students roster"), called through [`../../api/_shared/students-roster.js`](../../api/_shared/students-roster.js). The API then loads the full rows of that page only, each id list through `selectInChunks`. Add a new filter or sort order to the function, not as a JavaScript pass over every student.
  - **Why:** the old list sent every matching id in the request URL; from about 200 students Kong refused it (414) and the page returned 500.
  - **Rules it keeps:**
    - only students with a client profile;
    - status (`active` by default, `inactive`, `all`);
    - the first tag only;
    - search: the first term in a name, ID number, phone or email, and with several terms every term in the joined text; an anonymized profile's ID, phone and email never match;
    - the instructor's direct and group templates;
    - the primary schedule (the earliest day from Sunday, then time);
    - sort `schedule` (day, time, name; no template last) or `name`, with the Hebrew ICU collation; equal names by `created_at`, then id;
    - `limit` at most 100;
    - no `pagination` flag returns every row.
  - **Privileges:** the function is `SECURITY INVOKER`, granted to `service_role` only (`database/function-privileges.js`). The API authorises first (membership, role, the instructor scope) and passes `p_org_id`.
- Student writes are split between student fields and client-profile fields in [`../../api/students-list/index.js`](../../api/students-list/index.js); do not hand-merge updates in a new way.
- Client-profile-to-student promotion must copy `org_id` from `client_profiles` into `students`; `ensureStudentForClientProfile` in [`../../api/_shared/client-profiles.js`](../../api/_shared/client-profiles.js) is the shared path and must remain tenant-safe.
- **The client status is dated.** It lives in `client_settings_history` (key `status`, value "active" or "inactive" from an effective date; no row means active), not in a `client_profiles` column (migration 0008 removed `is_active`).
  - **Reading it:** API rows keep the `is_active` field the screens read, plus the next scheduled change (`status_next`, `status_next_on`). Annotate rows with `withStatusToday` or, for an embedded profile, `withEmbeddedStatusToday`; both read the `client_status_today` view (today in Asia/Jerusalem). A date other than today: `clientStatusOnDate` over `loadClientStatusRows` (all status rows of the org, paged; no id list).
  - **Changing it:** only through `public.set_client_profile_status` (`setClientProfileStatus`, or `applyStatusToday` for a change from today, such as the edit form, imports, the maintenance file and waiting-list matches). Never write the status rows directly.
  - **What a suspension does,** in one transaction: inactive from the date, and with a return date an "active" row on that date. Inside the range, every scheduled participant of the student that is not documented (no form submission or participant lock) is removed; a marked lesson, a waived absence included, always stays, and a lesson left with no participants is deleted. The student stays in their templates.
  - **What a return does:** "active from a date" is from that date onward, so it also removes a suspension scheduled ahead. The student is added back to the scheduled lessons of their templates from that date (participant rows and the legacy `lesson_templates.student_id`).
  - **Lesson generation** skips a student on the dates their client is inactive, legacy templates included, and reports them in `skipped_inactive_students`. A slot whose participants are all inactive is not created.
  - **Why:** a suspension needs a return date, and a past or future change must not rewrite lessons outside its range.
  - Suspending from the header or by saving the edit form as inactive goes through `SuspendStudentDialog`, one PATCH with the dates. Do not add an "inactive only" path that skips the lesson changes.
  - **Erasure** (`system-admin-pseudonymize`) needs a student inactive today with no scheduled return.
- **The personal price is dated** as well: `client_settings_history` key `price` (rule and helpers in [`80-finance-billing-payroll.md`](80-finance-billing-payroll.md) "Prices are dated too"); `students.special_rate` no longer exists. Write it only through `saveClientPriceVersion`.
- One-time customers stay in `client_profiles` and may remain non-students.
- A client is created to be reached: `POST /api/client-profiles` (the one create path, used by the one dialog `CreateClientProfileDialog.jsx`, from the one-time customers page and from the calendar) requires a phone or an email (`missing_contact`), and `PATCH` refuses an edit that removes the last of them.
- Instructors are scoped to their own students via lesson-template-derived IDs in [`../../api/_shared/instructor-student-scope.js`](../../api/_shared/instructor-student-scope.js).
  - **For the signed-in user, use `fetchStudentIdsForSignedInInstructor`** (or, when only the employee id is needed, `resolveActorInstructorId` in `api/_shared/calendar-editing.js`). The templates name the employee (`"Employees".id`), which is not the auth user id. `fetchStudentIdsByInstructor` takes an employee id.
  - **Why:** until 2026-12-01, `students-list`, `students-search` and `form-submissions` passed the user id, so an instructor saw no students and got 403 on their own student.
  - A user with no employee row in the organisation sees no students.
  - **Who sees every student:** `admin`, `owner` and `office` (`isAdminOrOffice`) in the roster list, a single student, `students-search` and the form submissions of a student; everyone else is scoped as an instructor. Owner decision, 2026-12-01: office manages the roster, so search follows the list.
  - **`students-search`** uses `list_students_roster` too (sorted by name, 25 candidates), then returns the first 8 in that order.
    - **Inactive students:** the same rule as the roster list. Managers find every student. An instructor finds an inactive student of their own templates only when the organisation setting `instructors_can_view_inactive_students` is `true` (`readInstructorsCanViewInactiveStudents`, `resolveSearchRosterStatus` in `api/_shared/students-roster.js`). When it is off or missing, they do not find one even by exact name.
    - **Anonymized profiles:** identity number, phone and email never match, even when an old value is still stored; the response is masked with `maskIfAnonymized`, at the top level and in `client_profile`.
  - **A student's form submissions** (`GET /api/form-submissions?student_id=`): an instructor's client profile is always the authorised student's own profile (`resolveStudentSubmissionsSubject`, [`../../api/_shared/submission-subject.js`](../../api/_shared/submission-subject.js)). Another `client_profile_id` is refused before anything is read.
- Roster pages persist filter state and reuse shared role helpers in [`../../src/features/students/utils/endpoints.js`](../../src/features/students/utils/endpoints.js).
- Roster rows may display `finance_payment_source` from `students-list`: active HMO authorization shows the provider as a small finance tag; no active HMO authorization is displayed as regular billing and is not an error state.
- Student detail lesson-balance displays must reuse backend-provided lesson-count buckets (`consumed_lessons`, `reserved_lessons`, `available_lessons_to_book`) rather than recomputing "lessons left" inside React components.
- Student detail and one-time-customer detail should share the same tabs-shell layout source where possible; differ by tab set/capabilities, not by inventing a separate page framework for each profile type.
- Student detail and one-time-customer detail headers should reuse the shared master-strip UI in [`../../src/components/ui/ProfileMasterStrip.jsx`](../../src/components/ui/ProfileMasterStrip.jsx); keep identity, KPI, and action layout aligned across both profile types, and only vary the data/actions passed into the strip.
- One-time customers use `client_profiles` as their canonical subject record and should reuse form-submission flows by `client_profile_id` rather than inventing a second forms-delivery path.
- When `session_reports_enabled` is on, student detail exposes the read-only "דוחות מפגשים" tab through [`../../src/features/students/components/StudentReportsTab.jsx`](../../src/features/students/components/StudentReportsTab.jsx). Its data must come from the org-scoped `session-reports` API and remain limited to internal lesson-anchored submissions; do not query all `form_submissions` as though every form were a session report.
