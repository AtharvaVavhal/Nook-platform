# Runbook: tenant composite-key migration (`20261101190000`)

**Status: PREPARED, NOT EXECUTED, NOT APPROVED FOR PRODUCTION.** This document describes how the migration would be run. It does not
authorise running it. Production execution needs a separate, explicit owner instruction (see `TENANT_COMPOSITE_KEY_MIGRATION_GO_NO_GO.md`).
Nothing in this runbook was executed against production. Every query and every behaviour described here was exercised only on disposable
PostgreSQL databases (see the "Evidence" notes in each section). Contains no passwords, URLs or connection strings; none may be added.

## A. Scope

| Item                                                                                               | Value                                                                                                                                                                                                                                                            |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migration                                                                                          | `prisma/migrations/20261101190000_tenant_composite_keys_phase_3_3_to_3_5/migration.sql`                                                                                                                                                                          |
| SHA-256 (must match `scripts/ci/g6b-migrations.json` and the `_prisma_migrations.checksum` column) | `6926135a839c888456564af6af8f69b91713de6d11c18a83c3aa4d10fe204f7a`                                                                                                                                                                                               |
| Position in history                                                                                | 11th of 25 migrations in the working tree (24 at `HEAD` `1b37564`; the 25th, `20261119100000_resident_otp_auth`, is not yet committed)                                                                                                                           |
| Purpose                                                                                            | Make the database itself refuse links that cross organisations: each of 13 relationships changes from `child.parent_id → parent.id` to `(child.parent_id, child.organization_id) → (parent.id, parent.organization_id)`, `ON DELETE RESTRICT ON UPDATE RESTRICT` |
| Child tables                                                                                       | `bookings`, `admissions`, `check_ins`, `check_outs`                                                                                                                                                                                                              |
| Parent tables                                                                                      | `residents`, `beds`, `bookings`, `admissions`, `check_ins`                                                                                                                                                                                                       |
| Tables locked while it runs                                                                        | all six: `residents`, `beds`, `bookings`, `admissions`, `check_ins`, `check_outs`                                                                                                                                                                                |
| Data changes                                                                                       | none (no row is inserted, updated or deleted)                                                                                                                                                                                                                    |

### The 13 relationships

| #   | Child column             | New composite foreign key                                             | Constraint created                            | Superseded (dropped)                   | Parent unique key it needs                                     |
| --- | ------------------------ | --------------------------------------------------------------------- | --------------------------------------------- | -------------------------------------- | -------------------------------------------------------------- |
| 1   | `bookings.resident_id`   | `(resident_id, organization_id)` → `residents(id, organization_id)`   | `bookings_resident_id_organization_id_fkey`   | replaces `bookings_resident_id_fkey`   | residents_id_organization_id_key (exists since 20261101130000) |
| 2   | `bookings.bed_id`        | `(bed_id, organization_id)` → `beds(id, organization_id)`             | `bookings_bed_id_organization_id_fkey`        | replaces `bookings_bed_id_fkey`        | beds_id_organization_id_key (created by this migration)        |
| 3   | `admissions.booking_id`  | `(booking_id, organization_id)` → `bookings(id, organization_id)`     | `admissions_booking_id_organization_id_fkey`  | replaces `admissions_booking_id_fkey`  | bookings_id_organization_id_key (exists since 20261101130000)  |
| 4   | `admissions.resident_id` | `(resident_id, organization_id)` → `residents(id, organization_id)`   | `admissions_resident_id_organization_id_fkey` | replaces `admissions_resident_id_fkey` | residents_id_organization_id_key (exists)                      |
| 5   | `admissions.bed_id`      | `(bed_id, organization_id)` → `beds(id, organization_id)`             | `admissions_bed_id_organization_id_fkey`      | replaces `admissions_bed_id_fkey`      | beds_id_organization_id_key (this migration)                   |
| 6   | `check_ins.admission_id` | `(admission_id, organization_id)` → `admissions(id, organization_id)` | `check_ins_admission_id_organization_id_fkey` | replaces `check_ins_admission_id_fkey` | admissions_id_organization_id_key (this migration)             |
| 7   | `check_ins.resident_id`  | `(resident_id, organization_id)` → `residents(id, organization_id)`   | `check_ins_resident_id_organization_id_fkey`  | replaces `check_ins_resident_id_fkey`  | residents_id_organization_id_key (exists)                      |
| 8   | `check_ins.bed_id`       | `(bed_id, organization_id)` → `beds(id, organization_id)`             | `check_ins_bed_id_organization_id_fkey`       | replaces `check_ins_bed_id_fkey`       | beds_id_organization_id_key (this migration)                   |
| 9   | `check_ins.booking_id`   | `(booking_id, organization_id)` → `bookings(id, organization_id)`     | `check_ins_booking_id_organization_id_fkey`   | replaces `check_ins_booking_id_fkey`   | bookings_id_organization_id_key (exists)                       |
| 10  | `check_outs.check_in_id` | `(check_in_id, organization_id)` → `check_ins(id, organization_id)`   | `check_outs_check_in_id_organization_id_fkey` | replaces `check_outs_check_in_id_fkey` | check_ins_id_organization_id_key (this migration)              |
| 11  | `check_outs.resident_id` | `(resident_id, organization_id)` → `residents(id, organization_id)`   | `check_outs_resident_id_organization_id_fkey` | replaces `check_outs_resident_id_fkey` | residents_id_organization_id_key (exists)                      |
| 12  | `check_outs.bed_id`      | `(bed_id, organization_id)` → `beds(id, organization_id)`             | `check_outs_bed_id_organization_id_fkey`      | replaces `check_outs_bed_id_fkey`      | beds_id_organization_id_key (this migration)                   |
| 13  | `check_outs.booking_id`  | `(booking_id, organization_id)` → `bookings(id, organization_id)`     | `check_outs_booking_id_organization_id_fkey`  | replaces `check_outs_booking_id_fkey`  | bookings_id_organization_id_key (exists)                       |

