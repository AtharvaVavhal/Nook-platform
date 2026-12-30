-- Restore verification fingerprint. READ ONLY: catalog queries, counts, hashes and invariant counts; it changes nothing
-- and contains no personal data (only names, counts and hashes). It is run against the SOURCE database and against the
-- RESTORED database with the same settings, and the two outputs are compared line by line by restore-drill.sh.
--
-- Output: one line per fact, "section|key|value", sorted by the caller. Run as:
--   PGOPTIONS='-c default_transaction_read_only=on -c TimeZone=UTC' \
--     psql -X -q -At -F'|' -v ON_ERROR_STOP=1 [-v runtime_role=<role>] -f restore-verify.sql
--
-- Sections (compared as equal source == restored unless marked INFO):
--   ext, table, column, index, constraint, trigger, function, enum, rows, hash   structure and content
--   owner, acl, runtime_priv                                                       permissions (only meaningful if restored with ACLs)
--   ledger                                                                         finance invariants (count of violations; INFO + equality)
--   total                                                                          money totals

-- ------------------------------------------------------------------ structure
SELECT 'ext', extname, extversion FROM pg_extension;

SELECT 'table', c.relname, c.relkind::text
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p');

SELECT 'column', c.relname,
       md5(string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text || ':' ||
                      coalesce(pg_get_expr(d.adbin, d.adrelid), ''), ',' ORDER BY a.attnum))
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
 WHERE c.relkind IN ('r', 'p')
 GROUP BY c.relname;

SELECT 'index', indexname, md5(indexdef) FROM pg_indexes WHERE schemaname = 'public';

-- pg_dump/restore flattens the first nested AND group of a CHECK written with BETWEEN. Canonicalize only these exact
-- equivalent spellings (including their original bounds); preserve every other token so a changed bound, arithmetic
-- operator, OR, dropped clause or any other constraint still differs. restore-acl-verification.validate.sh restores a
-- copy of the migrated schema in CI and fails if a new constraint needs an entry here.
WITH equivalent(relation, name, original, restored) AS (VALUES
  ('public.resident_deposits', 'resident_deposits_money_valid',
   'CHECK ((((required_amount >= (0)::numeric) AND (required_amount <= 9999999999.99)) AND ',
   'CHECK (((required_amount >= (0)::numeric) AND (required_amount <= 9999999999.99) AND '),
  ('public.resident_onboardings', 'resident_onboardings_progress_check',
   'CHECK ((((step >= 0) AND (step <= 7)) AND ',
   'CHECK (((step >= 0) AND (step <= 7) AND '),
  ('public.resident_photos', 'resident_photos_size_check',
   'CHECK ((((bytes >= 1) AND (bytes <= 512000)) AND ',
   'CHECK (((bytes >= 1) AND (bytes <= 512000) AND ')
)
SELECT 'constraint', k.conrelid::regclass::text || '.' || k.conname,
       md5(CASE WHEN e.name IS NULL THEN pg_get_constraintdef(k.oid)
                ELSE replace(pg_get_constraintdef(k.oid), e.original, e.restored) END)
  FROM pg_constraint k
  LEFT JOIN equivalent e ON k.conrelid = to_regclass(e.relation) AND k.conname = e.name
 WHERE k.connamespace = 'public'::regnamespace;

-- the definition text does not say whether a trigger is enabled, so the state is part of the fact
SELECT 'trigger', tgrelid::regclass::text || '.' || tgname, md5(tgenabled::text || pg_get_triggerdef(oid))
  FROM pg_trigger
 WHERE NOT tgisinternal AND tgrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace);

SELECT 'function', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', md5(p.prosrc)
  FROM pg_proc p
 WHERE p.pronamespace = 'public'::regnamespace;

SELECT 'enum', t.typname, string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder)
  FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
 WHERE t.typnamespace = 'public'::regnamespace
 GROUP BY t.typname;

