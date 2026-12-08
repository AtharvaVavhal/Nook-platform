# Rent revisions (V2.3b)

## Scope approval

Approved by the repository owner on 2026-12-08 for local implementation. No production migration, deployment, billing
activation or production rent revision is authorized by this approval; each needs its own.

## Rules

- Database and route names say `price`, as `bookings.monthly_price` does; screens say rent.
- `bookings.monthly_price` is the rent agreed at setup and is never overwritten by a revision.
- Each change is a row in `booking_price_revisions` (append-only by trigger and by privilege).
- The rent for a month is the highest-numbered revision starting on or before it, otherwise the agreed rent.
- Owner only. Confirmed booking with completed setup. Reason of 3 to 500 characters, visible to staff only.
- The month may not be in the past, before billing or the stay, before an already scheduled change, or after the stay.
- Refused while any invoice that is not cancelled covers that month or a later one.
- To correct or cancel a scheduled change, add another revision for the same month.
- A database guard rejects a new or newly issued invoice whose amount differs from a revision covering its month.
- A booking price correction (disabled unless `CORRECTIONS_FINANCIAL_APPLY_ENABLED=1`) changes the agreed rent only;
  months covered by a revision keep the revised amount.

## Production release (each step needs authorization)

None of this has been done. Financial corrections stay disabled and billing stays off.

Before the migration, all of these must pass:

1. One backup made by the schedule is retrieved and restored.
2. A fresh manual backup is restored twice, the second time compared with `scripts/ops/restore-verify.sql`.
3. The migration is rehearsed on that restored copy: `grants.sql`, no rows from `verify_privileges.sql`, no violations
   from `docs/release/restore-acl-verification.sql`, and no change to existing rows.
4. The backup job's current schedule, restart policy, storage, recipients and other settings are recorded.

Release order, started early enough to finish before the next scheduled backup:

1. Fresh backup and a record of production row counts and totals.
2. Migration, `grants.sql`, then `verify_privileges.sql` (no rows).
3. Confirm existing rows and totals are unchanged.
4. Deploy the backup job from the release commit. It carries its own copy of `verify_privileges.sql`; the old copy
   rejects the new append-only table, so without this step every later backup fails.
5. Update the migration guard, `BACKUP_EXPECTED_MIGRATIONS_SHA256`, to the new ledger. A failed backup run between
   steps 4 and 5 is expected; the guard is never removed or bypassed.
6. Confirm one backup succeeds, and that the schedule and the other recorded settings are unchanged.
7. Retrieve and restore a backup that the job made after the migration. A manual backup does not replace this.
8. API, staff portal, resident portal.
9. Confirm that the next scheduled backup succeeds.

## Rollback limits

Before the first revision, the API and portals can be rolled back. After one exists, fix forward: older code shows the
agreed rent, and the database guard stops that organization's whole monthly run instead of billing old rent. The
migration has no down script.
