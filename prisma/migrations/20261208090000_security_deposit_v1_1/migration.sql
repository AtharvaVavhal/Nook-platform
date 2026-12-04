-- phase-scope: slice-5.10
-- Security deposit v1.1: reversals, payment method, dates, notes, opening balances and a database-enforced ledger.
-- Additive. No historical row is changed. A reversal keeps the type and amount of its original and SUBTRACTS it:
-- it is a bookkeeping correction, never a record of money moving.

-- Refuse to install the totals rule over totals that already disagree: nothing is silently repaired.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM resident_deposits d
     WHERE (d.collected_amount, d.deducted_amount, d.refunded_amount) <> (
       SELECT coalesce(sum(t.amount) FILTER (WHERE t.type = 'COLLECTION'), 0),
              coalesce(sum(t.amount) FILTER (WHERE t.type = 'DEDUCTION'), 0),
              coalesce(sum(t.amount) FILTER (WHERE t.type = 'REFUND'), 0)
         FROM deposit_transactions t WHERE t.deposit_id = d.id AND t.organization_id = d.organization_id)
  ) THEN
    RAISE EXCEPTION 'deposit totals differ from history; investigate before migrating';
  END IF;
END
$$;

CREATE TYPE "DepositMethod" AS ENUM ('CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER');

ALTER TABLE "deposit_transactions"
  ADD COLUMN "reverses_transaction_id" UUID,
  ADD COLUMN "method" "DepositMethod",
  ADD COLUMN "transaction_date" DATE,
  ADD COLUMN "notes" TEXT,
  ADD COLUMN "opening_effective_date" DATE,
  ADD CONSTRAINT "deposit_transactions_notes_valid"
    CHECK ("notes" IS NULL OR length(btrim("notes")) BETWEEN 1 AND 500),
  -- A reversal needs a reason and claims no money movement: no method, no transaction date, not an opening entry.
  ADD CONSTRAINT "deposit_transactions_reversal_valid"
    CHECK ("reverses_transaction_id" IS NULL OR ("reason" IS NOT NULL AND "method" IS NULL
      AND "transaction_date" IS NULL AND "opening_effective_date" IS NULL)),
  ADD CONSTRAINT "deposit_transactions_method_valid"
    CHECK ("method" IS NULL OR ("type" <> 'DEDUCTION' AND "opening_effective_date" IS NULL));

CREATE UNIQUE INDEX "deposit_transactions_id_deposit_id_organization_id_key"
  ON "deposit_transactions"("id", "deposit_id", "organization_id");
CREATE UNIQUE INDEX "deposit_transactions_reverses_transaction_id_key"
  ON "deposit_transactions"("reverses_transaction_id");

-- Composite: a reversal can only point inside its own deposit and its own hostel.
ALTER TABLE "deposit_transactions" ADD CONSTRAINT "deposit_transactions_reversal_fkey"
  FOREIGN KEY ("reverses_transaction_id", "deposit_id", "organization_id")
  REFERENCES "deposit_transactions"("id", "deposit_id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION "deposit_reversal_must_match"() RETURNS trigger AS $$
BEGIN
  IF NEW.reverses_transaction_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM deposit_transactions o
     WHERE o.id = NEW.reverses_transaction_id AND o.deposit_id = NEW.deposit_id
       AND o.organization_id = NEW.organization_id AND o.type = NEW.type AND o.amount = NEW.amount
       AND o.reverses_transaction_id IS NULL
  ) THEN
    RAISE EXCEPTION 'a reversal must match one original entry of the same deposit, type and amount'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "deposit_transactions_reversal_match" BEFORE INSERT ON "deposit_transactions"
  FOR EACH ROW EXECUTE FUNCTION "deposit_reversal_must_match"();

-- Checked at COMMIT: stored totals must equal the effective history (entries minus reversals).
CREATE FUNCTION "deposit_totals_must_balance"() RETURNS trigger AS $$
DECLARE
  target UUID;
BEGIN
  IF TG_TABLE_NAME = 'resident_deposits' THEN target := NEW.id; ELSE target := NEW.deposit_id; END IF;
  IF EXISTS (
    SELECT 1 FROM resident_deposits d
     WHERE d.id = target AND (d.collected_amount, d.deducted_amount, d.refunded_amount) <> (
       SELECT
         coalesce(sum(CASE WHEN t.reverses_transaction_id IS NULL THEN t.amount ELSE -t.amount END) FILTER (WHERE t.type = 'COLLECTION'), 0),
         coalesce(sum(CASE WHEN t.reverses_transaction_id IS NULL THEN t.amount ELSE -t.amount END) FILTER (WHERE t.type = 'DEDUCTION'), 0),
         coalesce(sum(CASE WHEN t.reverses_transaction_id IS NULL THEN t.amount ELSE -t.amount END) FILTER (WHERE t.type = 'REFUND'), 0)
         FROM deposit_transactions t WHERE t.deposit_id = d.id AND t.organization_id = d.organization_id)
  ) THEN
    RAISE EXCEPTION 'deposit totals differ from history' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER "deposit_transactions_balance" AFTER INSERT ON "deposit_transactions"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "deposit_totals_must_balance"();
CREATE CONSTRAINT TRIGGER "resident_deposits_balance" AFTER INSERT OR UPDATE ON "resident_deposits"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "deposit_totals_must_balance"();
