-- 0016_hmo_rejections
--
-- A partly paid HMO month (stage 7 S7, owner decisions 2026-12-16):
--   - a line the fund rejected keeps its insurance_submissions row with rejected_at, rejected_by and
--     rejection_reason. A rejected row is no longer active: it leaves the expected amount and frees
--     its slot. Its client charge is client_charge: 'copay' (the default) or 'full' (the regular
--     price). It is resolved as 'resubmitted' (a new active row is the new submission) or 'closed'
--     (it stays not paid, with a note);
--   - hmo_month_closures: a fund's service month closed with a gap (the amount and the reason),
--     allowed only when no rejected line of the month is open. A closure can be reopened (voided).
--
-- The active-row unique index now also excludes rejected rows.
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.insurance_submissions
  ADD COLUMN IF NOT EXISTS rejected_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS rejected_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS rejection_reason text NULL,
  ADD COLUMN IF NOT EXISTS client_charge text NOT NULL DEFAULT 'copay',
  ADD COLUMN IF NOT EXISTS resolution text NULL,
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS resolved_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resolution_note text NULL;

ALTER TABLE public.insurance_submissions DROP CONSTRAINT IF EXISTS insurance_submissions_client_charge_check;
ALTER TABLE public.insurance_submissions
  ADD CONSTRAINT insurance_submissions_client_charge_check CHECK (client_charge IN ('copay', 'full'));
ALTER TABLE public.insurance_submissions DROP CONSTRAINT IF EXISTS insurance_submissions_resolution_check;
ALTER TABLE public.insurance_submissions
  ADD CONSTRAINT insurance_submissions_resolution_check CHECK (
    resolution IS NULL OR (resolution IN ('resubmitted', 'closed') AND rejected_at IS NOT NULL)
  );

DROP INDEX IF EXISTS public.insurance_submissions_active_uidx;
CREATE UNIQUE INDEX insurance_submissions_active_uidx
  ON public.insurance_submissions (org_id, lesson_participant_id)
  WHERE voided_at IS NULL AND rejected_at IS NULL;

CREATE TABLE IF NOT EXISTS public.hmo_month_closures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id),
  hmo_provider_id uuid NOT NULL REFERENCES public.hmo_providers(id) ON DELETE RESTRICT,
  service_month date NOT NULL,
  gap_amount integer NOT NULL CHECK (gap_amount >= 0),
  reason text NOT NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  closed_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  voided_at timestamptz NULL,
  voided_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT hmo_month_closures_month_check CHECK (extract(day FROM service_month) = 1)
);

INSERT INTO public.schema_migrations (version)
VALUES ('0016_hmo_rejections')
ON CONFLICT (version) DO NOTHING;

COMMIT;
