# Backup tools

Two standalone tools for the database and the organisation backups. Run them from this folder.

- **`backup.py`** (or double-click `backup.bat`): an interactive `supabase db dump` of a Supabase database. Described below.
- **`verify-backup.cjs`**: checks that one organisation's encrypted backup in managed storage (`backups/<orgId>/<date>.enc`, written by `api/backup`) can be decrypted and holds a valid manifest. From the repository root: `node tools/backup/verify-backup.cjs <orgId> <YYYY-MM-DD>`. It reads the storage and the backup encryption settings from the environment, like the API.

## Database dump (`backup.py`)

Double-click `backup.bat` (or run `python backup.py` in this folder) to start the interactive backup tool.

## Prerequisites

| Tool | Install |
|------|---------|
| Python 3.8+ | https://www.python.org/downloads/ |
| Supabase CLI | `scoop install supabase` or `npm install -g supabase` |

## What it does

Uses [`supabase db dump`](https://supabase.com/docs/reference/cli/supabase-db-dump) to create a logical backup of your remote Supabase database.

## Interactive options

1. **Connection method**
   - `--linked` — uses a previously linked project (`supabase link --project-ref <ref>`)
   - `--db-url` — direct PostgreSQL connection string
   - Auto-link — enter a project ref and the tool runs `supabase link` for you

2. **Schema filter** — leave blank for all schemas, or specify e.g. `public,auth`

3. **Dump type**
   - Schema only (DDL — default)
   - Data only (`--data-only`)
   - Roles only (`--role-only`)
   - Full backup (all three, saved as separate files)

## Output

Backups are saved under `local/backups/db-dump/YYYY-MM-DD_HH-MM-SS/` at the repository root, which Git ignores (see `local/README.md`):

```
local/backups/db-dump/
  2026-05-25_14-30-00/
    schema.sql      ← table definitions, functions, policies …
    data.sql        ← row data (full backup only)
    roles.sql       ← cluster roles (full backup only)
```

## Notes

- The DB password for custom roles is **not** stored in schema dumps (Supabase security policy). Reset custom role passwords after restoring from a backup.
- Storage objects (files) are **not** included — only database metadata.
- For first-time use, link your project once: `supabase link --project-ref <your-ref>`. Run it in this folder: the CLI keeps the link in `tools/backup/supabase/`, which Git ignores.
