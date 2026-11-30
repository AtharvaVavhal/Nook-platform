-- P1.5 security deposit v1. Additive; no invoice/payment or historical migration changes.
CREATE TYPE "DepositTransactionType" AS ENUM ('COLLECTION', 'DEDUCTION', 'REFUND');

CREATE TABLE "resident_deposits" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "booking_id" UUID NOT NULL,
  "required_amount" DECIMAL(12,2) NOT NULL,
  "collected_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "deducted_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "refunded_amount" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "resident_deposits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "resident_deposits_money_valid" CHECK (
    "required_amount" BETWEEN 0 AND 9999999999.99 AND
    "collected_amount" BETWEEN 0 AND 9999999999.99 AND
    "deducted_amount" BETWEEN 0 AND 9999999999.99 AND
    "refunded_amount" BETWEEN 0 AND 9999999999.99 AND
    "collected_amount" <= "required_amount" AND
    "deducted_amount" + "refunded_amount" <= "collected_amount"
  ),
  CONSTRAINT "resident_deposits_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "resident_deposits_booking_id_organization_id_fkey" FOREIGN KEY ("booking_id", "organization_id") REFERENCES "bookings"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "resident_deposits_id_organization_id_key" ON "resident_deposits"("id", "organization_id");
CREATE UNIQUE INDEX "resident_deposits_booking_id_organization_id_key" ON "resident_deposits"("booking_id", "organization_id");

CREATE TABLE "deposit_transactions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "deposit_id" UUID NOT NULL,
  "type" "DepositTransactionType" NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "reason" TEXT,
  "reference" TEXT,
  "performed_by" UUID NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "request_hash" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "deposit_transactions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "deposit_transactions_amount_valid" CHECK ("amount" > 0 AND "amount" <= 9999999999.99),
  CONSTRAINT "deposit_transactions_reason_valid" CHECK (
    ("reason" IS NULL OR length(btrim("reason")) BETWEEN 3 AND 500) AND
    ("type" = 'COLLECTION' OR "reason" IS NOT NULL)
  ),
  CONSTRAINT "deposit_transactions_reference_valid" CHECK ("reference" IS NULL OR length(btrim("reference")) BETWEEN 1 AND 200),
  CONSTRAINT "deposit_transactions_key_valid" CHECK ("idempotency_key" ~ '^[A-Za-z0-9_.:-]{8,128}$'),
  CONSTRAINT "deposit_transactions_hash_valid" CHECK ("request_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "deposit_transactions_deposit_id_organization_id_fkey" FOREIGN KEY ("deposit_id", "organization_id") REFERENCES "resident_deposits"("id", "organization_id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "deposit_transactions_performed_by_fkey" FOREIGN KEY ("performed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "deposit_transactions_organization_id_performed_by_fkey" FOREIGN KEY ("organization_id", "performed_by") REFERENCES "memberships"("organization_id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "deposit_transactions_organization_id_idempotency_key_key" ON "deposit_transactions"("organization_id", "idempotency_key");
CREATE INDEX "deposit_transactions_organization_id_deposit_id_created_at_id_idx" ON "deposit_transactions"("organization_id", "deposit_id", "created_at", "id");

-- Ordinary invoker trigger, with no balance-changing capability or custom authorization.
CREATE FUNCTION "deposit_transactions_forbid_change"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'deposit transaction history is append-only' USING ERRCODE = '23001';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "deposit_transactions_immutable" BEFORE UPDATE OR DELETE ON "deposit_transactions"
  FOR EACH ROW EXECUTE FUNCTION "deposit_transactions_forbid_change"();
CREATE TRIGGER "deposit_transactions_no_truncate" BEFORE TRUNCATE ON "deposit_transactions"
  FOR EACH STATEMENT EXECUTE FUNCTION "deposit_transactions_forbid_change"();
