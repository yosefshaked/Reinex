# Strict 5xx error tracking as a blocking CI check

## Resume here

No remaining implementation step. Strict tracking is enforced for this staging release. See [the registry](../index.csv) for overall status.

---

## Goal

Every 5xx response the API sends is tracked: its detail is saved in `error_events`, and the user gets a support code that support can find. A blocking CI check keeps it that way.

## Decisions already taken (owner)

1. **2026-11-24:** moving the error-tracking check to blocking enforcement is approved (restructure plan, 3.1 C2). The work is F2 (the runtime support-code bug), then F3 (strict static enforcement). F2 is done.
2. **2026-11-26:** F3.2–F3.6 are deferred until the repository restructure is finished. The cross-cutting fixes and the strict CI check wait. New or changed code follows the rule now.

## The mapping (F3.1, at `f21742d`)

- **The validator's findings:** `npm run lint:error-tracking` reports 276 untracked 5xx in 100 files (270 × 500, 5 × 501, 1 × 502). There are no `tracked-error-exempt` markers.
- **By handling** (a heuristic by enclosing function; confirm each site when fixing it):

  | Handling | Count | Fix |
  |---|---|---|
  | Before a client exists (`server_misconfigured`) | 94 | no event can be saved; see open question 1 |
  | A client is in scope | 139 | `respondTrackedError` |
  | Tracking is already attached | 12 | `respondTracked` or the file's tracked wrapper |
  | A handler that receives the client as a parameter, or `config`'s catch | 31 | `respondTrackedError` with that client |

- **What the validator misses** (untracked 5xx outside the 276):
  - **A status held in a variable:**
    - `ensureSystemAdmin` throws `statusCode: 500`, which 21 system-admin endpoints and both org-purge endpoints send with `respond(context, err.statusCode || 403, …)`.
    - `user-context` (4) and `users-me` (1) send `error.status || 500`.
    - `invite-load` (1).
    - `settings` (`mapped.status` 9, `cancelled.status` 1), `employee-rates` (1) and `employee-leave` (1).
    - `system-admin-backups` `result.status` (to confirm).
  - **A local responder:** `organizations` `jsonResponse(context, 500, …)` (2).
  - **Wrappers by name:** all 33 local `respond…Error` wrappers call a tracked helper today. The validator would also accept one that does not.
- **By area, for the F3.3 commits:**

  | Area | Literal findings | Hidden (variable status, local responder) |
  |---|---|---|
  | A: system-admin, org-purge | 63 | 23 |
  | H: org, auth, settings and the rest | 47 | 17 |
  | C: students and clients | 54 | 0 |
  | G: finance, employees, services | 37 | 2 |
  | D: documents and storage | 31 | 0 |
  | E: calendar and sessions | 25 | 0 |
  | F: forms and waiting list | 10 | 1 |
  | B: import, backup, restore | 9 | 0 |

- **Related findings at the time of the baseline:**
  - `org-purge/prepare` returns `detail: err?.message` in a 500, a response leak removed during the tracked-response migration.
  - `billing` maps an unknown exception to 400 `invalid_billing_action`, so an internal failure is neither a 5xx nor tracked.

## Implementation decisions

On 2026-12-01 the owner approved strict enforcement. Pre-client failures use the existing tracker with a null client, which logs once without issuing a support code. The checker uses the TypeScript syntax parser already in the lockfile. CI installs dependencies. The deployment build also uses strict mode.

## Subtasks

- [x] F3.2 and F3.4 — check response calls, computed statuses, assignments and wrapper bodies. CLI fixtures cover passing and failing cases.
- [x] F3.3 — migrate the eight API areas. The public contact form displays and copies the saved support code.
- [x] F3.5 — run the Error tracking job on pushes and pull requests to staging and main. The integrity report and build also enforce strict mode.
- [x] F3.6 — update the binding instructions and backend guide.

## Acceptance

- The tree after F3.3 passes `npm run lint:error-tracking:strict`: exit 0, 0 findings.
- A controlled invalid case (the F3.4 fixture) fails the check.
- After a push, GitHub runs the "Error tracking" job. It is recorded green on the valid tree and red on a controlled invalid commit (on a throwaway branch, never merged).
- **A failing job is not the same as a required check.** It blocks merging only if "Error tracking" is set as a required status check in the branch rules. That is a separate owner decision, like "Plan registry".

**Rollback:** revert per subtask. F3.5 is reverted alone if the workflow needs to be withdrawn.

## Progress log

- **2026-11-26, plan created.** F3.2–F3.6 and their acceptance moved here from the restructure plan's stage 3F, with the F3.1 mapping. Nothing in the API changed.

- **2026-12-01, local verification.** Strict scan: zero findings. On a local Functions host with an isolated PostgREST/PostgreSQL instance, a failed contact submission produced a 500. Chromium displayed and copied the same support code stored in the database. The finance suite ran 605 cases with zero failures (20 todo).

- **2026-12-01, CI acceptance.** [PR #76](https://github.com/yosefshaked/Reinex/pull/76) passed Error tracking. [Draft #77](https://github.com/yosefshaked/Reinex/pull/77) added a fixture with an untracked 503. The required check reported exactly one finding and exited 1. The draft was closed without merging. [Ruleset 28487353](https://github.com/yosefshaked/Reinex/rules/28487353) requires the GitHub Actions check for staging. The owner selected staging as the release target.
