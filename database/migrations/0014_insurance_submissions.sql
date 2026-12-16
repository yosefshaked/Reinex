-- 0014_insurance_submissions
--
-- The HMO pipeline (stage 7 S7, owner decisions 2026-12-08 and 2026-12-13). A line submitted to the
-- fund is stored once, as a fact: the lesson participant, the authorization it was submitted against,
-- the date and who submitted it. Everything else (the amount, the instructor, the stage) is read live
-- from the lesson. A resubmission is a new row; a mark made by mistake is voided, not deleted.
--
-- The lines already submitted in claim batches move here: each submitted item (not draft, not
-- cancelled, in a batch that is not draft or cancelled) becomes one row, the latest per participant.
-- The batch tables are removed by a later migration, after their code is gone.
--
-- Also: service_month on ledger_transactions (the month of lessons an HMO payment pays for, stored as
-- the first day of that month), filled for the HMO payments already recorded against a batch; and
-- hmo_providers.requires_authorization_reference (a fund that needs the authorization number on every
-- line, such as Meuhedet).
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.insurance_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.organizations(id),
  lesson_participant_id uuid NOT NULL REFERENCES public.lesson_participants(id) ON DELETE RESTRICT,
  hmo_authorization_id uuid NOT NULL REFERENCES public.hmo_authorizations(id) ON DELETE RESTRICT,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  voided_at timestamptz NULL,
  voided_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.insurance_submissions ENABLE ROW LEVEL SECURITY;

CREATE UNIQUE INDEX IF NOT EXISTS insurance_submissions_active_uidx
  ON public.insurance_submissions (org_id, lesson_participant_id)
  WHERE voided_at IS NULL;
CREATE INDEX IF NOT EXISTS insurance_submissions_authorization_idx
  ON public.insurance_submissions (org_id, hmo_authorization_id);

ALTER TABLE public.ledger_transactions
  ADD COLUMN IF NOT EXISTS service_month date NULL;
ALTER TABLE public.ledger_transactions
  DROP CONSTRAINT IF EXISTS ledger_transactions_service_month_first_day_check;
ALTER TABLE public.ledger_transactions
  ADD CONSTRAINT ledger_transactions_service_month_first_day_check
  CHECK (service_month IS NULL OR service_month = date_trunc('month', service_month)::date);

ALTER TABLE public.hmo_providers
  ADD COLUMN IF NOT EXISTS requires_authorization_reference boolean NOT NULL DEFAULT false;

-- Only while the batch tables exist: after they are removed a second run changes nothing.
DO $$
BEGIN
  IF to_regclass('public.hmo_invoice_batch_items') IS NOT NULL
     AND to_regclass('public.hmo_invoice_batches') IS NOT NULL THEN
    EXECUTE $sql$
      INSERT INTO public.insurance_submissions
        (org_id, lesson_participant_id, hmo_authorization_id, submitted_at, created_by)
      SELECT DISTINCT ON (bi.org_id, bi.lesson_participant_id)
        bi.org_id,
        bi.lesson_participant_id,
        bi.hmo_authorization_id,
        COALESCE(b.submitted_at, b.issued_at, b.created_at),
        b.submitted_by
      FROM public.hmo_invoice_batch_items AS bi
      JOIN public.hmo_invoice_batches AS b
        ON b.id = bi.batch_id
       AND b.org_id = bi.org_id
      JOIN public.lesson_participants AS lp
        ON lp.id = bi.lesson_participant_id
      JOIN public.hmo_authorizations AS a
        ON a.id = bi.hmo_authorization_id
      WHERE bi.lesson_participant_id IS NOT NULL
        AND bi.hmo_authorization_id IS NOT NULL
        AND bi.status NOT IN ('draft', 'cancelled')
        AND b.status NOT IN ('draft', 'cancelled')
        AND NOT EXISTS (
          SELECT 1 FROM public.insurance_submissions AS s
          WHERE s.org_id = bi.org_id
            AND s.lesson_participant_id = bi.lesson_participant_id
            AND s.voided_at IS NULL
        )
      ORDER BY bi.org_id, bi.lesson_participant_id, COALESCE(b.submitted_at, b.issued_at, b.created_at) DESC
    $sql$;

    EXECUTE $sql$
      UPDATE public.ledger_transactions AS lt
      SET service_month = date_trunc('month', b.period_start)::date
      FROM public.hmo_invoice_batches AS b
      WHERE lt.source_type = 'hmo_invoice_payment'
        AND lt.service_month IS NULL
        AND lt.source_id = b.id
        AND b.org_id = lt.org_id
        AND b.period_start IS NOT NULL
    $sql$;
  END IF;
END $$;

INSERT INTO public.schema_migrations (version)
VALUES ('0014_insurance_submissions')
ON CONFLICT (version) DO NOTHING;

COMMIT;
