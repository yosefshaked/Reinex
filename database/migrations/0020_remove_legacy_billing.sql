-- 0020_remove_legacy_billing
--
-- Stage 7 S8: what the live billing engine replaced is removed, after every reader is gone.
--   1. ledger_transactions holds money events only: the lesson_charge rows, including the claim
--      charges on hmo_provider accounts, and the reversals of lesson charges are deleted (a payment,
--      its reversal and a payment received from a fund stay). direction and effective_at become
--      required, from the old columns where empty; the old columns commitment_id, transaction_type,
--      usage_type, source_ref, posted_at and posted_at_migrated are dropped.
--   2. The commitments table, the lesson locks (instance_locks, participant_locks, their triggers)
--      and the correction flow (calendar_instance_corrections) are dropped (owner decision
--      2026-12-16), with dashboard_tasks (nothing creates a task since the claim batches went).
--   3. lesson_participants loses price_charged, pricing_breakdown and commitment_id;
--      lesson_instances loses is_closed, closed_reason, closed_by and closed_at; the participants'
--      metadata.workflow loses student_billing and hmo_claim (instructor_compensation stays: pay
--      reads it), and the lessons' metadata loses workflow_state.
--   4. The finance RPCs that wrote commitments and lesson charges, get_student_remaining_balance
--      and the commitment ownership trigger are dropped. client_profiles.is_active is dropped where
--      it is still present (migration 0008 moved it to client_settings_history).
--
-- Safe to run more than once. On an existing database run this file, then database/setup-sql.js
-- (it creates the ledger owner trigger and re-creates the history trigger of lesson_participants
-- without commitment_id). A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

-- history_log records the metadata change of a lesson with this actor (record_history reads it).
SELECT set_config('reinex.actor', 'system:migration_0020', true);

-- 1. The ledger keeps money events only ---------------------------------------------------------

DELETE FROM public.ledger_transactions AS reversal
USING public.ledger_transactions AS original
WHERE reversal.reverses_transaction_id = original.id
  AND original.source_type = 'lesson_charge';

DELETE FROM public.ledger_transactions WHERE source_type = 'lesson_charge';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ledger_transactions' AND column_name = 'transaction_type'
  ) THEN
    UPDATE public.ledger_transactions SET direction = transaction_type WHERE direction IS NULL;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ledger_transactions' AND column_name = 'posted_at'
  ) THEN
    UPDATE public.ledger_transactions SET effective_at = COALESCE(posted_at, created_at) WHERE effective_at IS NULL;
  END IF;
END $$;
UPDATE public.ledger_transactions SET effective_at = created_at WHERE effective_at IS NULL;

ALTER TABLE public.ledger_transactions
  ALTER COLUMN direction SET NOT NULL,
  ALTER COLUMN effective_at SET NOT NULL;
ALTER TABLE public.ledger_transactions DROP CONSTRAINT IF EXISTS ledger_transactions_direction_check;
ALTER TABLE public.ledger_transactions
  ADD CONSTRAINT ledger_transactions_direction_check CHECK (direction IN ('CREDIT', 'DEBIT'));

DROP TRIGGER IF EXISTS ledger_transactions_validate_commitment_ownership_trg ON public.ledger_transactions;
DROP FUNCTION IF EXISTS public.validate_ledger_commitment_ownership() RESTRICT;

ALTER TABLE public.ledger_transactions
  DROP COLUMN IF EXISTS commitment_id,
  DROP COLUMN IF EXISTS transaction_type,
  DROP COLUMN IF EXISTS usage_type,
  DROP COLUMN IF EXISTS source_ref,
  DROP COLUMN IF EXISTS posted_at,
  DROP COLUMN IF EXISTS posted_at_migrated;

-- 4. The functions that wrote commitments and lesson charges ------------------------------------

DROP FUNCTION IF EXISTS public.create_commitment_transfer_atomic(uuid, uuid, integer, uuid, uuid, uuid, text, integer, timestamptz, text, uuid) RESTRICT;
DROP FUNCTION IF EXISTS public.ensure_hmo_authorization_and_link_commitment(uuid, jsonb, uuid) RESTRICT;
DROP FUNCTION IF EXISTS public.create_commitment_and_ledger_entry(uuid, uuid, uuid, text, integer, integer, uuid, text, boolean, timestamptz, jsonb, uuid, uuid, uuid) RESTRICT;
DROP FUNCTION IF EXISTS public.update_commitment_and_record_delta(uuid, uuid, uuid, uuid, text, integer, integer, uuid, text, boolean, timestamptz, jsonb) RESTRICT;
DROP FUNCTION IF EXISTS public.batch_sync_lesson_ledger_entries(uuid, uuid, uuid, jsonb) RESTRICT;
DROP FUNCTION IF EXISTS public.get_student_remaining_balance(uuid, uuid) RESTRICT;

DO $$
DECLARE
  v_name text;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'create_commitment_transfer_atomic', 'ensure_hmo_authorization_and_link_commitment',
    'create_commitment_and_ledger_entry', 'update_commitment_and_record_delta',
    'batch_sync_lesson_ledger_entries', 'get_student_remaining_balance',
    'validate_ledger_commitment_ownership'
  ] LOOP
    IF EXISTS (
      SELECT 1 FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = v_name
    ) THEN
      RAISE EXCEPTION 'migration 0020: public.% still exists (another signature?)', v_name;
    END IF;
  END LOOP;
END $$;

-- 2. Locks, corrections, tasks and commitments ---------------------------------------------------

DROP TRIGGER IF EXISTS trg_lesson_instances_guard_locked ON public.lesson_instances;
DROP TRIGGER IF EXISTS trg_lesson_participants_guard_locked ON public.lesson_participants;
DROP FUNCTION IF EXISTS public.guard_lesson_instance_locked() RESTRICT;
DROP FUNCTION IF EXISTS public.guard_lesson_participant_locked() RESTRICT;

DROP TABLE IF EXISTS public.instance_locks;
DROP TABLE IF EXISTS public.participant_locks;
DROP TABLE IF EXISTS public.calendar_instance_corrections;
DROP TABLE IF EXISTS public.dashboard_tasks;

ALTER TABLE public.lesson_participants DROP CONSTRAINT IF EXISTS lesson_participants_commitment_id_fkey;
DROP TABLE IF EXISTS public.commitments;

-- 3. Lesson columns and metadata keys ------------------------------------------------------------

ALTER TABLE public.lesson_participants
  DROP COLUMN IF EXISTS price_charged,
  DROP COLUMN IF EXISTS pricing_breakdown,
  DROP COLUMN IF EXISTS commitment_id;

ALTER TABLE public.lesson_instances
  DROP COLUMN IF EXISTS is_closed,
  DROP COLUMN IF EXISTS closed_reason,
  DROP COLUMN IF EXISTS closed_by,
  DROP COLUMN IF EXISTS closed_at;

UPDATE public.lesson_participants
SET metadata = jsonb_set(metadata, '{workflow}', (metadata->'workflow') - 'student_billing' - 'hmo_claim')
WHERE jsonb_typeof(metadata->'workflow') = 'object'
  AND (metadata->'workflow') ?| ARRAY['student_billing', 'hmo_claim'];

UPDATE public.lesson_instances
SET metadata = metadata - 'workflow_state'
WHERE jsonb_typeof(metadata) = 'object' AND metadata ? 'workflow_state';

ALTER TABLE public.client_profiles DROP COLUMN IF EXISTS is_active;

INSERT INTO public.schema_migrations (version)
VALUES ('0020_remove_legacy_billing')
ON CONFLICT (version) DO NOTHING;

COMMIT;
