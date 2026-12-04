-- Deposits whose stored totals differ from their history (entries minus reversals). Read only.
-- to_jsonb keeps the query valid on a database from before reversals existed.
WITH ledger AS (
  SELECT d.id,
    coalesce(sum(s.signed) FILTER (WHERE s.type = 'COLLECTION'), 0) AS collected,
    coalesce(sum(s.signed) FILTER (WHERE s.type = 'DEDUCTION'), 0) AS deducted,
    coalesce(sum(s.signed) FILTER (WHERE s.type = 'REFUND'), 0) AS refunded
  FROM resident_deposits d
  LEFT JOIN LATERAL (
    SELECT t.type,
      CASE WHEN to_jsonb(t)->>'reverses_transaction_id' IS NULL THEN t.amount ELSE -t.amount END AS signed
    FROM deposit_transactions t WHERE t.deposit_id = d.id AND t.organization_id = d.organization_id
  ) s ON true
  GROUP BY d.id
)
SELECT d.organization_id, d.id AS deposit_id,
  d.collected_amount::text AS stored_collected, l.collected::numeric(12,2)::text AS ledger_collected,
  d.deducted_amount::text AS stored_deducted, l.deducted::numeric(12,2)::text AS ledger_deducted,
  d.refunded_amount::text AS stored_refunded, l.refunded::numeric(12,2)::text AS ledger_refunded
FROM resident_deposits d JOIN ledger l ON l.id = d.id
WHERE (d.collected_amount, d.deducted_amount, d.refunded_amount) IS DISTINCT FROM (l.collected, l.deducted, l.refunded)
ORDER BY d.organization_id, d.id