All 13 child columns, every `organization_id`, and every parent `id` are `NOT NULL` (catalogue-verified), so PostgreSQL's default `MATCH SIMPLE`
cannot be bypassed with a NULL. This is a precondition: if any of these columns were ever made nullable, a composite FK would no longer imply the old
single-column FK (a NULL organisation would skip the check entirely). Pre-check 04 enforces it.

### The six unique indexes it creates

| Index                                        | Columns                           | Needed as an FK target?                                              |
| -------------------------------------------- | --------------------------------- | -------------------------------------------------------------------- |
| `admissions_id_organization_id_key`          | `(id, organization_id)`           | yes (used by `check_ins → admissions` and later migrations)          |
| `beds_id_organization_id_key`                | `(id, organization_id)`           | yes (7 foreign keys at 25 migrations)                                |
| `check_ins_id_organization_id_key`           | `(id, organization_id)`           | yes                                                                  |
| `admissions_booking_id_organization_id_key`  | `(booking_id, organization_id)`   | **no**: redundant with `admissions_booking_id_key`; no FK targets it |
| `check_ins_admission_id_organization_id_key` | `(admission_id, organization_id)` | **no**: redundant with `check_ins_admission_id_key`                  |
| `check_outs_check_in_id_organization_id_key` | `(check_in_id, organization_id)`  | **no**: redundant with `check_outs_check_in_id_key`                  |

The three redundant indexes are kept (not removed by this runbook). Measured cost: about 72 MB at 1 million rows per table, and roughly +69% insert time
on a 500,000-row micro-benchmark. Negligible at pilot volume; a cleanup would be a separate, separately reviewed migration.

### Expected schema change (catalogue diff on the exact CI image)

Removed: 13 single-column foreign keys. Added: 13 composite foreign keys and 6 unique indexes. **No** column, type, nullability, default, trigger, function,
table or sequence changes. Unaffected on purpose: `admissions → properties` and `admissions → rooms` (single-column, `ON DELETE SET NULL`), every
`organization_id → organizations` foreign key, and every table and relationship introduced by later migrations.

## B. Pre-migration checks (all read-only)

Run every query below in a session that cannot write:

```sh
PGOPTIONS='-c default_transaction_read_only=on' psql "<target connection, supplied by the operator at run time>" -X -q -v ON_ERROR_STOP=1 -f <file>.sql
```

Record each output in the change record. **The runbook fails closed: if check 03 reports any cross-organisation row, STOP. Do not run the migration and do
not repair data without a separate owner-approved change.** Stop as well if any other check deviates from its stated expectation.

> **Which state is the target in?** Documentation in this repository (`docs/production/DEPLOYMENT_EXECUTION_STATUS.md`, updated 2026-11-16, internal,
> uncommitted) records the production PostgreSQL as having **no `nook` database, no application tables and no data**. That was **not re-verified for this
> runbook**. Two scenarios follow; identify which one applies on the day.
>
> - **Scenario 1: existing data** (migrations up to `20261101170000` applied, tables populated). Run checks 01 to 09 in full.
> - **Scenario 2: empty database** (initial `prisma migrate deploy` of the whole chain). Checks 02 to 06 cannot run before the tables exist; run 01, 07, 08, 09 before
>   starting, and 02 to 06 and 20 after. With empty tables the preflight, lock and duration risks are nil, but the failure-recovery behaviour in section E still applies to
>   every migration in the chain.

### 01 Target identity and version

Compare every value with the approved change record. Mismatch means STOP.

```sql
-- 01 Target identity and version (read-only). Compare every value with the approved change record before continuing.
SELECT current_database() AS database, current_user AS connected_as, session_user AS session_as,
       inet_server_port() AS port, pg_is_in_recovery() AS in_recovery,
       current_setting('server_version') AS server_version, current_setting('ssl') AS ssl,
       pg_postmaster_start_time() AS postmaster_started;
SELECT version();
SELECT pg_size_pretty(pg_database_size(current_database())) AS database_size;
```

### 02 Sizes and row counts of the six tables

Record. The same counts are compared after the migration. Use the sizes and the measurements in section F to estimate the lock window.

