-- phase-scope: slice-5.13
-- Existing configured bookings retain their billing behaviour. No financial values are backfilled.
ALTER TABLE bookings ALTER COLUMN end_date DROP NOT NULL;
ALTER TABLE bookings ALTER COLUMN monthly_price DROP NOT NULL;
ALTER TABLE bookings ADD COLUMN financial_setup_pending boolean NOT NULL DEFAULT false;
ALTER TABLE bookings ADD COLUMN billing_from_month date;
ALTER TABLE bookings ADD COLUMN financial_setup jsonb;
ALTER TABLE bookings ADD CONSTRAINT bookings_pending_finance_check
 CHECK ((financial_setup_pending AND monthly_price IS NULL AND billing_from_month IS NULL)
     OR (NOT financial_setup_pending AND monthly_price IS NOT NULL));
ALTER TABLE bookings ADD CONSTRAINT bookings_optional_end_check
 CHECK (end_date IS NULL OR (end_date AT TIME ZONE 'Asia/Kolkata')::date > (start_date AT TIME ZONE 'Asia/Kolkata')::date);
-- Backstop all invoice writers, including legacy unlinked invoices for a pending resident.
CREATE FUNCTION guard_pending_finance_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 -- Historical issued invoices remain settleable; only generation/reconfiguration/issuance is gated.
 IF TG_OP = 'UPDATE' THEN
   IF NEW.status = 'CANCELLED' OR (OLD.status <> 'DRAFT' AND NEW.status <> 'DRAFT'
     AND NEW.booking_id IS NOT DISTINCT FROM OLD.booking_id AND NEW.resident_id=OLD.resident_id
     AND NEW.organization_id=OLD.organization_id AND NEW.period_start=OLD.period_start AND NEW.amount=OLD.amount)
   THEN RETURN NEW; END IF;
 END IF;
 IF EXISTS (SELECT 1 FROM bookings b WHERE b.organization_id=NEW.organization_id
   AND ((NEW.booking_id IS NOT NULL AND b.id=NEW.booking_id)
     OR (NEW.booking_id IS NULL AND b.resident_id=NEW.resident_id AND b.status <> 'CANCELLED'))
   AND (b.financial_setup_pending OR (b.billing_from_month IS NOT NULL AND NEW.period_start < b.billing_from_month)))
 THEN RAISE EXCEPTION 'Financial setup pending or billing month not authorized' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER invoices_finance_readiness_guard BEFORE INSERT OR UPDATE ON invoices
 FOR EACH ROW EXECUTE FUNCTION guard_pending_finance_invoice();
