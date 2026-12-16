-- 0015_remove_claim_batches
--
-- The HMO claim batches are replaced by the submission pipeline (stage 7, S7): a line submitted to a
-- fund is a row in insurance_submissions (0014), and nothing is locked. Before the batch tables are
-- dropped, every batch item that was submitted (not draft, not cancelled) and names both its lesson
-- participant and its authorization becomes a submission, with the batch's submission time and
-- author (owner decision 2026-12-13: data moves by migration when the migration is simple). An item
-- whose participant already holds an active submission is skipped.
--
-- Then the claim_batch locks are deleted and the lock tables accept only 'manual_compliance_lock';
-- a correction blocked by a paid claim (status 'blocked', which changed nothing) is deleted, with
-- the blocked_by_paid_claim column; the claim dashboard tasks ('hmo_claim_submission',
-- 'calendar_correction_paid_claim_block') are deleted; hmo_invoice_batch_items,
-- hmo_invoice_batches and claim_batches are dropped. The claim charges on
-- hmo_provider accounts stay in ledger_transactions for the S8 cleanup, which removes every
-- lesson_charge row; payments received from a fund stay.
--
-- Safe to run more than once. On an existing database run 0014 and this file first, and
-- database/setup-sql.js after them (it re-creates the lesson RPCs without the claim_batch checks).
-- A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF to_regclass('public.hmo_invoice_batch_items') IS NOT NULL
     AND to_regclass('public.hmo_invoice_batches') IS NOT NULL THEN
    INSERT INTO public.insurance_submissions (org_id, lesson_participant_id, hmo_authorization_id, submitted_at, created_by)
    SELECT DISTINCT ON (item.org_id, item.lesson_participant_id)
      item.org_id,
      item.lesson_participant_id,
      item.hmo_authorization_id,
      COALESCE(batch.submitted_at, batch.issued_at, item.created_at),
      users.id
    FROM public.hmo_invoice_batch_items AS item
    JOIN public.hmo_invoice_batches AS batch
      ON batch.id = item.batch_id AND batch.org_id = item.org_id
    JOIN public.lesson_participants AS participant
      ON participant.id = item.lesson_participant_id AND participant.org_id = item.org_id
    JOIN public.hmo_authorizations AS authorization_row
      ON authorization_row.id = item.hmo_authorization_id AND authorization_row.org_id = item.org_id
    LEFT JOIN auth.users AS users
      ON users.id = batch.submitted_by
    WHERE item.status NOT IN ('draft', 'cancelled')
      AND batch.status NOT IN ('draft', 'cancelled')
    ORDER BY item.org_id, item.lesson_participant_id, COALESCE(batch.submitted_at, batch.issued_at, item.created_at) DESC
    ON CONFLICT (org_id, lesson_participant_id) WHERE voided_at IS NULL DO NOTHING;
  END IF;
END $$;

DELETE FROM public.instance_locks WHERE lock_source_type = 'claim_batch';
DELETE FROM public.participant_locks WHERE lock_source_type = 'claim_batch';

ALTER TABLE public.instance_locks DROP CONSTRAINT IF EXISTS instance_locks_source_type_check;
ALTER TABLE public.instance_locks
  ADD CONSTRAINT instance_locks_source_type_check CHECK (lock_source_type IN ('manual_compliance_lock'));
ALTER TABLE public.participant_locks DROP CONSTRAINT IF EXISTS participant_locks_source_type_check;
ALTER TABLE public.participant_locks
  ADD CONSTRAINT participant_locks_source_type_check CHECK (lock_source_type IN ('manual_compliance_lock'));

DELETE FROM public.calendar_instance_corrections WHERE status = 'blocked';
ALTER TABLE public.calendar_instance_corrections DROP CONSTRAINT IF EXISTS calendar_instance_corrections_status_check;
ALTER TABLE public.calendar_instance_corrections
  ADD CONSTRAINT calendar_instance_corrections_status_check CHECK (status IN ('previewed', 'applied'));
ALTER TABLE public.calendar_instance_corrections DROP COLUMN IF EXISTS blocked_by_paid_claim;

DELETE FROM public.dashboard_tasks
WHERE task_type IN ('hmo_claim_submission', 'calendar_correction_paid_claim_block');

DROP TABLE IF EXISTS public.hmo_invoice_batch_items;
DROP TABLE IF EXISTS public.hmo_invoice_batches;
DROP TABLE IF EXISTS public.claim_batches;

INSERT INTO public.schema_migrations (version)
VALUES ('0015_remove_claim_batches')
ON CONFLICT (version) DO NOTHING;

COMMIT;
