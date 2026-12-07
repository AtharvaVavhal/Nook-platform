-- Additive, for the unreleased Onboarding V2 only (nothing is backfilled; no existing resident changes).
--
-- 1. Guardian consent for a resident under 18, recorded by management against a document the hostel holds. The resident's own
--    acknowledgement (guardian_acknowledged_at) is kept separately and is never a substitute for it.
ALTER TABLE resident_profiles
  ADD COLUMN guardian_consent_recorded_at timestamptz(6),
  ADD COLUMN guardian_consent_recorded_by uuid,
  ADD COLUMN guardian_consent_reference text,
  ADD CONSTRAINT resident_profiles_guardian_consent_check CHECK (
    (guardian_consent_recorded_at IS NULL AND guardian_consent_recorded_by IS NULL AND guardian_consent_reference IS NULL)
    OR (guardian_consent_recorded_at IS NOT NULL AND guardian_consent_recorded_by IS NOT NULL
        AND char_length(guardian_consent_reference) BETWEEN 3 AND 200));

-- 2. Rollback safety. The previous release finishes onboarding at step 5. Allow a completed row at step 5 as well as step 7, so
--    that release keeps working against this schema if the application is ever rolled back. New code reports a completed row
--    as the last screen either way.
ALTER TABLE resident_onboardings DROP CONSTRAINT resident_onboardings_completion_check;
ALTER TABLE resident_onboardings ADD CONSTRAINT resident_onboardings_completion_check CHECK (
  (step < 7 AND completed_at IS NULL AND acknowledged_at IS NULL AND terms_version IS NULL AND privacy_version IS NULL)
  OR (step IN (5, 7) AND completed_at IS NOT NULL AND acknowledged_at IS NOT NULL AND terms_version IS NOT NULL AND privacy_version IS NOT NULL)
);
