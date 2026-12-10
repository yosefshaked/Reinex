-- 0009_billing_policies_dated
--
-- The student billing policies are read as of the lesson's date, like the instructor earnings
-- policy (api/_shared/dated-settings.js). They move from "Settings" (one value per org and key) to
-- "SettingsHistory" (a version per org, key and effective date):
--   * billing_consumption_policy        - which participant outcomes charge the student
--   * hmo_non_attendance_billing_policy - what an HMO student who did not attend pays
-- Each organisation's current value becomes its first version, in force "since the beginning"
-- (2000-01-01, as 0003 did for the pay settings), and its row in "Settings" is deleted: a dated key
-- is never read from "Settings". Before this, saving the policy in Financials re-priced every marked
-- lesson with the new value; from now on a change applies from its effective date only.
--
-- Safe to run more than once. On an existing database run this file first and
-- database/setup-sql.js after it. A new database needs only setup-sql.js.

BEGIN;

CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY;

-- An organisation that already has versions of a key keeps them; its "Settings" row is a leftover.
INSERT INTO public."SettingsHistory" ("org_id", "key", "effective_date", "employee_id", "settings_value", "notes")
SELECT s."org_id", s."key", DATE '2000-01-01', NULL, s."settings_value", NULL
FROM public."Settings" s
WHERE s."key" IN ('billing_consumption_policy', 'hmo_non_attendance_billing_policy')
  AND s."settings_value" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public."SettingsHistory" h
    WHERE h."org_id" = s."org_id" AND h."key" = s."key" AND h."employee_id" IS NULL
  );

DELETE FROM public."Settings"
WHERE "key" IN ('billing_consumption_policy', 'hmo_non_attendance_billing_policy');

INSERT INTO public.schema_migrations (version)
VALUES ('0009_billing_policies_dated')
ON CONFLICT (version) DO NOTHING;

COMMIT;
