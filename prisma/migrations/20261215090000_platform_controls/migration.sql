-- phase-scope: slice-5.19
-- Additive only. Four defaulted columns on organizations (every existing hostel keeps every module and no limit) and one small
-- global table. No existing row is read, changed or backfilled; the bed limit is the existing bed_capacity column.
ALTER TABLE organizations
  ADD COLUMN disabled_modules text[] NOT NULL DEFAULT '{}',
  ADD COLUMN feature_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN property_limit integer,
  ADD COLUMN staff_limit integer,
  ADD CONSTRAINT organizations_feature_overrides_check CHECK (jsonb_typeof(feature_overrides) = 'object'),
  ADD CONSTRAINT organizations_property_limit_check CHECK (property_limit IS NULL OR property_limit >= 0),
  ADD CONSTRAINT organizations_staff_limit_check CHECK (staff_limit IS NULL OR staff_limit >= 0);

CREATE TABLE platform_feature_flags (
  key text NOT NULL,
  state text NOT NULL,
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_by_admin_id uuid,
  CONSTRAINT platform_feature_flags_pkey PRIMARY KEY (key),
  CONSTRAINT platform_feature_flags_key_check CHECK (key ~ '^[a-z][a-z0-9-]{2,63}$'),
  CONSTRAINT platform_feature_flags_state_check CHECK (state IN ('OFF', 'PILOT', 'BETA', 'ON')),
  CONSTRAINT platform_feature_flags_admin_fkey FOREIGN KEY (updated_by_admin_id)
    REFERENCES platform_admins (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
