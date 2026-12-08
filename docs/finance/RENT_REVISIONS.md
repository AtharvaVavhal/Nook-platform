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

Preconditions, all passed: one scheduled backup restored; a fresh manual backup restored twice; the migration rehearsed
on a restored copy.

Order: backup, migration, `grants.sql`, `verify_privileges.sql`, update `BACKUP_EXPECTED_MIGRATIONS_SHA256`, API, staff
portal, resident portal. Grants and the backup guard must be done before the next nightly backup.

## Rollback limits

Before the first revision, the API and portals can be rolled back. After one exists, fix forward: older code shows the
agreed rent, and the database guard stops that organization's whole monthly run instead of billing old rent. The
migration has no down script.
