-- phase-scope: slice-5.21
-- Additive only: one new table, no existing row, column or constraint changed. A property has at most one profile, and a row
-- exists only when the address and official contact number are complete; a property without one keeps working as before.
-- logo_object_key is reserved for the later logo upload and nothing writes it yet.
CREATE TABLE "property_profiles" (
    "property_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "display_name" TEXT,
    "address_line1" TEXT NOT NULL,
    "address_line2" TEXT,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "pin_code" TEXT NOT NULL,
    "contact_phone" TEXT NOT NULL,
    "logo_object_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_by_user_id" UUID NOT NULL,
    CONSTRAINT "property_profiles_pkey" PRIMARY KEY ("property_id", "organization_id"),
    CONSTRAINT "property_profiles_display_name_check" CHECK ("display_name" IS NULL OR char_length(btrim("display_name")) BETWEEN 1 AND 100),
    CONSTRAINT "property_profiles_address_line1_check" CHECK (char_length(btrim("address_line1")) BETWEEN 5 AND 120),
    CONSTRAINT "property_profiles_address_line2_check" CHECK ("address_line2" IS NULL OR char_length(btrim("address_line2")) BETWEEN 1 AND 120),
    CONSTRAINT "property_profiles_city_check" CHECK (char_length(btrim("city")) BETWEEN 2 AND 60),
    CONSTRAINT "property_profiles_state_check" CHECK (char_length(btrim("state")) BETWEEN 2 AND 60),
    CONSTRAINT "property_profiles_pin_code_check" CHECK ("pin_code" ~ '^[1-9][0-9]{5}$'),
    CONSTRAINT "property_profiles_contact_phone_check" CHECK ("contact_phone" ~ '^\+?[0-9]{8,15}$')
);
ALTER TABLE "property_profiles" ADD CONSTRAINT "property_profiles_property_id_organization_id_fkey"
  FOREIGN KEY ("property_id", "organization_id") REFERENCES "properties"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "property_profiles" ADD CONSTRAINT "property_profiles_organization_id_fkey"
  FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "property_profiles" ADD CONSTRAINT "property_profiles_updated_by_user_id_fkey"
  FOREIGN KEY ("updated_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