-- ------------------------------------------------------------------ content: exact row counts and content hashes
SELECT 'rows', c.relname,
       (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', c.relname), false, true, '')))[1]::text
  FROM pg_class c
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p');

-- A hash of every row of every table that has an "id" column (rows ordered by id, rendered as text in UTC).
SELECT 'hash', c.relname,
       (xpath('/row/c/text()', query_to_xml(
          format('SELECT md5(coalesce(string_agg(t::text, ''|'' ORDER BY t.id::text), '''')) AS c FROM public.%I t', c.relname),
          false, true, '')))[1]::text
  FROM pg_class c
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
   AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'id' AND NOT a.attisdropped);

-- ------------------------------------------------------------------ permissions
SELECT 'owner', c.relname, pg_get_userbyid(c.relowner)
  FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p');

SELECT 'acl', c.relname, md5(coalesce(c.relacl::text, ''))
  FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p');

-- What the application's runtime role may do on the sensitive tables (only when -v runtime_role=... is given).
\if :{?runtime_role}
SELECT 'runtime_priv', t.relname || '.' || p.priv,
       CASE WHEN has_table_privilege(:'runtime_role', format('public.%I', t.relname), p.priv) THEN 'yes' ELSE 'no' END
  FROM (VALUES ('audit_events'), ('payments'), ('payment_reversals'), ('invoice_adjustments'), ('invoice_voids'),
               ('invoices'), ('residents'), ('bookings'), ('sessions'), ('deposit_transactions'),
               ('booking_price_revisions'), ('resident_agreements'), ('platform_feature_flags'), ('backup_runs'),
               ('property_profiles')) AS t(relname)
  JOIN pg_class c ON c.relname = t.relname AND c.relnamespace = 'public'::regnamespace
  CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) AS p(priv);
\endif

-- ------------------------------------------------------------------ ledger consistency (violation counts)
-- Each line is the NUMBER of rows that break a rule. A healthy production database reports 0 everywhere except
-- ledger|cancelled_without_void, which counts legacy cancelled invoices that predate void records. In a test fixture
-- database these may be non-zero; the drill requires restored == source, and reports the absolute numbers.
WITH live_payments AS (
  SELECT p.invoice_id, sum(p.amount) AS cash
    FROM payments p
   WHERE NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = p.id)
   GROUP BY p.invoice_id
), adjustments AS (
  SELECT invoice_id, sum(amount) AS total FROM invoice_adjustments GROUP BY invoice_id
)
SELECT 'ledger', k, v FROM (
  SELECT 'paid_amount_drift' AS k, count(*)::text AS v
    FROM invoices i LEFT JOIN live_payments lp ON lp.invoice_id = i.id
   WHERE i.paid_amount <> coalesce(lp.cash, 0) - i.adjustment_total
  UNION ALL
  SELECT 'adjustment_total_drift', count(*)::text
    FROM invoices i LEFT JOIN adjustments a ON a.invoice_id = i.id
   WHERE i.adjustment_total <> coalesce(a.total, 0)
  UNION ALL
  SELECT 'status_contradicts_amounts', count(*)::text FROM invoices
   WHERE status NOT IN ('DRAFT', 'CANCELLED') AND NOT (
         (status = 'PAID' AND paid_amount = amount)
      OR (status = 'PARTIALLY_PAID' AND paid_amount < amount AND paid_amount + adjustment_total > 0)
      OR (status = 'ISSUED' AND paid_amount < amount AND paid_amount + adjustment_total <= 0)
      OR (status = 'OVERDUE' AND paid_amount < amount))
  UNION ALL
  SELECT 'negative_cash', count(*)::text FROM invoices WHERE paid_amount + adjustment_total < 0
  UNION ALL
  SELECT 'paid_exceeds_amount', count(*)::text FROM invoices WHERE paid_amount > amount
  UNION ALL
  SELECT 'partially_paid_without_live_payment', count(*)::text FROM invoices i
   WHERE i.status = 'PARTIALLY_PAID' AND NOT EXISTS (SELECT 1 FROM live_payments lp WHERE lp.invoice_id = i.id)
  UNION ALL
  -- only LIVE payments count: voiding requires every payment to be reversed first, so reversed payments legitimately
  -- remain on a voided invoice as history
  SELECT 'payments_on_draft_or_cancelled', count(*)::text FROM payments p JOIN invoices i ON i.id = p.invoice_id
   WHERE i.status IN ('DRAFT', 'CANCELLED')
     AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = p.id)
  UNION ALL
  SELECT 'draft_with_money', count(*)::text FROM invoices WHERE status = 'DRAFT' AND (paid_amount <> 0 OR adjustment_total <> 0)
  UNION ALL
  SELECT 'cancelled_with_money', count(*)::text FROM invoices WHERE status = 'CANCELLED' AND (paid_amount <> 0 OR adjustment_total <> 0)
  UNION ALL
  SELECT 'cancelled_without_void', count(*)::text FROM invoices i
   WHERE i.status = 'CANCELLED' AND NOT EXISTS (SELECT 1 FROM invoice_voids v WHERE v.invoice_id = i.id)
  UNION ALL
  SELECT 'duplicate_invoice_numbers', count(*)::text FROM (
    SELECT organization_id, number FROM invoices GROUP BY 1, 2 HAVING count(*) > 1) d
  UNION ALL
  SELECT 'reversals_without_payment', count(*)::text FROM payment_reversals r
   WHERE NOT EXISTS (SELECT 1 FROM payments p WHERE p.id = r.payment_id)
) x;

-- Security deposit: the stored totals on resident_deposits must equal the effective ledger (entries minus reversals; the
-- column is read through to_jsonb so that a database restored from before reversals existed still verifies). Every line is a COUNT of drifting deposits and must be 0.
-- Skipped on a database restored from before migration 20261128100000_security_deposit_v1.
SELECT to_regclass('public.deposit_transactions') IS NOT NULL AND to_regclass('public.resident_deposits') IS NOT NULL AS has_deposits \gset
\if :has_deposits
WITH sums AS (
  SELECT d.id,
         coalesce(sum(CASE WHEN to_jsonb(t)->>'reverses_transaction_id' IS NULL THEN t.amount ELSE -t.amount END) FILTER (WHERE t.type = 'COLLECTION'), 0) AS c,
         coalesce(sum(CASE WHEN to_jsonb(t)->>'reverses_transaction_id' IS NULL THEN t.amount ELSE -t.amount END) FILTER (WHERE t.type = 'DEDUCTION'), 0) AS d,
         coalesce(sum(CASE WHEN to_jsonb(t)->>'reverses_transaction_id' IS NULL THEN t.amount ELSE -t.amount END) FILTER (WHERE t.type = 'REFUND'), 0) AS r
    FROM resident_deposits d
    LEFT JOIN deposit_transactions t ON t.deposit_id = d.id AND t.organization_id = d.organization_id
   GROUP BY d.id
)
SELECT 'ledger', k, v FROM (
  SELECT 'deposit_collected_drift' AS k, count(*)::text AS v FROM resident_deposits d JOIN sums s ON s.id = d.id WHERE d.collected_amount <> s.c
  UNION ALL
  SELECT 'deposit_deducted_drift', count(*)::text FROM resident_deposits d JOIN sums s ON s.id = d.id WHERE d.deducted_amount <> s.d
  UNION ALL
  SELECT 'deposit_refunded_drift', count(*)::text FROM resident_deposits d JOIN sums s ON s.id = d.id WHERE d.refunded_amount <> s.r
  UNION ALL
  SELECT 'deposit_transactions_without_deposit', count(*)::text FROM deposit_transactions t
   WHERE NOT EXISTS (SELECT 1 FROM resident_deposits d WHERE d.id = t.deposit_id AND d.organization_id = t.organization_id)
) y;
\endif

-- ------------------------------------------------------------------ money totals
SELECT 'total', 'invoices_non_draft_amount', coalesce(sum(amount), 0)::text FROM invoices WHERE status NOT IN ('DRAFT', 'CANCELLED');
SELECT 'total', 'invoices_paid_amount', coalesce(sum(paid_amount), 0)::text FROM invoices WHERE status NOT IN ('DRAFT', 'CANCELLED');
SELECT 'total', 'invoices_adjustment_total', coalesce(sum(adjustment_total), 0)::text FROM invoices;
SELECT 'total', 'payments_amount', coalesce(sum(amount), 0)::text FROM payments;
SELECT 'total', 'reversed_payments_amount', coalesce(sum(p.amount), 0)::text
  FROM payments p WHERE EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = p.id);
SELECT 'total', 'per_organization_digest',
       md5(coalesce(string_agg(organization_id::text || ':' || s::text || ':' || c::text || ':' || a::text, '|' ORDER BY organization_id::text), ''))
  FROM (SELECT organization_id, sum(amount) s, sum(paid_amount) c, sum(adjustment_total) a
          FROM invoices WHERE status NOT IN ('DRAFT', 'CANCELLED') GROUP BY organization_id) t;
SELECT 'total', 'audit_events', count(*)::text FROM audit_events;
-- Prisma's migration table exists wherever `prisma migrate deploy` was used (always, in production). A database built
-- some other way (a scratch database) simply reports it as absent, identically for source and restored.
SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS has_migrations \gset
\if :has_migrations
SELECT 'total', 'migrations_applied', count(*)::text FROM _prisma_migrations WHERE finished_at IS NOT NULL;
SELECT 'total', 'migrations_unfinished', count(*)::text FROM _prisma_migrations WHERE finished_at IS NULL;
SELECT 'total', 'latest_migration', coalesce(max(migration_name), '') FROM _prisma_migrations;
\else
SELECT 'total', 'migrations_table', 'absent';
\endif

-- Notice history and policy must survive backup/restore with no tenant or date drift.
SELECT to_regclass('public.vacating_notices') IS NOT NULL AS has_notices \gset
\if :has_notices
SELECT 'ledger','notice_policy_drift',count(*)::text FROM vacating_notices
 WHERE notice_period_days<>30 OR notice_completion_date<>(submitted_at AT TIME ZONE 'Asia/Kolkata')::date+30;
SELECT 'ledger','notice_tenant_drift',count(*)::text FROM vacating_notices n
 WHERE NOT EXISTS(SELECT 1 FROM bookings b WHERE b.id=n.booking_id AND b.organization_id=n.organization_id AND b.resident_id=n.resident_id);
SELECT 'total','vacating_notices',count(*)::text FROM vacating_notices;
SELECT 'total','notice_history_digest',md5(coalesce(string_agg(to_jsonb(n)::text,'|' ORDER BY id),'')) FROM vacating_notices n;
\endif
