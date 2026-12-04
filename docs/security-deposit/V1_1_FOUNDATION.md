# Security deposit v1.1: financial foundation

## Scope approval

Approved by the repository owner on 2026-12-04 for **local implementation only**: reversals, payment methods, transaction
dates and notes, opening balances, database-enforced ledger rules, a read-only reconciliation command and restore checks.
No production change, commit, merge or deployment is authorized.

## Rules

- A reversal is a new row with the same type and amount as its original, and **subtracts** it. It says the entry never
  happened. It records no money movement (no method, no date) and requires `confirmNoMoneyMoved`. Money that really
  moved must not be reversed.
- One reversal per entry; a reversal cannot be reversed. Owner only.
- Opening balances are ordinary rows carrying `opening_effective_date`. Reports of money received or paid in a period
  must exclude them, and their reversals.
- The requirement can change before the first entry, or by the owner once nothing is in effect.
- Nothing more can be collected while a deduction or refund is in effect.
- The database checks at commit that stored totals equal the effective history.

## Known limits

- If a resident gives a refund back, it cannot be recorded: it is not a mistake, and recollection is prohibited.
- The owner's confirmation is the only evidence that a reversed entry moved no money.
- Check-out and cancellation do not yet consider deposits (Part 2).

## API changes (breaking for any client of the old deposit routes)

`method` is now required on collections and refunds. New: `POST deposits/:depositId/reversals` and
`POST deposits/:depositId/opening-balance`. No screen calls these routes today; registration approval only configures.

## Reconciliation

`RECONCILE_DATABASE_URL=… node --import tsx scripts/ops/deposit-reconcile.ts` — read only; exit 0 consistent, 1
mismatch, 2 error.

## Release requirements (each step needs separate approval)

1. Verified backup.
2. Migration job. The migration stops if existing totals already disagree. Expected migrations: 32.
3. Apply `grants.sql`; run `verify_privileges.sql` (expect no rows).
4. Set `BACKUP_EXPECTED_MIGRATIONS_SHA256=9b727785faf5968cfb0df5b8cf3cde2ea0534554fd497c07cea7ba2cf48f0fdf`, rebuild the backup service, run one backup. The value is valid only if
   the migration list is unchanged at release.
5. Deploy the API, then the staff and resident apps from the same commit. From Part 2 the API and staff app must ship
   together.
6. Run the reconciliation command.

Rollback: redeploy the previous API; the new columns stay. The old API refuses new entries on a deposit that has a
reversal (it counts the reversal as another entry), and its unchanged totals are not altered.
