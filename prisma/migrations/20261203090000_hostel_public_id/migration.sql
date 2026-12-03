-- phase-scope: slice-5.5
-- A permanent, random, public identifier per hostel (organization), used only to name the hostel in its Resident Portal QR
-- link. It grants nothing. The volatile default gives every existing row its own value and covers every new row.
ALTER TABLE "organizations"
  ADD COLUMN "public_id" TEXT NOT NULL DEFAULT substr(replace((gen_random_uuid())::text, '-'::text, ''::text), 1, 12);

ALTER TABLE "organizations"
  ADD CONSTRAINT "organizations_public_id_format" CHECK ("public_id" ~ '^[0-9a-f]{12}$');

CREATE UNIQUE INDEX "organizations_public_id_key" ON "organizations"("public_id");

-- Printed QR codes carry this value, so it can never change once given.
CREATE FUNCTION "organizations_public_id_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW."public_id" IS DISTINCT FROM OLD."public_id" THEN
    RAISE EXCEPTION 'organizations.public_id is permanent' USING ERRCODE = '23001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "organizations_public_id_immutable" BEFORE UPDATE ON "organizations"
  FOR EACH ROW EXECUTE FUNCTION "organizations_public_id_immutable"();
