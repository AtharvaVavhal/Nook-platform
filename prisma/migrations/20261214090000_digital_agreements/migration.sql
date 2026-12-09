-- phase-scope: slice-5.16
-- Additive only: no existing row is read, changed or backfilled, and no agreement or template row is created here.
-- A template is the hostel's own wording; an agreement is one frozen, issued copy for one booking.
CREATE TABLE agreement_templates (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  version_no integer NOT NULL,
  title text NOT NULL,
  clauses jsonb NOT NULL,
  retention_months integer,
  status text NOT NULL,
  content_sha256 text,
  created_by_user_id uuid NOT NULL,
  approved_by_user_id uuid,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  approved_at timestamptz(6),
  retired_at timestamptz(6),
  CONSTRAINT agreement_templates_pkey PRIMARY KEY (id),
  CONSTRAINT agreement_templates_version_check CHECK (version_no > 0),
  CONSTRAINT agreement_templates_title_check CHECK (char_length(btrim(title)) BETWEEN 3 AND 120),
  CONSTRAINT agreement_templates_clauses_check CHECK (jsonb_typeof(clauses) = 'array' AND jsonb_array_length(clauses) BETWEEN 1 AND 40),
  -- Empty means no retention policy has been approved yet. Nothing in Nook deletes an agreement automatically.
  CONSTRAINT agreement_templates_retention_check CHECK (retention_months IS NULL OR retention_months BETWEEN 1 AND 1200),
  CONSTRAINT agreement_templates_state_check CHECK (
    (status = 'DRAFT' AND approved_at IS NULL AND approved_by_user_id IS NULL AND content_sha256 IS NULL AND retired_at IS NULL)
    OR (status = 'APPROVED' AND approved_at IS NOT NULL AND approved_by_user_id IS NOT NULL AND content_sha256 ~ '^[0-9a-f]{64}$' AND retired_at IS NULL)
    OR (status = 'RETIRED' AND approved_at IS NOT NULL AND approved_by_user_id IS NOT NULL AND content_sha256 ~ '^[0-9a-f]{64}$' AND retired_at IS NOT NULL)
  ),
  CONSTRAINT agreement_templates_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT agreement_templates_created_by_fkey FOREIGN KEY (organization_id, created_by_user_id)
    REFERENCES memberships (organization_id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT agreement_templates_approved_by_fkey FOREIGN KEY (organization_id, approved_by_user_id)
    REFERENCES memberships (organization_id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX agreement_templates_organization_id_version_no_key ON agreement_templates (organization_id, version_no);
CREATE UNIQUE INDEX agreement_templates_id_organization_id_key ON agreement_templates (id, organization_id);
CREATE UNIQUE INDEX agreement_templates_one_draft ON agreement_templates (organization_id) WHERE status = 'DRAFT';
CREATE UNIQUE INDEX agreement_templates_one_approved ON agreement_templates (organization_id) WHERE status = 'APPROVED';

CREATE TABLE resident_agreements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  resident_id uuid NOT NULL,
  booking_id uuid NOT NULL,
  template_id uuid NOT NULL,
  agreement_no integer NOT NULL,
  status text NOT NULL,
  terms jsonb NOT NULL,
  document_key text NOT NULL,
  document_sha256 text NOT NULL,
  document_bytes integer NOT NULL,
  issued_by_user_id uuid NOT NULL,
  issued_at timestamptz(6) NOT NULL DEFAULT now(),
  supersedes_id uuid,
  superseded_at timestamptz(6),
  accepted_at timestamptz(6),
  accepted_by_account_id uuid,
  accepted_name text,
  withdrawn_at timestamptz(6),
  withdrawn_by_user_id uuid,
  withdraw_reason text,
  CONSTRAINT resident_agreements_pkey PRIMARY KEY (id),
  CONSTRAINT resident_agreements_number_check CHECK (agreement_no > 0),
  CONSTRAINT resident_agreements_terms_check CHECK (
    jsonb_typeof(terms) = 'object' AND terms ? 'monthlyRent' AND terms ? 'securityDeposit' AND terms ? 'noticePeriodDays'
  ),
  CONSTRAINT resident_agreements_document_check CHECK (
    document_key LIKE 'agreements/%' AND document_sha256 ~ '^[0-9a-f]{64}$' AND document_bytes > 0
  ),
  CONSTRAINT resident_agreements_name_check CHECK (accepted_name IS NULL OR char_length(btrim(accepted_name)) BETWEEN 3 AND 120),
  CONSTRAINT resident_agreements_reason_check CHECK (withdraw_reason IS NULL OR char_length(btrim(withdraw_reason)) BETWEEN 3 AND 500),
  CONSTRAINT resident_agreements_state_check CHECK (
    (status = 'ISSUED' AND accepted_at IS NULL AND accepted_by_account_id IS NULL AND accepted_name IS NULL
       AND withdrawn_at IS NULL AND superseded_at IS NULL)
    OR (status = 'ACCEPTED' AND accepted_at IS NOT NULL AND accepted_by_account_id IS NOT NULL AND accepted_name IS NOT NULL
       AND withdrawn_at IS NULL AND superseded_at IS NULL)
    OR (status = 'SUPERSEDED' AND superseded_at IS NOT NULL AND withdrawn_at IS NULL
       AND ((accepted_at IS NULL AND accepted_by_account_id IS NULL AND accepted_name IS NULL)
         OR (accepted_at IS NOT NULL AND accepted_by_account_id IS NOT NULL AND accepted_name IS NOT NULL)))
    OR (status = 'WITHDRAWN' AND withdrawn_at IS NOT NULL AND withdrawn_by_user_id IS NOT NULL AND withdraw_reason IS NOT NULL
       AND accepted_at IS NULL AND accepted_by_account_id IS NULL AND accepted_name IS NULL AND superseded_at IS NULL)
  ),
  CONSTRAINT resident_agreements_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES organizations (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_agreements_resident_id_organization_id_fkey FOREIGN KEY (resident_id, organization_id)
    REFERENCES residents (id, organization_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_agreements_booking_id_organization_id_fkey FOREIGN KEY (booking_id, organization_id)
    REFERENCES bookings (id, organization_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_agreements_template_id_organization_id_fkey FOREIGN KEY (template_id, organization_id)
    REFERENCES agreement_templates (id, organization_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_agreements_issued_by_fkey FOREIGN KEY (organization_id, issued_by_user_id)
    REFERENCES memberships (organization_id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_agreements_withdrawn_by_fkey FOREIGN KEY (organization_id, withdrawn_by_user_id)
    REFERENCES memberships (organization_id, user_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT resident_agreements_accepted_by_fkey FOREIGN KEY (accepted_by_account_id, organization_id)
    REFERENCES resident_accounts (id, organization_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX resident_agreements_booking_id_agreement_no_key ON resident_agreements (booking_id, agreement_no);
CREATE UNIQUE INDEX resident_agreements_id_organization_id_key ON resident_agreements (id, organization_id);
ALTER TABLE resident_agreements ADD CONSTRAINT resident_agreements_supersedes_fkey FOREIGN KEY (supersedes_id, organization_id)
  REFERENCES resident_agreements (id, organization_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
-- At most one agreement per booking is current. A new version replaces it in the same transaction.
CREATE UNIQUE INDEX resident_agreements_one_current ON resident_agreements (booking_id) WHERE status IN ('ISSUED', 'ACCEPTED');
CREATE INDEX resident_agreements_organization_id_resident_id_idx ON resident_agreements (organization_id, resident_id);
CREATE INDEX resident_agreements_organization_id_status_idx ON resident_agreements (organization_id, status);

-- Templates: a draft may change; an approved version never does and can only be retired by a newer approval.
CREATE FUNCTION guard_agreement_template_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Agreement templates cannot be deleted' USING ERRCODE='23514'; END IF;
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.version_no IS DISTINCT FROM OLD.version_no OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
   RAISE EXCEPTION 'Agreement template identity cannot be changed' USING ERRCODE='23514';
 END IF;
 IF OLD.status = 'DRAFT' THEN RETURN NEW; END IF;
 IF OLD.status = 'APPROVED' AND NEW.status = 'RETIRED'
    AND NEW.title IS NOT DISTINCT FROM OLD.title AND NEW.clauses IS NOT DISTINCT FROM OLD.clauses
    AND NEW.retention_months IS NOT DISTINCT FROM OLD.retention_months
    AND NEW.content_sha256 IS NOT DISTINCT FROM OLD.content_sha256
    AND NEW.approved_by_user_id IS NOT DISTINCT FROM OLD.approved_by_user_id
    AND NEW.approved_at IS NOT DISTINCT FROM OLD.approved_at THEN
   RETURN NEW;
 END IF;
 RAISE EXCEPTION 'An approved agreement template cannot be changed' USING ERRCODE='23514';
END $$;
CREATE TRIGGER agreement_templates_guard BEFORE UPDATE OR DELETE ON agreement_templates
 FOR EACH ROW EXECUTE FUNCTION guard_agreement_template_change();

CREATE FUNCTION forbid_agreement_truncate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Agreement records cannot be truncated' USING ERRCODE='23514';
END $$;
CREATE TRIGGER agreement_templates_no_truncate BEFORE TRUNCATE ON agreement_templates
 FOR EACH STATEMENT EXECUTE FUNCTION forbid_agreement_truncate();
CREATE TRIGGER resident_agreements_no_truncate BEFORE TRUNCATE ON resident_agreements
 FOR EACH STATEMENT EXECUTE FUNCTION forbid_agreement_truncate();

-- Backstop for issuing: code that does not know these rules fails instead of issuing an incomplete agreement.
CREATE FUNCTION guard_resident_agreement_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status <> 'ISSUED' THEN
   RAISE EXCEPTION 'A new agreement starts as issued' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM agreement_templates t
     WHERE t.id = NEW.template_id AND t.organization_id = NEW.organization_id AND t.status = 'APPROVED') THEN
   RAISE EXCEPTION 'Only an approved template version can be issued' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM bookings b
     WHERE b.id = NEW.booking_id AND b.organization_id = NEW.organization_id AND b.resident_id = NEW.resident_id
       AND b.financial_setup_pending = false AND b.monthly_price IS NOT NULL) THEN
   RAISE EXCEPTION 'The booking and its financial setup must be complete before an agreement is issued' USING ERRCODE='23514';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM resident_deposits d WHERE d.booking_id = NEW.booking_id AND d.organization_id = NEW.organization_id) THEN
   RAISE EXCEPTION 'The security deposit amount must be recorded before an agreement is issued' USING ERRCODE='23514';
 END IF;
 IF NEW.supersedes_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM resident_agreements p
     WHERE p.id = NEW.supersedes_id AND p.organization_id = NEW.organization_id AND p.booking_id = NEW.booking_id) THEN
   RAISE EXCEPTION 'A new version must replace an agreement of the same booking' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER resident_agreements_insert_guard BEFORE INSERT ON resident_agreements
 FOR EACH ROW EXECUTE FUNCTION guard_resident_agreement_insert();

-- Issued content and acceptance evidence never change. Only these moves are allowed:
-- issued to accepted, withdrawn or superseded; accepted to superseded.
CREATE FUNCTION guard_resident_agreement_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Agreements cannot be deleted' USING ERRCODE='23514'; END IF;
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.resident_id IS DISTINCT FROM OLD.resident_id OR NEW.booking_id IS DISTINCT FROM OLD.booking_id
    OR NEW.template_id IS DISTINCT FROM OLD.template_id OR NEW.agreement_no IS DISTINCT FROM OLD.agreement_no
    OR NEW.terms IS DISTINCT FROM OLD.terms OR NEW.document_key IS DISTINCT FROM OLD.document_key
    OR NEW.document_sha256 IS DISTINCT FROM OLD.document_sha256 OR NEW.document_bytes IS DISTINCT FROM OLD.document_bytes
    OR NEW.issued_by_user_id IS DISTINCT FROM OLD.issued_by_user_id OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
    OR NEW.supersedes_id IS DISTINCT FROM OLD.supersedes_id THEN
   RAISE EXCEPTION 'An issued agreement cannot be changed' USING ERRCODE='23514';
 END IF;
 IF OLD.accepted_at IS NOT NULL AND (NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
    OR NEW.accepted_by_account_id IS DISTINCT FROM OLD.accepted_by_account_id
    OR NEW.accepted_name IS DISTINCT FROM OLD.accepted_name) THEN
   RAISE EXCEPTION 'Acceptance evidence cannot be changed' USING ERRCODE='23514';
 END IF;
 IF (OLD.status = 'ISSUED' AND NEW.status IN ('ACCEPTED', 'WITHDRAWN', 'SUPERSEDED'))
    OR (OLD.status = 'ACCEPTED' AND NEW.status = 'SUPERSEDED') THEN
   RETURN NEW;
 END IF;
 RAISE EXCEPTION 'That agreement change is not allowed' USING ERRCODE='23514';
END $$;
CREATE TRIGGER resident_agreements_change_guard BEFORE UPDATE OR DELETE ON resident_agreements
 FOR EACH ROW EXECUTE FUNCTION guard_resident_agreement_change();
