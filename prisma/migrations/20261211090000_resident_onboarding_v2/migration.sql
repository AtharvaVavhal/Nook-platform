-- phase-scope: slice-5.14
-- Additive: three new tables and one defaulted column. No resident is backfilled; unknown stays unknown.
-- resident_onboardings is widened from six to eight screens. Completed rows stay completed (step 7); in-progress rows resume
-- after the profile review, so nobody lands on a screen they never saw.
ALTER TABLE organizations ADD COLUMN resident_photo_policy text NOT NULL DEFAULT 'OPTIONAL';
ALTER TABLE organizations ADD CONSTRAINT organizations_resident_photo_policy_check
  CHECK (resident_photo_policy IN ('OFF', 'OPTIONAL', 'REQUIRED'));

CREATE TABLE resident_profiles (
  resident_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  address_line1 text,
  address_line2 text,
  city text,
  district text,
  state text,
  pin_code text,
  country text,
  occupation text,
  institution text,
  course text,
  academic_year text,
  employer text,
  designation text,
  details_submitted_at timestamptz(6),
  details_verified_at timestamptz(6),
  details_verified_by uuid,
  guardian_name text,
  guardian_relation text,
  guardian_phone text,
  emergency_name text,
  emergency_relation text,
  emergency_phone text,
  emergency_same_as_guardian boolean NOT NULL DEFAULT false,
  extra_emergency_name text,
  extra_emergency_relation text,
  extra_emergency_phone text,
  contacts_submitted_at timestamptz(6),
  contacts_verified_at timestamptz(6),
  contacts_verified_by uuid,
  guardian_acknowledged_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT resident_profiles_pkey PRIMARY KEY (resident_id, organization_id),
  CONSTRAINT resident_profiles_resident_id_organization_id_fkey
    FOREIGN KEY (resident_id, organization_id) REFERENCES residents(id, organization_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_profiles_organization_id_fkey
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_profiles_occupation_check CHECK (occupation IS NULL OR occupation IN ('STUDENT', 'WORKING', 'OTHER')),
  CONSTRAINT resident_profiles_pin_check CHECK (pin_code IS NULL OR pin_code ~ '^[1-9][0-9]{5}$'),
  CONSTRAINT resident_profiles_phones_check CHECK (
    (guardian_phone IS NULL OR guardian_phone ~ '^\+91[6-9][0-9]{9}$')
    AND (emergency_phone IS NULL OR emergency_phone ~ '^\+91[6-9][0-9]{9}$')
    AND (extra_emergency_phone IS NULL OR extra_emergency_phone ~ '^\+91[6-9][0-9]{9}$')),
  CONSTRAINT resident_profiles_text_length_check CHECK (
    char_length(coalesce(address_line1, '')) <= 200 AND char_length(coalesce(address_line2, '')) <= 200
    AND char_length(coalesce(city, '')) <= 80 AND char_length(coalesce(district, '')) <= 80
    AND char_length(coalesce(state, '')) <= 80 AND char_length(coalesce(country, '')) <= 80
    AND char_length(coalesce(institution, '')) <= 160 AND char_length(coalesce(course, '')) <= 160
    AND char_length(coalesce(academic_year, '')) <= 40 AND char_length(coalesce(employer, '')) <= 160
    AND char_length(coalesce(designation, '')) <= 120
    AND char_length(coalesce(guardian_name, '')) <= 120 AND char_length(coalesce(guardian_relation, '')) <= 40
    AND char_length(coalesce(emergency_name, '')) <= 120 AND char_length(coalesce(emergency_relation, '')) <= 40
    AND char_length(coalesce(extra_emergency_name, '')) <= 120 AND char_length(coalesce(extra_emergency_relation, '')) <= 40),
  CONSTRAINT resident_profiles_verified_needs_submitted_check CHECK (
    (details_verified_at IS NULL OR details_submitted_at IS NOT NULL)
    AND (contacts_verified_at IS NULL OR contacts_submitted_at IS NOT NULL))
);

CREATE TABLE resident_profile_corrections (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  resident_id uuid NOT NULL,
  section text NOT NULL,
  message text NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  resolved_at timestamptz(6),
  resolved_by_user_id uuid,
  CONSTRAINT resident_profile_corrections_pkey PRIMARY KEY (id),
  CONSTRAINT resident_profile_corrections_resident_id_organization_id_fkey
    FOREIGN KEY (resident_id, organization_id) REFERENCES residents(id, organization_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_profile_corrections_organization_id_fkey
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_profile_corrections_section_check CHECK (section IN ('DETAILS', 'CONTACTS', 'PHOTO')),
  CONSTRAINT resident_profile_corrections_message_check CHECK (char_length(message) BETWEEN 3 AND 1000),
  CONSTRAINT resident_profile_corrections_resolution_check CHECK ((resolved_at IS NULL) = (resolved_by_user_id IS NULL))
);
CREATE INDEX resident_profile_corrections_open_idx
  ON resident_profile_corrections(organization_id, resident_id, resolved_at);

CREATE TABLE resident_photos (
  resident_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  object_key text NOT NULL,
  thumb_key text NOT NULL,
  bytes integer NOT NULL,
  thumb_bytes integer NOT NULL,
  width integer NOT NULL,
  height integer NOT NULL,
  sha256 text NOT NULL,
  guardian_consent_at timestamptz(6),
  uploaded_at timestamptz(6) NOT NULL DEFAULT now(),
  removed_at timestamptz(6),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT resident_photos_pkey PRIMARY KEY (resident_id, organization_id),
  CONSTRAINT resident_photos_resident_id_organization_id_fkey
    FOREIGN KEY (resident_id, organization_id) REFERENCES residents(id, organization_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_photos_organization_id_fkey
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_photos_size_check CHECK (bytes BETWEEN 1 AND 512000 AND thumb_bytes BETWEEN 1 AND 65536
    AND width BETWEEN 1 AND 512 AND height BETWEEN 1 AND 512),
  CONSTRAINT resident_photos_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT resident_photos_keys_check CHECK (object_key <> thumb_key AND char_length(object_key) <= 200 AND char_length(thumb_key) <= 200)
);

-- Eight screens. Completed rows stay completed; in-progress rows resume after the profile review.
ALTER TABLE resident_onboardings DROP CONSTRAINT resident_onboardings_progress_check;
ALTER TABLE resident_onboardings DROP CONSTRAINT resident_onboardings_completion_check;
UPDATE resident_onboardings SET step = 7 WHERE completed_at IS NOT NULL;
UPDATE resident_onboardings SET step = LEAST(step, 1) WHERE completed_at IS NULL;
ALTER TABLE resident_onboardings ADD CONSTRAINT resident_onboardings_progress_check CHECK (step BETWEEN 0 AND 7 AND version >= 1);
ALTER TABLE resident_onboardings ADD CONSTRAINT resident_onboardings_completion_check CHECK (
  (step < 7 AND completed_at IS NULL AND acknowledged_at IS NULL AND terms_version IS NULL AND privacy_version IS NULL)
  OR (step = 7 AND completed_at IS NOT NULL AND acknowledged_at IS NOT NULL AND terms_version IS NOT NULL AND privacy_version IS NOT NULL)
);