```sql
-- 02 Size and row counts of the six affected tables (read-only). The counts are recorded and compared again after the migration.
SELECT c.relname AS table_name,
       pg_size_pretty(pg_total_relation_size(c.oid)) AS total_with_indexes,
       pg_size_pretty(pg_relation_size(c.oid))       AS heap,
       c.reltuples::bigint                           AS estimated_rows
FROM pg_class c
WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
  AND c.relname IN ('residents','beds','bookings','admissions','check_ins','check_outs')
ORDER BY pg_total_relation_size(c.oid) DESC;
SELECT 'residents' AS table_name, count(*) AS exact_rows FROM residents
UNION ALL SELECT 'beds', count(*) FROM beds
UNION ALL SELECT 'bookings', count(*) FROM bookings
UNION ALL SELECT 'admissions', count(*) FROM admissions
UNION ALL SELECT 'check_ins', count(*) FROM check_ins
UNION ALL SELECT 'check_outs', count(*) FROM check_outs
ORDER BY 1;
```

### 03 Cross-organisation links (fail closed)

```sql
-- 03 FAIL-CLOSED CHECK. Cross-organisation links, one row per relationship (read-only; counts only, no personal data).
-- Every count must be 0. If ANY count is greater than 0: STOP. Do not run the migration. Do not repair data without a separate approval.
-- IS DISTINCT FROM is NULL-safe: a NULL organisation would be counted as a violation instead of silently passing.
SELECT rel, n FROM (
  SELECT 'bookings.resident_id -> residents'    AS rel, count(*) AS n FROM bookings   x JOIN residents y ON y.id = x.resident_id  WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT 'bookings.bed_id -> beds',                  count(*) FROM bookings   x JOIN beds       y ON y.id = x.bed_id       WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT 'admissions.booking_id -> bookings',        count(*) FROM admissions x JOIN bookings   y ON y.id = x.booking_id   WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT 'admissions.resident_id -> residents',      count(*) FROM admissions x JOIN residents  y ON y.id = x.resident_id  WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT 'admissions.bed_id -> beds',                count(*) FROM admissions x JOIN beds       y ON y.id = x.bed_id       WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT 'check_ins.admission_id -> admissions',     count(*) FROM check_ins  x JOIN admissions y ON y.id = x.admission_id WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT 'check_ins.resident_id -> residents',       count(*) FROM check_ins  x JOIN residents  y ON y.id = x.resident_id  WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT 'check_ins.bed_id -> beds',                 count(*) FROM check_ins  x JOIN beds       y ON y.id = x.bed_id       WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT 'check_ins.booking_id -> bookings',         count(*) FROM check_ins  x JOIN bookings   y ON y.id = x.booking_id   WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT 'check_outs.check_in_id -> check_ins',      count(*) FROM check_outs x JOIN check_ins  y ON y.id = x.check_in_id  WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT 'check_outs.resident_id -> residents',      count(*) FROM check_outs x JOIN residents  y ON y.id = x.resident_id  WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT 'check_outs.bed_id -> beds',                count(*) FROM check_outs x JOIN beds       y ON y.id = x.bed_id       WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT 'check_outs.booking_id -> bookings',        count(*) FROM check_outs x JOIN bookings   y ON y.id = x.booking_id   WHERE y.organization_id IS DISTINCT FROM x.organization_id
) v ORDER BY rel;
SELECT CASE WHEN sum(n) = 0 THEN 'PASS: no cross-organisation links' ELSE 'FAIL: STOP, ' || sum(n) || ' cross-organisation link(s)' END AS verdict FROM (
  SELECT count(*) AS n FROM bookings   x JOIN residents y ON y.id = x.resident_id  WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT count(*) FROM bookings   x JOIN beds       y ON y.id = x.bed_id       WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT count(*) FROM admissions x JOIN bookings   y ON y.id = x.booking_id   WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT count(*) FROM admissions x JOIN residents  y ON y.id = x.resident_id  WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT count(*) FROM admissions x JOIN beds       y ON y.id = x.bed_id       WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT count(*) FROM check_ins  x JOIN admissions y ON y.id = x.admission_id WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT count(*) FROM check_ins  x JOIN residents  y ON y.id = x.resident_id  WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT count(*) FROM check_ins  x JOIN beds       y ON y.id = x.bed_id       WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT count(*) FROM check_ins  x JOIN bookings   y ON y.id = x.booking_id   WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT count(*) FROM check_outs x JOIN check_ins  y ON y.id = x.check_in_id  WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT count(*) FROM check_outs x JOIN residents  y ON y.id = x.resident_id  WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT count(*) FROM check_outs x JOIN beds       y ON y.id = x.bed_id       WHERE y.organization_id IS DISTINCT FROM x.organization_id
  UNION ALL SELECT count(*) FROM check_outs x JOIN bookings   y ON y.id = x.booking_id   WHERE y.organization_id IS DISTINCT FROM x.organization_id
) t;
```

### 04 NULL checks

(a) must return no rows; (b) must show zero in every row.

