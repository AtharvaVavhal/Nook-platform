-- phase-scope: slice-5.11
-- New unapplied migration. All 32 authoritative migrations remain byte-for-byte intact.
-- Fixed 30 calendar days in India from recording. No minimum stay or automatic penalty.
CREATE TYPE "VacatingNoticeStatus" AS ENUM ('PENDING','APPROVED','INSUFFICIENT_NOTICE','WAIVED','WITHDRAWN','COMPLETED');
CREATE TABLE vacating_notices (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 resident_id UUID NOT NULL, booking_id UUID NOT NULL, check_in_id UUID,
 submitted_at TIMESTAMPTZ(6) NOT NULL, received_at TIMESTAMPTZ(6), intended_departure_date DATE NOT NULL,
 notice_period_days INT NOT NULL DEFAULT 30 CHECK (notice_period_days=30), notice_completion_date DATE NOT NULL,
 status "VacatingNoticeStatus" NOT NULL DEFAULT 'PENDING',
 waiver_reason TEXT, waived_by UUID REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT, waived_at TIMESTAMPTZ(6),
 modification_requested_at TIMESTAMPTZ(6), modification_reason TEXT, modified_departure_date DATE,
 withdrawal_requested_at TIMESTAMPTZ(6), withdrawal_reason TEXT,
 entered_by UUID REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT, entered_at TIMESTAMPTZ(6), offline_reason TEXT,
 created_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
 FOREIGN KEY(resident_id,organization_id) REFERENCES residents(id,organization_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(booking_id,organization_id) REFERENCES bookings(id,organization_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 FOREIGN KEY(check_in_id,organization_id) REFERENCES check_ins(id,organization_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK (intended_departure_date > (submitted_at AT TIME ZONE 'Asia/Kolkata')::date),
 CHECK (notice_completion_date = (submitted_at AT TIME ZONE 'Asia/Kolkata')::date + 30),
 CHECK (received_at IS NULL OR (entered_by IS NOT NULL AND entered_at IS NOT NULL AND received_at<=entered_at AND offline_reason IS NOT NULL AND length(btrim(offline_reason)) BETWEEN 3 AND 500)),
 CHECK (status<>'WAIVED' OR (waived_by IS NOT NULL AND waived_at IS NOT NULL AND waiver_reason IS NOT NULL AND length(btrim(waiver_reason)) BETWEEN 3 AND 500))
);
CREATE UNIQUE INDEX unique_active_notice_per_booking ON vacating_notices(booking_id,organization_id) WHERE status IN ('PENDING','APPROVED','INSUFFICIENT_NOTICE','WAIVED');
CREATE INDEX ON vacating_notices(organization_id,resident_id);
CREATE INDEX ON vacating_notices(organization_id,status);
CREATE INDEX ON vacating_notices(organization_id,notice_completion_date);
CREATE INDEX ON vacating_notices(booking_id,organization_id);
CREATE INDEX ON vacating_notices(resident_id,booking_id,organization_id);
CREATE INDEX ON vacating_notices(entered_by);
CREATE FUNCTION vacating_notice_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'vacating notice history is retained' USING ERRCODE='23001'; END IF;
 IF NOT EXISTS(SELECT 1 FROM bookings b WHERE b.id=NEW.booking_id AND b.organization_id=NEW.organization_id AND b.resident_id=NEW.resident_id)
 OR (NEW.check_in_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM check_ins c WHERE c.id=NEW.check_in_id AND c.organization_id=NEW.organization_id AND c.booking_id=NEW.booking_id AND c.resident_id=NEW.resident_id)) THEN
 RAISE EXCEPTION 'notice stay context mismatch' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' THEN
 IF (NEW.organization_id,NEW.booking_id,NEW.resident_id,NEW.check_in_id,NEW.submitted_at,NEW.received_at,NEW.entered_by,NEW.entered_at,NEW.offline_reason) IS DISTINCT FROM (OLD.organization_id,OLD.booking_id,OLD.resident_id,OLD.check_in_id,OLD.submitted_at,OLD.received_at,OLD.entered_by,OLD.entered_at,OLD.offline_reason) THEN
 RAISE EXCEPTION 'notice origin is immutable' USING ERRCODE='23001'; END IF;
 IF OLD.status IN ('WITHDRAWN','COMPLETED') THEN RAISE EXCEPTION 'notice is no longer active' USING ERRCODE='23001'; END IF;
 END IF;
 NEW.updated_at=now(); RETURN NEW;
END; $$;
CREATE TRIGGER vacating_notice_context BEFORE INSERT OR UPDATE OR DELETE ON vacating_notices FOR EACH ROW EXECUTE FUNCTION vacating_notice_guard();
CREATE TRIGGER vacating_notice_no_truncate BEFORE TRUNCATE ON vacating_notices FOR EACH STATEMENT EXECUTE FUNCTION vacating_notice_guard();
CREATE FUNCTION vacating_notice_checkout() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE vacating_notices SET status='COMPLETED',updated_at=now() WHERE booking_id=NEW.booking_id AND organization_id=NEW.organization_id AND status IN ('PENDING','APPROVED','INSUFFICIENT_NOTICE','WAIVED'); RETURN NEW;
END; $$;
CREATE TRIGGER vacating_notice_checkout AFTER INSERT ON check_outs FOR EACH ROW EXECUTE FUNCTION vacating_notice_checkout();
