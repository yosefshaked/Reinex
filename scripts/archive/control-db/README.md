# Control DB archive: two kept files

Every environment uses the one shared database (`database/setup-sql.js`); the separate Control DB and its scripts are gone. These two files stay only because code still calls a function that they define and the schema does not:

| File | Function | Called from | Tracked in |
|---|---|---|---|
| `control-db-auth-utils.sql` | `user_verification_state` | `api/invitations` (the invitee's account state) | [#66](https://github.com/yosefshaked/Reinex/issues/66) |
| `control-db-audit-log.sql` | `log_audit_event` | `api/storage-start-grace-period`, `api/storage-cleanup-expired` | [#67](https://github.com/yosefshaked/Reinex/issues/67) |

Do not run them against a database: they are the historical definitions for whoever fixes those issues. Delete each file when its issue is closed.
