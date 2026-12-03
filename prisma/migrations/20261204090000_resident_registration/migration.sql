-- phase-scope: slice-5.6
-- Resident self-registration. An application is not a resident: nothing here counts toward beds or billing.

CREATE TABLE "registration_settings" (
    "organization_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "daily_code_limit" INTEGER NOT NULL DEFAULT 30,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "registration_settings_pkey" PRIMARY KEY ("organization_id"),
    CONSTRAINT "registration_settings_limit_valid" CHECK ("daily_code_limit" BETWEEN 1 AND 500)
);

CREATE TABLE "registration_applications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "phone_e164" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "details" JSONB NOT NULL DEFAULT '{}',
    "review_note" TEXT,
    "existing_resident_id" UUID,
    "resident_id" UUID,
    "approving_until" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 1,
    "submitted_at" TIMESTAMPTZ(6),
    "decided_at" TIMESTAMPTZ(6),
    "decided_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "registration_applications_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "registration_applications_status_valid" CHECK ("status" IN
      ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'CORRECTION_REQUIRED', 'APPROVED', 'REJECTED'))
);
-- One application per phone number and hostel: a returning applicant resumes it.
CREATE UNIQUE INDEX "registration_applications_organization_id_phone_e164_key"
  ON "registration_applications"("organization_id", "phone_e164");
CREATE INDEX "registration_applications_organization_id_status_idx"
  ON "registration_applications"("organization_id", "status");

CREATE TABLE "registration_codes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "phone_e164" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "registration_codes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "registration_codes_organization_id_phone_e164_idx"
  ON "registration_codes"("organization_id", "phone_e164", "created_at");

CREATE TABLE "registration_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "token_hash" TEXT NOT NULL,
    "organization_id" UUID NOT NULL,
    "phone_e164" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "registration_sessions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "registration_sessions_token_hash_key" ON "registration_sessions"("token_hash");

ALTER TABLE "registration_settings" ADD CONSTRAINT "registration_settings_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "registration_applications" ADD CONSTRAINT "registration_applications_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "registration_applications" ADD CONSTRAINT "registration_applications_resident_fkey"
  FOREIGN KEY ("resident_id", "organization_id") REFERENCES "residents"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "registration_applications" ADD CONSTRAINT "registration_applications_existing_resident_fkey"
  FOREIGN KEY ("existing_resident_id", "organization_id") REFERENCES "residents"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "registration_codes" ADD CONSTRAINT "registration_codes_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "registration_sessions" ADD CONSTRAINT "registration_sessions_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- The daily per-hostel allowance of codes to new numbers uses the existing sign-in throttle table.
ALTER TABLE "resident_auth_throttles" DROP CONSTRAINT "resident_auth_throttles_scope_valid";
ALTER TABLE "resident_auth_throttles" ADD CONSTRAINT "resident_auth_throttles_scope_valid" CHECK ("scope" IN
  ('OTP_REQUEST_PHONE', 'OTP_REQUEST_ADDRESS', 'OTP_COOLDOWN_PHONE', 'OTP_VERIFY_PHONE', 'OTP_VERIFY_ADDRESS', 'REG_DAILY_HOSTEL'));
