-- phase-scope: slice-5.15
-- Additive only: no existing row is read, changed or backfilled. bookings.monthly_price remains the price agreed at setup.
CREATE TABLE booking_price_revisions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  booking_id uuid NOT NULL,
  revision_no integer NOT NULL,
  effective_month date NOT NULL,
  monthly_price numeric(10,2) NOT NULL,
  previous_price numeric(10,2) NOT NULL,
  reason text NOT NULL,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT booking_price_revisions_pkey PRIMARY KEY (id),
  CONSTRAINT booking_price_revisions_number_check CHECK (revision_no > 0),
  CONSTRAINT booking_price_revisions_month_check CHECK (EXTRACT(DAY FROM effective_month) = 1),
  CONSTRAINT booking_price_revisions_amount_check CHECK (monthly_price > 0 AND previous_price >= 0),
  CONSTRAINT booking_price_revisions_reason_check CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
  CONSTRAINT booking_price_revisions_booking_id_organization_id_fkey FOREIGN KEY (booking_id, organization_id)
    REFERENCES bookings (id, organization_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT booking_price_revisions_created_by_user_id_fkey FOREIGN KEY (created_by_user_id)
    REFERENCES users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT booking_price_revisions_member_fkey FOREIGN KEY (organization_id, created_by_user_id)
    REFERENCES memberships (organization_id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX booking_price_revisions_booking_id_revision_no_key ON booking_price_revisions (booking_id, revision_no);
CREATE INDEX booking_price_revisions_organization_id_booking_id_idx ON booking_price_revisions (organization_id, booking_id);

-- History is append-only: a correction or cancellation is another row.
CREATE FUNCTION forbid_price_revision_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Price revision history cannot be changed or deleted' USING ERRCODE='23514';
END $$;
CREATE TRIGGER booking_price_revisions_immutable BEFORE UPDATE OR DELETE ON booking_price_revisions
 FOR EACH ROW EXECUTE FUNCTION forbid_price_revision_change();
CREATE TRIGGER booking_price_revisions_no_truncate BEFORE TRUNCATE ON booking_price_revisions
 FOR EACH STATEMENT EXECUTE FUNCTION forbid_price_revision_change();

-- Backstop: where a revision covers the billing month, a new or newly issued invoice must charge that price. The newest
-- revision starting on or before the month wins. Payments, discounts and waivers never change the amount, and a
-- cancellation is always allowed. Code that does not know about revisions therefore fails instead of billing the old price.
CREATE FUNCTION guard_price_revision_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE due numeric(10,2);
BEGIN
 IF TG_OP = 'UPDATE' THEN
   IF NEW.status = 'CANCELLED' OR (OLD.status <> 'DRAFT' AND NEW.status <> 'DRAFT'
     AND NEW.booking_id IS NOT DISTINCT FROM OLD.booking_id AND NEW.period_start=OLD.period_start AND NEW.amount=OLD.amount)
   THEN RETURN NEW; END IF;
 END IF;
 IF NEW.booking_id IS NULL THEN RETURN NEW; END IF;
 SELECT r.monthly_price INTO due FROM booking_price_revisions r
  WHERE r.organization_id=NEW.organization_id AND r.booking_id=NEW.booking_id AND r.effective_month <= NEW.period_start
  ORDER BY r.revision_no DESC LIMIT 1;
 IF FOUND AND NEW.amount <> due THEN
   RAISE EXCEPTION 'Invoice amount does not match the revised price for this billing month' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER invoices_price_revision_guard BEFORE INSERT OR UPDATE ON invoices
 FOR EACH ROW EXECUTE FUNCTION guard_price_revision_invoice();
