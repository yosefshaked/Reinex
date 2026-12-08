# Local output

Everything in this folder stays on your machine: Git ignores it, except this README. Nothing here is deployed or read by CI.

| Folder | What goes there | Written by |
|---|---|---|
| `reports/automatic-tester/` | one `run-<timestamp>/` per tester run: `report.html` and screenshots | `node tests/automatic-tester/runner.js` |
| `backups/db-dump/` | one `<timestamp>/` per database dump: `schema.sql`, `data.sql`, `roles.sql` | `tools/backup/backup.py` |
| `data/` | local data files, such as CSV samples for imports | by hand |
| `data/amir-migration/` | reports, CSVs and import bundles from the legacy Access system | `tools/Amir-System-Migration` |
| `tmp/` | scratch files you can delete at any time | by hand |

Backups, dumps and data files can hold real personal data: never commit them, and do not share them outside the people who need them.
