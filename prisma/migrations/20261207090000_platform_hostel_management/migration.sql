-- phase-scope: slice-5.9
-- Superadmin hostel management. Additive: nullable columns and one defaulted flag. Existing hostels keep working
-- unchanged: not suspended, not awaiting activation, no billing floor.
ALTER TABLE "organizations"
    ADD COLUMN "pending_activation" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "suspended_at" TIMESTAMPTZ(6),
    ADD COLUMN "suspension_kind" TEXT,
    ADD COLUMN "suspension_reason" TEXT,
    ADD COLUMN "invoicing_from_month" TEXT,
    ADD COLUMN "contact_name" TEXT,
    ADD COLUMN "contact_phone" TEXT,
    ADD COLUMN "contact_email" TEXT,
    ADD COLUMN "city" TEXT,
    ADD COLUMN "bed_capacity" INTEGER;

ALTER TABLE "organizations"
    ADD CONSTRAINT "organizations_suspension_complete" CHECK (
        ("suspended_at" IS NULL AND "suspension_kind" IS NULL AND "suspension_reason" IS NULL)
        OR ("suspended_at" IS NOT NULL AND "suspension_kind" IS NOT NULL AND "suspension_reason" IS NOT NULL)),
    ADD CONSTRAINT "organizations_suspension_kind_valid" CHECK ("suspension_kind" IN ('COMMERCIAL', 'SECURITY')),
    ADD CONSTRAINT "organizations_invoicing_from_month_format" CHECK ("invoicing_from_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    ADD CONSTRAINT "organizations_bed_capacity_range" CHECK ("bed_capacity" BETWEEN 0 AND 10000);