```sql
-- 04 NULL checks (read-only). Both queries must return zero rows / zero counts.
-- (a) Any of the 13 relationship columns, or any organisation column, that is nullable in the catalogue.
SELECT c.relname AS table_name, a.attname AS column_name
FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
WHERE c.relnamespace = 'public'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped AND NOT a.attnotnull
  AND ((c.relname, a.attname) IN (
        ('bookings','resident_id'),('bookings','bed_id'),
        ('admissions','booking_id'),('admissions','resident_id'),('admissions','bed_id'),
        ('check_ins','admission_id'),('check_ins','resident_id'),('check_ins','bed_id'),('check_ins','booking_id'),
        ('check_outs','check_in_id'),('check_outs','resident_id'),('check_outs','bed_id'),('check_outs','booking_id'))
       OR (c.relname IN ('residents','beds','bookings','admissions','check_ins','check_outs') AND a.attname IN ('id','organization_id')));
-- (b) NULL values actually present.
SELECT 'bookings' AS t, count(*) AS null_rows FROM bookings WHERE resident_id IS NULL OR bed_id IS NULL OR organization_id IS NULL
UNION ALL SELECT 'admissions', count(*) FROM admissions WHERE booking_id IS NULL OR resident_id IS NULL OR bed_id IS NULL OR organization_id IS NULL
UNION ALL SELECT 'check_ins',  count(*) FROM check_ins  WHERE admission_id IS NULL OR resident_id IS NULL OR bed_id IS NULL OR booking_id IS NULL OR organization_id IS NULL
UNION ALL SELECT 'check_outs', count(*) FROM check_outs WHERE check_in_id IS NULL OR resident_id IS NULL OR bed_id IS NULL OR booking_id IS NULL OR organization_id IS NULL
UNION ALL SELECT 'residents',  count(*) FROM residents  WHERE organization_id IS NULL
UNION ALL SELECT 'beds',       count(*) FROM beds       WHERE organization_id IS NULL;
```

### 05 Foreign-key state

Before: 13 single-column FKs, 0 composite, 0 not validated.

```sql
-- 05 Foreign-key state on the four child tables (read-only).
-- BEFORE the migration: 13 single-column FKs (validated) and 0 composite FKs.  AFTER: 0 single-column and 13 composite FKs, all validated.
SELECT conrelid::regclass AS child_table, conname, convalidated AS validated,
       CASE WHEN conname LIKE '%\_organization\_id\_fkey' THEN 'composite' ELSE 'single-column' END AS shape,
       CASE confmatchtype WHEN 's' THEN 'SIMPLE' WHEN 'f' THEN 'FULL' ELSE 'PARTIAL' END AS match_type,
       confdeltype AS on_delete, confupdtype AS on_update
FROM pg_constraint
WHERE contype = 'f'
  AND conname ~ '^(bookings|admissions|check_ins|check_outs)_(resident|bed|booking|admission|check_in)_id_(organization_id_)?fkey$'
ORDER BY conrelid::regclass::text, conname;
SELECT count(*) FILTER (WHERE conname LIKE '%\_organization\_id\_fkey') AS composite_fks,
       count(*) FILTER (WHERE conname NOT LIKE '%\_organization\_id\_fkey') AS single_column_fks,
       count(*) FILTER (WHERE NOT convalidated) AS not_validated
FROM pg_constraint
WHERE contype = 'f' AND conname ~ '^(bookings|admissions|check_ins|check_outs)_(resident|bed|booking|admission|check_in)_id_(organization_id_)?fkey$';
```

### 06 Index state

Before: no rows from the first query, and no rows from the second.

```sql
-- 06 The six unique indexes the migration creates (read-only). BEFORE: 0 rows. AFTER: 6 rows, all unique and valid.
SELECT i.relname AS index_name, ix.indisunique AS is_unique, ix.indisvalid AS is_valid, pg_size_pretty(pg_relation_size(i.oid)) AS size
FROM pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid
WHERE i.relnamespace = 'public'::regnamespace
  AND i.relname IN ('admissions_id_organization_id_key','admissions_booking_id_organization_id_key','beds_id_organization_id_key',
                    'check_ins_id_organization_id_key','check_ins_admission_id_organization_id_key','check_outs_check_in_id_organization_id_key')
ORDER BY i.relname;
-- Any INVALID index anywhere (a failed CREATE INDEX CONCURRENTLY leaves one). Must return zero rows.
SELECT i.relname AS invalid_index FROM pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid WHERE NOT ix.indisvalid;
```

### 07 Migration ledger

No row may have `finished_at IS NULL AND rolled_back_at IS NULL` (a failed, unresolved migration blocks every later deploy with P3009).

```sql
-- 07 Prisma migration ledger (read-only).
-- Pre-conditions: no row with finished_at IS NULL AND rolled_back_at IS NULL (a failed, unresolved migration blocks every later deploy).
SELECT count(*) AS total_rows,
       count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) AS finished,
       count(*) FILTER (WHERE finished_at IS NULL AND rolled_back_at IS NULL)     AS failed_unresolved,
       count(*) FILTER (WHERE rolled_back_at IS NOT NULL)                          AS marked_rolled_back
FROM _prisma_migrations;
SELECT migration_name, left(checksum, 12) AS checksum_prefix, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS rolled_back, applied_steps_count
FROM _prisma_migrations ORDER BY migration_name;
-- Is the target migration already present?
SELECT migration_name, checksum, finished_at, rolled_back_at
FROM _prisma_migrations WHERE migration_name = '20261101190000_tenant_composite_keys_phase_3_3_to_3_5';
```

