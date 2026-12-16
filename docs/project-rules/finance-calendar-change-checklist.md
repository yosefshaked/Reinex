# Finance + Calendar Change Checklist

Use this checklist before returning any change that touches calendar status, lesson generation, HMO authorization, billing policy, ledger rows, HMO submissions, or finance UI.

## Source Of Truth
- Billing math is live: `api/_shared/billing-calculation.js` (prices, HMO slots) over the facts of `api/_shared/billing-facts.js`. The ledger (`api/_shared/BillingLedgerService.js`) holds only money that moved.
- The HMO submission month is `api/_shared/hmo-pipeline.js`; only the submission is stored (`insurance_submissions`).
- Finance policy loading is in `api/_shared/employee-finance.js`.
- Calendar endpoints may orchestrate mutations, but must not calculate lesson prices or write ledger rows: a lesson's charge follows from its rows.
- Self-seeded backend workflow contracts live in `tests/finance-calendar-workflows.test.js`.
- Browser-driven end-to-end scenarios belong under `tests/automatic-tester/scripts/`.

## Required Questions
- Which participant statuses can this change affect: `scheduled`, `attended`, `no_show`, `cancelled_student`, `cancelled_clinic`?
- Does the preview read the same live engine as the wallet (`projectParticipantCharge` / `projectLessonCharges`)?
- Does the change write any billing row? It must not: only money that moved is written, through `BillingLedgerService`.
- If HMO coverage is involved, does a submitted line keep its slot, and does the pipeline flag a lesson changed after its submission?
- If a policy setting or a price changed, does it apply from its effective date only (dated settings and prices)?
- What stale-data risk remains after this change?

## Required Commands
Run these before handing back calendar/finance work:

```bash
npm run test:finance-calendar
npm run audit:finance-calendar:fixture
npm run lint:api
npm run lint:api-responses:strict-ux
npm run build
```

For a pre-beta release branch, prefer:

```bash
npm run verify:beta
```

## Expected Evidence In Final Answer
- Mention the affected billing source-of-truth function.
- List the important status transitions tested.
- List any skipped/locked behavior.
- State any remaining manual QA risk.
