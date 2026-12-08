# Reinex

A multi-tenant management system for therapeutic riding farms and clinics: scheduling, students and clients, billing and HMO claims, staff pay, forms and messaging. The interface is in Hebrew (right to left).

- **Frontend:** React and Vite, in `src/`.
- **API:** Azure Functions (Node, ESM), in `api/`.
- **Data:** one shared Supabase Postgres project; every tenant table carries `org_id`.

## Where to find things

| Looking for | Go to |
|---|---|
| The rules every change follows (people and agents) | [`AGENTS.md`](AGENTS.md), then the domain file in [`docs/project-rules/`](docs/project-rules/) |
| What the product must do, and the owner's decisions | [`docs/product/`](docs/product/README.md) |
| Research behind a rule (law, sources, measurements) | [`docs/research/`](docs/research/README.md) |
| Plans, their status, and where to continue | [`docs/plans/`](docs/plans/README.md) and [`docs/plans/index.csv`](docs/plans/index.csv) |
| The database schema and migrations | [`database/`](database/README.md) |
| Tests | colocated `*.test.js`, [`tests/`](tests/), [`tests/integration/`](tests/integration/), and the browser tester in [`tests/automatic-tester/`](tests/automatic-tester/) |
| Repository checks and standalone tools | `scripts/` (run through `package.json`), [`tools/`](tools/) |
| Local output (tester reports, backups, local data) | [`local/`](local/README.md), ignored by Git |
| The original product plan (history) | [`docs/archive/`](docs/archive/) |

## Running it locally

1. `npm install` in the repository root and in `api/`.
2. The API needs `api/local.settings.json` with the Supabase URL and keys. It is never committed.
3. Start the frontend with `npm run dev` (port 5173), and the API with `func start` in `api/` (port 7071).

## Checks

- `npm run lint`, `npm run lint:api`, `npm run lint:sql`, `npm run lint:doc-links` and `npm run lint:plans`.
- `npm run test:finance-calendar` runs the main Node test list.
- `npm run build` runs the build checks and the Vite build.
- Which check a change needs: [`AGENTS.md`](AGENTS.md), "After writing code — required validation".

Deployment is Azure Static Web Apps from `main` (`.github/workflows/`). A push or merge to `main` needs the owner's approval.

Security reports: [`SECURITY.md`](SECURITY.md).