### 08 Active transactions, long-running queries, prepared transactions

All three result sets must be empty after the write freeze (section D, step 2). A prepared transaction can hold locks across restarts.

```sql
-- 08 Active transactions, long-running queries and prepared transactions (read-only). Query text is deliberately NOT selected (it can contain data).
SELECT pid, usename, application_name, state, wait_event_type, wait_event,
       now() - xact_start  AS transaction_age, now() - query_start AS query_age
FROM pg_stat_activity
WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'
  AND (xact_start IS NOT NULL OR state <> 'idle')
ORDER BY xact_start NULLS LAST;
-- Anything older than 30 seconds, or idle in a transaction, will delay or block the migration. Expect zero rows.
SELECT pid, usename, state, now() - xact_start AS transaction_age
FROM pg_stat_activity
WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'
  AND (now() - xact_start > interval '30 seconds' OR state IN ('idle in transaction','idle in transaction (aborted)'));
-- Prepared (two-phase) transactions hold locks across sessions and survive restarts. Expect zero rows.
SELECT gid, prepared, owner FROM pg_prepared_xacts;
```

### 09 Existing locks and the settings the migration will inherit

Expect no rows and 0 ungranted requests. Record `lock_timeout`, `statement_timeout` and `idle_in_transaction_session_timeout` as they stand.

```sql
-- 09 Existing locks on the six tables (read-only). Expect zero rows from the first query and 0 from the second.
SELECT l.relation::regclass AS table_name, l.mode, l.granted, a.pid, a.usename, a.state
FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
WHERE l.relation IN ('residents'::regclass,'beds'::regclass,'bookings'::regclass,'admissions'::regclass,'check_ins'::regclass,'check_outs'::regclass)
  AND a.pid <> pg_backend_pid();
SELECT count(*) AS ungranted_lock_requests FROM pg_locks WHERE NOT granted;
-- Timeout and connection settings in force for THIS session (the role / database defaults the migration will inherit).
SELECT name, setting, unit, source FROM pg_settings
WHERE name IN ('lock_timeout','statement_timeout','idle_in_transaction_session_timeout','deadlock_timeout','max_connections');
SELECT count(*) AS connections_in_use, current_setting('max_connections') AS max_connections FROM pg_stat_activity;
```

**Evidence.** All nine files ran without error in read-only sessions on PostgreSQL 17.10 (CI image). Check 03 returned `PASS` on clean data and
`FAIL: STOP, 1 cross-organisation link(s)` / `FAIL: STOP, 13 cross-organisation link(s)` on databases seeded with violations; check 04 reported a column deliberately made nullable.

## C. Backup and recovery

**A backup job reporting success is not a recoverable backup.** Until a restore has been demonstrated, the migration must not be run against data that cannot be reconstructed.
This repository records that no backup has been verified and no restore has ever been performed (`docs/ops/BACKUP_RESTORE.md`, `docs/release/BACKUP_RESTORE_VERIFICATION_PROCEDURE.md`,
`docs/release/PILOT_RISK_ACCEPTANCE.md`); production backups are listed as BLOCKED in `DEPLOYMENT_EXECUTION_STATUS.md`. **This section is therefore a gate, not a description of the present state.**

| Requirement                                       | Standard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backup type                                       | Both layers of `docs/ops/BACKUP_RESTORE.md`: (1) a manual, **named** platform volume backup `pre-migration-<date>` taken inside the write freeze; and (2) an independent, **encrypted** logical dump (`pg_dump --format=custom`) stored **off the hosting platform**. A volume backup alone shares the failure domain with the database.                                                                                                                                                    |
| Completion verification                           | Backup identifier, start and end time, size, and (for the logical dump) the recorded SHA-256 of the encrypted file. A size of zero or an unexpected size is a failure.                                                                                                                                                                                                                                                                                                                      |
| Integrity verification                            | The encrypted dump decrypts with the held passphrase, its checksum matches, and `pg_restore --list` reads its table of contents.                                                                                                                                                                                                                                                                                                                                                            |
| Restore rehearsal                                 | A **real restore into a new, separate database**, using `scripts/ops/restore-drill.sh` (`plan` first, then `run`) against the backup that will protect this change, with **every section PASS** (extensions, tables, columns, indexes, constraints, row counts, content hashes, migration ledger, and ACLs with `--with-acl`). Then an application smoke test on the restored copy (sign in as an owner, open a resident, an invoice and a receipt). Production is never restored in place. |
| Cross-organisation rejection on the restored copy | Run the rejection tests (section D, step 9) on the **restored copy**, never on production.                                                                                                                                                                                                                                                                                                                                                                                                  |
| RPO                                               | During the write freeze nothing is written, so the recovery point is the verified pre-migration backup and no committed data should be lost. The standing proposal (24 hours, no point-in-time recovery) is **not ratified**. The owner must ratify it.                                                                                                                                                                                                                                     |
| RTO                                               | The measured restore time from the drill. The standing proposal (4 hours) is an estimate; replace it with the measured figure.                                                                                                                                                                                                                                                                                                                                                              |
| Who authorises recovery                           | The **owner / decision maker** (`docs/ops/BACKUP_RESTORE.md` section 7). The operator executes. No restore over production and no deletion of backups without the owner's recorded approval. **Names are currently blank in that document; a role with no name is a gap and blocks execution.**                                                                                                                                                                                             |

