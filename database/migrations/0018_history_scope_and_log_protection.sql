-- 0018_history_scope_and_log_protection
--
-- Owner decisions 2026-12-22:
--   - history_log also tracks recurring templates, session reports, the pay facts and the HMO
--     submission fields that change in place (setup-sql.js creates the triggers);
--   - lesson_templates.supersedes_template_id is dropped: no code ever wrote or read it, and a
--     template's earlier states are now in history_log;
--   - the audit_log record is kept for at least 24 months (the Privacy Protection (Data Security)
--     Regulations, reg. 10): rows that set_audit_log_expiry gave a shorter expiry (1 year, or 90
--     days for diagnostic rows) get created_at + 24 months. setup-sql.js makes both logs
--     append-only and adds purge_expired_audit_log, which the nightly job runs.
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.lesson_templates DROP CONSTRAINT IF EXISTS lesson_templates_supersedes_template_id_fkey;
ALTER TABLE public.lesson_templates DROP COLUMN IF EXISTS supersedes_template_id;

-- protect_log_rows (when setup-sql.js already ran once) lets this update through.
SELECT set_config('reinex.log_maintenance', 'on', true);
UPDATE public.audit_log
SET expires_at = created_at + interval '24 months'
WHERE retention_category <> 'critical'
  AND (expires_at IS NULL OR expires_at < created_at + interval '24 months');

INSERT INTO public.schema_migrations (version)
VALUES ('0018_history_scope_and_log_protection')
ON CONFLICT (version) DO NOTHING;

COMMIT;
