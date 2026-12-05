-- Additive, no backfill: existing residents get a record only when they advance the introduction.
CREATE TABLE resident_onboardings (
  resident_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  step integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 1,
  profile_review text,
  profile_issue text,
  profile_reviewed_at timestamptz(6),
  terms_version text,
  privacy_version text,
  acknowledged_at timestamptz(6),
  completed_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT resident_onboardings_pkey PRIMARY KEY (resident_id, organization_id),
  CONSTRAINT resident_onboardings_resident_id_organization_id_fkey
    FOREIGN KEY (resident_id, organization_id) REFERENCES residents(id, organization_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_onboardings_organization_id_fkey
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_onboardings_progress_check CHECK (step BETWEEN 0 AND 5 AND version >= 1),
  CONSTRAINT resident_onboardings_profile_check CHECK ((
    (profile_review IS NULL AND profile_issue IS NULL AND profile_reviewed_at IS NULL AND step < 2)
    OR (profile_review = 'CONFIRMED' AND profile_issue IS NULL AND profile_reviewed_at IS NOT NULL)
    OR (profile_review = 'REPORTED' AND length(profile_issue) BETWEEN 3 AND 1000 AND profile_reviewed_at IS NOT NULL)
  ) IS TRUE),
  CONSTRAINT resident_onboardings_completion_check CHECK (
    (step < 5 AND completed_at IS NULL AND acknowledged_at IS NULL AND terms_version IS NULL AND privacy_version IS NULL)
    OR (step = 5 AND completed_at IS NOT NULL AND acknowledged_at IS NOT NULL AND terms_version IS NOT NULL AND privacy_version IS NOT NULL)
  )
);
CREATE INDEX resident_onboardings_organization_id_profile_review_idx ON resident_onboardings(organization_id, profile_review);