Restoring a production backup is a separate, owner-approved incident procedure. It is not authorised by, and is out of scope of, this runbook.

## D. Execution plan (to be performed only after separate owner authorisation)

Nothing here may be executed against production on the strength of this document alone.

| #   | Step                                                                                                                                                                                                                                                                            | Gate / evidence to record                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 1   | **Maintenance window.** Owner-approved window and stated duration; named operator, second operator, developer on call, owner reachable.                                                                                                                                         | Approval reference. Role names filled in.                                                |
| 2   | **Application write freeze.** Stop the API service (or serve 503) so nothing writes; confirm no application sessions remain.                                                                                                                                                    | Check 08 returns no rows.                                                                |
| 3   | **Preflight.** Run checks 01 to 09.                                                                                                                                                                                                                                             | All as expected; **check 03 = PASS**, else STOP.                                         |
| 4   | **Backup verification.** Take the named backup and the off-platform encrypted dump; verify completion and integrity; confirm the restore rehearsal passed (section C).                                                                                                          | Backup IDs, checksums, drill report. **No restore evidence means STOP.**                 |
| 5   | **Lock monitoring.** In a second session keep running checks 08 and 09 (for example `\watch 2`) for the whole run. Bound lock waits (see below).                                                                                                                                | Any session waiting on the six tables for more than a few seconds: stop and investigate. |
| 6   | **Execute.** One command only, by the migration role, through the repository's migration runner (`scripts/ops/migrate-with-tls-proxy.ts`, which runs the real `prisma migrate deploy` over a pinned-TLS proxy). Do **not** apply the SQL by hand with `psql -f`; see section E. | Exit code 0. Capture the full output.                                                    |
| 7   | **Ledger verification.** Re-run check 07. The target migration must be `finished` with the checksum above; no unfinished, unresolved row.                                                                                                                                       | Matches `g6b-migrations.json`.                                                           |
| 8   | **Constraint verification.** Run check 20 (below) and checks 05 and 06.                                                                                                                                                                                                         | Every line as stated.                                                                    |
| 9   | **Row-integrity verification.** Re-run check 02; counts must equal the pre-migration counts. Cross-organisation rejection is proven on the **restored copy**, not on production.                                                                                                | Counts identical.                                                                        |
| 10  | **Application smoke test.** Start the API; `GET /api/v1/health` and `/api/v1/health/database`; an owner signs in and reads a resident, a booking and an invoice. Read-only.                                                                                                     | Pass or stop.                                                                            |
| 11  | **Reopen writes.** Only after steps 7 to 10 pass. Record the time and who authorised it.                                                                                                                                                                                        | Owner confirmation.                                                                      |

### Bounding lock waits (recommendation, supported by measurement)

Normal acquisition of the strongest lock took 1 to 3 ms per table at every size tested. If a long-running transaction holds a conflicting lock, the migration waits for it
and, while it waits, reads and writes to the affected tables queue behind it (measured in section F). A `lock_timeout` turns an indefinite wait into a clean failure.

| Setting             | Recommendation                                                                                                                                                                                                       | Basis                                                                                                                                                                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lock_timeout`      | **5 s** on the migration connection                                                                                                                                                                                  | more than a thousand times the measured uncontended acquisition time (1 to 3 ms), and it caps how long users can be blocked. Measured: with 3 s the migration failed in 3.2 s (psql) and 3.9 s (Prisma) with SQLSTATE 55P03 and left no partial change. |
| `statement_timeout` | do not set unless the rehearsal supports a value; if set, not below 10 times the rehearsal duration (the worst measured whole-migration time was 7.9 s at 1 million rows per table, so 60 s is about 7.6 times that) | A cut-off migration rolls back cleanly, so the only cost of too low a value is a failed window.                                                                                                                                                         |

How to apply `lock_timeout` is an **owner-approved production change**, and it must be rehearsed first. The repository's wrapper builds its own connection URL from environment
variables, so the per-connection form I verified with a direct Prisma run (`?options=-c lock_timeout=3s` appended to the URL) is **not available through the wrapper**. The practical options are
`ALTER ROLE nook_migrator SET lock_timeout = '5s'` (a role setting, to be reviewed as part of role provisioning, which has not happened yet) or extending the wrapper. Neither was applied or tested through the wrapper.

### 20 Post-migration verification (read-only)

Every line must read as stated. After a documented recovery, "rolled back" may be non-zero only if it equals the number of failed attempts that were resolved (section E).

```sql
-- 20 POST-MIGRATION verification (read-only). Every row must read as stated; any deviation means STOP and follow section E.
SELECT 'composite FKs (expect 13, all validated, MATCH SIMPLE, RESTRICT/RESTRICT)' AS check_name,
       count(*) || ' present, ' || count(*) FILTER (WHERE convalidated) || ' validated, ' || count(*) FILTER (WHERE confmatchtype = 's') || ' simple, '
         || count(*) FILTER (WHERE confdeltype = 'r' AND confupdtype = 'r') || ' restrict' AS result
