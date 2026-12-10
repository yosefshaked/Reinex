-- 0013_hmo_track_price_history
--
-- The HMO track amounts become dated (stage 7, owner decision 2026-12-10): the copay, the claim from
-- the fund and the student's amount after the quota move from hmo_provider_tracks into versions in
-- hmo_track_price_history, each in force from its date.
--
-- An authorization follows its track: an amount left empty is the track's amount on the lesson date.
-- Until now an authorization got a copy of the track's amounts when it was created, so a tariff change
-- never reached it. Here an authorization amount that equals its track's amount becomes empty (it
-- follows the track from now on), and an amount that differs stays the authorization's own. The first
-- track version is from 2000-01-01 with today's amounts, so no lesson changes its amount.
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.hmo_track_price_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id),
  track_id uuid NOT NULL REFERENCES public.hmo_provider_tracks(id) ON DELETE CASCADE,
  effective_date date NOT NULL,
  customer_charge_amount integer NOT NULL,
  insurer_claim_amount integer NOT NULL,
  post_coverage_customer_charge_amount integer NULL,
  notes text NULL,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hmo_track_price_history_amounts_check CHECK (
    customer_charge_amount >= 0
    AND insurer_claim_amount >= 0
    AND (post_coverage_customer_charge_amount IS NULL OR post_coverage_customer_charge_amount >= 0)
  )
);
ALTER TABLE public.hmo_track_price_history ENABLE ROW LEVEL SECURITY;

CREATE UNIQUE INDEX IF NOT EXISTS hmo_track_price_history_version_uidx
  ON public.hmo_track_price_history (org_id, track_id, effective_date);

ALTER TABLE public.hmo_authorizations
  ALTER COLUMN covered_customer_charge_amount DROP NOT NULL,
  ALTER COLUMN covered_customer_charge_amount DROP DEFAULT,
  ALTER COLUMN covered_insurer_claim_amount DROP NOT NULL,
  ALTER COLUMN covered_insurer_claim_amount DROP DEFAULT;

-- Only while the old track columns exist: a second run finds them gone and changes nothing.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hmo_provider_tracks' AND column_name = 'default_customer_charge_amount'
  ) THEN
    EXECUTE $sql$
      INSERT INTO public.hmo_track_price_history
        (org_id, track_id, effective_date, customer_charge_amount, insurer_claim_amount, post_coverage_customer_charge_amount)
      SELECT t.org_id, t.id, DATE '2000-01-01',
        COALESCE(t.default_customer_charge_amount, 0),
        COALESCE(t.default_insurer_claim_amount, 0),
        t.default_post_coverage_customer_charge_amount
      FROM public.hmo_provider_tracks t
      WHERE NOT EXISTS (
        SELECT 1 FROM public.hmo_track_price_history h WHERE h.org_id = t.org_id AND h.track_id = t.id
      )
    $sql$;

    EXECUTE $sql$
      UPDATE public.hmo_authorizations a
      SET covered_customer_charge_amount = CASE
            WHEN a.covered_customer_charge_amount = t.default_customer_charge_amount THEN NULL
            ELSE a.covered_customer_charge_amount END,
          covered_insurer_claim_amount = CASE
            WHEN a.covered_insurer_claim_amount = t.default_insurer_claim_amount THEN NULL
            ELSE a.covered_insurer_claim_amount END,
          post_coverage_customer_charge_amount = CASE
            WHEN a.post_coverage_customer_charge_amount = t.default_post_coverage_customer_charge_amount THEN NULL
            ELSE a.post_coverage_customer_charge_amount END
      FROM public.hmo_provider_tracks t
      WHERE t.id = a.provider_track_id
        AND t.org_id = a.org_id
    $sql$;
  END IF;
END $$;

ALTER TABLE public.hmo_provider_tracks DROP CONSTRAINT IF EXISTS hmo_provider_tracks_customer_charge_non_negative_check;
ALTER TABLE public.hmo_provider_tracks DROP CONSTRAINT IF EXISTS hmo_provider_tracks_insurer_claim_non_negative_check;
ALTER TABLE public.hmo_provider_tracks DROP CONSTRAINT IF EXISTS hmo_provider_tracks_post_coverage_customer_charge_non_negative_check;
ALTER TABLE public.hmo_provider_tracks
  DROP COLUMN IF EXISTS default_customer_charge_amount,
  DROP COLUMN IF EXISTS default_insurer_claim_amount,
  DROP COLUMN IF EXISTS default_post_coverage_customer_charge_amount;

INSERT INTO public.schema_migrations (version)
VALUES ('0013_hmo_track_price_history')
ON CONFLICT (version) DO NOTHING;

COMMIT;
