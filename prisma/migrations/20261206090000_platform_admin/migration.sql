-- phase-scope: slice-5.8
-- Superadmin foundation. Additive only: three new tables and three nullable columns. No existing row changes.
CREATE TABLE "platform_admins" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "password_change_required" BOOLEAN NOT NULL DEFAULT true,
    "temporary_password_expires_at" TIMESTAMPTZ(6),
    "temporary_password_used_at" TIMESTAMPTZ(6),
    "totp_secret_enc" TEXT,
    "totp_enrolled_at" TIMESTAMPTZ(6),
    "totp_last_step" BIGINT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "platform_admins_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_admins_email_normalized" CHECK ("email" = lower(btrim("email")) AND "email" <> ''),
    CONSTRAINT "platform_admins_status_valid" CHECK ("status" IN ('ACTIVE', 'DISABLED'))
);
CREATE UNIQUE INDEX "platform_admins_email_key" ON "platform_admins"("email");

CREATE TABLE "platform_sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "platform_admin_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "idle_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "absolute_expires_at" TIMESTAMPTZ(6) NOT NULL,
    -- NULL: the password was accepted but the second factor has not been; such a session grants only the MFA steps.
    "mfa_verified_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_reason" TEXT,
    CONSTRAINT "platform_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_sessions_token_hash_format" CHECK ("token_hash" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "platform_sessions_token_hash_key" ON "platform_sessions"("token_hash");
CREATE INDEX "platform_sessions_platform_admin_id_idx" ON "platform_sessions"("platform_admin_id");
ALTER TABLE "platform_sessions" ADD CONSTRAINT "platform_sessions_platform_admin_id_fkey"
    FOREIGN KEY ("platform_admin_id") REFERENCES "platform_admins"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE "platform_recovery_codes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "platform_admin_id" UUID NOT NULL,
    "code_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "used_at" TIMESTAMPTZ(6),
    CONSTRAINT "platform_recovery_codes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_recovery_codes_hash_format" CHECK ("code_hash" ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX "platform_recovery_codes_platform_admin_id_code_hash_key" ON "platform_recovery_codes"("platform_admin_id", "code_hash");
ALTER TABLE "platform_recovery_codes" ADD CONSTRAINT "platform_recovery_codes_platform_admin_id_fkey"
    FOREIGN KEY ("platform_admin_id") REFERENCES "platform_admins"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "audit_events" ADD COLUMN "platform_admin_id" UUID;
ALTER TABLE "audit_events" ADD CONSTRAINT "audit_events_platform_admin_id_fkey"
    FOREIGN KEY ("platform_admin_id") REFERENCES "platform_admins"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX "audit_events_platform_admin_id_occurred_at_idx" ON "audit_events"("platform_admin_id", "occurred_at");

-- Temporary owner/manager passwords: time limited and single use. NULL keeps the behaviour of passwords already issued.
ALTER TABLE "users" ADD COLUMN "temporary_password_expires_at" TIMESTAMPTZ(6),
    ADD COLUMN "temporary_password_used_at" TIMESTAMPTZ(6);