FROM pg_constraint WHERE contype = 'f' AND conname ~ '^(bookings|admissions|check_ins|check_outs)_(resident|bed|booking|admission|check_in)_id_organization_id_fkey$'
UNION ALL
SELECT 'old single-column FKs (expect 0)', count(*)::text
FROM pg_constraint WHERE contype = 'f' AND conname ~ '^(bookings|admissions|check_ins|check_outs)_(resident|bed|booking|admission|check_in)_id_fkey$'
UNION ALL
SELECT 'new unique indexes (expect 6, all valid)', count(*) || ' present, ' || count(*) FILTER (WHERE ix.indisvalid AND ix.indisunique) || ' valid+unique'
FROM pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid
WHERE i.relnamespace = 'public'::regnamespace AND i.relname IN ('admissions_id_organization_id_key','admissions_booking_id_organization_id_key','beds_id_organization_id_key',
      'check_ins_id_organization_id_key','check_ins_admission_id_organization_id_key','check_outs_check_in_id_organization_id_key')
UNION ALL
SELECT 'target migration in ledger (expect 1 finished, 0 rolled back)', count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL) || ' finished, ' || count(*) FILTER (WHERE rolled_back_at IS NOT NULL) || ' rolled back'
FROM _prisma_migrations WHERE migration_name = '20261101190000_tenant_composite_keys_phase_3_3_to_3_5'
UNION ALL
SELECT 'unfinished, unresolved ledger rows (expect 0)', count(*)::text FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL
UNION ALL
SELECT 'invalid indexes anywhere (expect 0)', count(*)::text FROM pg_index WHERE NOT indisvalid;
```

## E. Failure recovery

Observed behaviour of the installed migration engine (Prisma 7.10.1, PostgreSQL 17.10 on the exact CI image), reproduced on disposable databases:

| Situation                                                                           | What Prisma reports                                                                                                                             | State left behind                                                                                                                         |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Preflight finds cross-organisation rows                                             | `Error: P3018`, database error `P0001`, message `cross-organization rows exist, migration aborted without changes: <relationship>=<count>, ...` | Nothing changed. Ledger row exists with `finished_at` NULL and `rolled_back_at` NULL.                                                     |
| Any later failure (lock timeout `55P03`, cancel, error) while the file is unchanged | `Error: P3018` plus the database error                                                                                                          | **Whole migration rolled back** (verified: 0 new indexes, 0 new FKs, 13 old FKs intact). Ledger row failed (unfinished, not rolled back). |
| Any further `migrate deploy`                                                        | `Error: P3009` ("found failed migrations ... new migrations will not be applied")                                                               | Blocked until the failure is resolved.                                                                                                    |

### Atomicity is a property of the engine, not a guarantee (important)

Prisma 7.10.1 sends a migration script as **one batch (one implicit transaction)** when the script contains a `DO $$ ... $$` block, and statement by statement (each committed) when it does not. Verified experimentally:
a script with `CREATE TABLE` then `SELECT 1/0` leaves the table behind; the same script with any `DO $$` block anywhere rolls back completely; a bare `$$` string literal does **not** make it atomic.
This migration is atomic **only because of its leading `DO $$` preflight block**. Copying the real migration with that block removed and a failure added at the end left **all 6 indexes and all 13 composite foreign keys committed and all 13 old
keys dropped**. The repository's own failure test (`scripts/qa/phase4-migration-failure.test.ts`) records the non-atomic case as `partialDdlRemains: true`.
Consequences: never edit, split or re-generate this migration file; the file's checksum must match; and after **any** failure, **verify the real database state before deciding anything**.
Likewise, applying the SQL by hand through `psql -f` or standard input runs it statement by statement; a lock timeout in the middle left 6 indexes and 13 new FKs committed, 11 old FKs dropped and 2 old FKs still present (verified). Use the migration runner.

### Recovery steps

1. **Stop.** Keep the write freeze in place. Save the full output. Do not retry.
2. **Establish the actual state** with checks 05, 06 and 07 (and 03 if the failure was the preflight). Decide which of these applies:
   - **A. Nothing applied** (0 new indexes, 0 new composite FKs, 13 old FKs): continue to step 3.
   - **B. Partially applied** (any new object present, or any old FK missing): do **not** run `migrate resolve --rolled-back`; re-applying would fail with "already exists". This is outside the verified, atomic behaviour. Escalate to the owner. The choices are a restore from the verified backup (owner-approved incident procedure) or a separately reviewed forward fix; if and only if every one of the 13 new FKs and 6 indexes is present, valid, and every old FK is gone, `migrate resolve --applied` is the technically consistent record, but it must be approved by the owner, because it asserts the migration completed.
   - **C. Fully applied but the ledger row is failed**: same caution as B.
3. **Correct the cause.** For cross-organisation rows: owner-approved data correction, outside this runbook. Re-run check 03 until PASS. For a lock timeout: find and end or wait for the blocking session (check 08 and 09), then retry.
4. **Mark the failed attempt as rolled back, but only in situation A.** `migrate resolve --rolled-back 20261101190000_tenant_composite_keys_phase_3_3_to_3_5`. **This command rewrites the migration ledger. Never run it casually, from habit, or without the state confirmation in step 2.** It does not undo anything in the database; it only records that the attempt did not apply.
5. **Re-apply** with the migration runner. Re-run section D steps 7 to 10.
6. **Record** every failed attempt. After recovery the ledger legitimately holds one `rolled_back` row per resolved attempt plus one `finished` row (verified: 2 rows for the migration, 1 rolled back, 1 finished).

**The migration is not automatically reversible.** There is no down-migration and no reverse SQL is provided (section G).

## F. Operational risks

| Risk                                         | Evidence and consequence                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **AccessExclusiveLock on six tables**        | Verified by `pg_locks` on PostgreSQL 17.10: `residents`, `beds`, `bookings`, `admissions`, `check_ins`, `check_outs` all hold `AccessExclusiveLock` until commit.                                                                                                                                                                                                                                                                          |
| **Reads and writes are blocked**             | Measured in two phases. Phase 1 (preflight, index builds, FK additions): **reads proceed, writes to the affected tables are blocked** (share locks). Phase 2 (first `DROP CONSTRAINT` until commit): **reads are blocked too**. Tables the migration does not touch were never blocked.                                                                                                                                                    |
| **Lock duration depends on real conditions** | Whole migration, one transaction, quiet machine, instrumented: about 10 to 14 ms at about 700 rows; 0.36 to 0.41 s at 100k rows per table; 2.4 to 2.6 s at 500k; **7.9 s** at 1 million (one run). Time in which writes to a table are blocked: 3.0 to 3.8 s at 1 million. Strongest lock (`AccessExclusive`) per table: **1 to 3 ms** at every size. The preflight is about half the total at scale. Roughly linear in row count.         |
| **No production-sized lock evidence yet**    | The largest dataset was 1 million rows per table on a laptop with RAM-backed storage. Production hardware, storage, concurrent load and table sizes may differ. **Rehearse on a restored production-sized copy before the window.**                                                                                                                                                                                                        |
| **Lock waits queue other traffic**           | A long reader (12 s) made the migration finish at 10.6 s, and during the wait reads **and** writes to the affected table were blocked. A long writer (12 s) gave 10.4 s (reproduced). One earlier run took 331 s under heavy concurrent load; I could not reproduce it and have no root cause. Check 08 must be empty before starting, and `lock_timeout` bounds the wait.                                                                 |
| **Organisation changes become restricted**   | Once a resident, bed, booking, admission or check-in is referenced, moving it to another organisation is rejected (SQLSTATE 23503). Before the migration moving a referenced resident or booking was accepted. No application code path found does this; manual data fixes will be refused.                                                                                                                                                |
| **Three redundant indexes**                  | See section A. Kept on purpose. About 72 MB at 1 million rows per table.                                                                                                                                                                                                                                                                                                                                                                   |
| **PostgreSQL version and platform parity**   | Production is documented (not verified here) as PostgreSQL **17.11 (Debian 17.11-1.pgdg13+2), x86_64** on Railway. The migration was validated on the exact **CI image** `postgres:17.10-bookworm` (digest-pinned) running on **arm64**, and earlier on `17.11-alpine` (arm64). It has **not** been run on production's exact build or architecture. The rehearsal in step "Restore rehearsal" must use production's version and platform. |
| **Atomicity depends on the engine**          | See section E. Do not modify the file.                                                                                                                                                                                                                                                                                                                                                                                                     |
| **Wrapper not exercised**                    | `scripts/ops/migrate-with-tls-proxy.ts` (pinned-TLS path) was not run with this migration; only a direct `prisma migrate deploy` was. It claims to change only the transport. Rehearse it.                                                                                                                                                                                                                                                 |

## G. Rollback strategy

These four are different things and must not be confused.

1. **Transaction rollback before commit.** Automatic when the migration errors, is cancelled, or hits `lock_timeout` while the file is unchanged. Verified. Nothing to do except section E step 1 to 3.
2. **Prisma failed-migration recovery.** Bookkeeping only (`migrate resolve`), after confirming the database state. It undoes nothing.
3. **Restoring from backup.** The only way back to the pre-migration database after a commit. It requires a verified backup and a **separate, owner-approved incident procedure** (`docs/ops/BACKUP_RESTORE.md` sections 6 and 7); it is not authorised by this runbook. Any data written after the backup is lost.
4. **Forward fix.** A new, separately reviewed and separately approved migration. This runbook does **not** invent reverse SQL: re-creating the old single-column keys alone would remove the database-level tenant isolation this migration adds, so it is not offered as a rollback.

## References and evidence

- Validation reports: `TENANT_COMPOSITE_KEY_MIGRATION_GO_NO_GO.md` (this folder).
- Recovery objectives, roles and the restore drill: `docs/ops/BACKUP_RESTORE.md`, `docs/release/BACKUP_RESTORE_VERIFICATION_PROCEDURE.md`, `scripts/ops/restore-drill.sh`.
- Migration wrapper: `scripts/ops/migrate-with-tls-proxy.ts`; deployment prerequisites: `docs/production/RAILWAY_DEPLOYMENT_RUNBOOK.md`, `docs/production/DEPLOYMENT_EXECUTION_STATUS.md` (internal).
