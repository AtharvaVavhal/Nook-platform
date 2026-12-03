-- phase-scope: slice-5.7
-- A drawing of each floor, as a draft and a published copy. It never changes rooms or beds themselves.

CREATE TABLE "hostel_layouts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "floor_id" UUID NOT NULL,
    "draft" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "published" JSONB,
    "published_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "hostel_layouts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "hostel_layouts_draft_size" CHECK (octet_length("draft"::text) <= 600000),
    CONSTRAINT "hostel_layouts_published_consistent" CHECK (("published" IS NULL) = ("published_at" IS NULL))
);
CREATE UNIQUE INDEX "hostel_layouts_floor_id_organization_id_key"
  ON "hostel_layouts"("floor_id", "organization_id");
ALTER TABLE "hostel_layouts" ADD CONSTRAINT "hostel_layouts_floor_fkey"
  FOREIGN KEY ("floor_id", "property_id", "organization_id") REFERENCES "floors"("id", "property_id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;
