-- 0010_dated_prices
--
-- The price of a lesson is read as of the lesson's date (stage 7, owner decision 4): the customer's
-- own price on that date when there is one, otherwise the service price on that date.
--
--   * Service price: a new table, service_price_history (a version per org, service and effective
--     date, in agorot). Each service's "Services".default_customer_charge_amount becomes its first
--     version from 2000-01-01 ("since the beginning", as rates carried over), and the column and its
--     check are dropped.
--   * Customer price: client_settings_history gets the key 'price' ({"amount": <agorot>}, or
--     {"amount": null} for "no personal price from this date"). Each student's students.special_rate becomes the first
--     version of the student's client profile from 2000-01-01, and the column is dropped. The step
--     stops, rolling back, if a student with a special rate has no client profile.
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it (which adds the RLS policies and grants). A new database needs only
-- setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

-- 1. Service price -------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.service_price_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id),
  service_id uuid NOT NULL REFERENCES public."Services"(id) ON DELETE CASCADE,
  effective_date date NOT NULL,
  amount integer NOT NULL,
  notes text NULL,
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_price_history_amount_check CHECK (amount >= 0)
);
ALTER TABLE public.service_price_history ENABLE ROW LEVEL SECURITY;

CREATE UNIQUE INDEX IF NOT EXISTS service_price_history_version_uidx
  ON public.service_price_history (org_id, service_id, effective_date);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'Services' AND column_name = 'default_customer_charge_amount'
  ) THEN
    EXECUTE $sql$
      INSERT INTO public.service_price_history (org_id, service_id, effective_date, amount, notes)
      SELECT s.org_id, s.id, DATE '2000-01-01', s.default_customer_charge_amount, NULL
      FROM public."Services" s
      WHERE s.default_customer_charge_amount IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.service_price_history h
          WHERE h.org_id = s.org_id AND h.service_id = s.id
        )
    $sql$;
  END IF;
END $$;

ALTER TABLE public."Services" DROP CONSTRAINT IF EXISTS "Services_default_customer_charge_amount_non_negative_check";
ALTER TABLE public."Services" DROP CONSTRAINT IF EXISTS services_default_customer_charge_amount_non_negative_check;
ALTER TABLE public."Services" DROP COLUMN IF EXISTS default_customer_charge_amount;

-- 2. Customer price ------------------------------------------------------------------------------

ALTER TABLE public.client_settings_history DROP CONSTRAINT IF EXISTS client_settings_history_key_check;
ALTER TABLE public.client_settings_history
  ADD CONSTRAINT client_settings_history_key_check CHECK (setting_key IN ('status', 'price'));

ALTER TABLE public.client_settings_history DROP CONSTRAINT IF EXISTS client_settings_history_price_check;
ALTER TABLE public.client_settings_history
  ADD CONSTRAINT client_settings_history_price_check CHECK (
    setting_key <> 'price'
    OR (
      jsonb_typeof(settings_value) = 'object'
      AND settings_value ? 'amount'
      AND (
        settings_value->'amount' = 'null'::jsonb
        OR (
          jsonb_typeof(settings_value->'amount') = 'number'
          AND (settings_value->>'amount')::numeric >= 0
          AND (settings_value->>'amount')::numeric = trunc((settings_value->>'amount')::numeric)
        )
      )
    )
  );

DO $$
DECLARE
  v_orphans boolean;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'special_rate'
  ) THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.students WHERE special_rate IS NOT NULL AND client_profile_id IS NULL)'
      INTO v_orphans;
    IF v_orphans THEN
      RAISE EXCEPTION 'a student with a special rate has no client profile; link it before this migration';
    END IF;
    EXECUTE $sql$
      INSERT INTO public.client_settings_history (org_id, client_profile_id, setting_key, effective_date, settings_value, notes)
      SELECT s.org_id, s.client_profile_id, 'price', DATE '2000-01-01', jsonb_build_object('amount', s.special_rate), NULL
      FROM public.students s
      WHERE s.special_rate IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.client_settings_history h
          WHERE h.org_id = s.org_id AND h.client_profile_id = s.client_profile_id AND h.setting_key = 'price'
        )
    $sql$;
  END IF;
END $$;

ALTER TABLE public.students DROP COLUMN IF EXISTS special_rate;

INSERT INTO public.schema_migrations (version)
VALUES ('0010_dated_prices')
ON CONFLICT (version) DO NOTHING;

COMMIT;
