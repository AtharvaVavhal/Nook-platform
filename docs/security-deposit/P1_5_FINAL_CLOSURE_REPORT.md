# P1.5 Security Deposit v1: final closure report

Date: 2026-11-30. Branch: `feat/resident-portal-preview`. Nothing was committed, pushed or deployed. No production or recovered
database was touched. This report supersedes `P1.5_CLOSURE_REPORT.md`, `P1.5_VERIFICATION_REPORT.md` and
`P1.5_FINAL_VERIFICATION_REPORT.md` (left in place and unedited; the owner decides when to mark them superseded). The policy
source remains `docs/security-deposit/P1_5_OWNER_POLICIES.md`.

## Scope approval

Security Deposit v1 is **API only**: no frontend is built or required for closure. It is recorded as slice `5.3` in
`scripts/phase_scope.json` (models `ResidentDeposit`, `DepositTransaction`; enum `DepositTransactionType`; tables
`resident_deposits`, `deposit_transactions`; function `deposit_transactions_forbid_change`; five staff routes; vocabulary
`deposit` and `refund`; raw SQL allowed in `apps/api/src/finance/deposit.service.ts`; the migration is mapped to the slice
through `migrationSlices`, so its bytes are unedited).

The slice's `approver` is recorded as "Repository owner (explicit approval in this conversation)", dated 2026-11-30, as
directed by the repository owner when authorizing the commits.

Owner-approved business policies (see the policy record): partial collection, partial deduction and partial refund allowed;
PROPERTY_MANAGER may record deductions with a mandatory reason; only OWNER records completed refunds; the requirement can
change only before the first financial transaction; recollection after a deduction or refund is prohibited in v1; one deposit
account per booking. Summary totals are application-reconciled, not a database-enforced cross-table invariant (accepted for v1).

## Migration

`prisma/migrations/20261128100000_security_deposit_v1/migration.sql` is **unchanged**.
SHA-256 `8ffc25fdee70d043ddfa2441f048550f5cebf44337327c9c0196aa2d671ceefb`, identical in all four places:
the file, `scripts/ci/g6b-migrations.json`, `scripts/ci/phase4-catalog.json`, and `_prisma_migrations.checksum` in a freshly
migrated PostgreSQL 17 database.

Atomicity: not changed and not probed, per the owner's decision. Prisma 7.10.1 applies a script without a `DO $$` block
statement by statement (runbook `docs/production/TENANT_COMPOSITE_KEY_MIGRATION_RUNBOOK.md`), so a mid-script failure could leave
partial new objects. Only new objects are created, so no existing data is at risk, and recovery is to verify the real database
state and use a reviewed forward corrective migration. Retain every deposit table, type, financial row and integrity trigger; do not resolve a migration as applied unless its complete intended schema has been independently verified. The current authoritative chain has 32 historical migrations plus the new notice migration; the 26 count in this historical report describes its original audit snapshot.

## What changed

- `scripts/verify_phase_scope.py`: S4 now ignores the event list of a `CREATE TRIGGER` header (a protective `BEFORE TRUNCATE`
  trigger is not destructive SQL). Real `TRUNCATE`, `DELETE FROM` and `DROP`, after a trigger or inside a function body, are
  still detected. `scripts/test_phase_scope.py`: four new S4 regression tests; two S6 tests switched from `refund` (now approved
  vocabulary) to `settlement`; the slice reference document added to the fixture file list.
- Ledger and counts (25 to 26): `g6b-migrations.json`, `g6b-migration.js`, `g6b-migration.test.js` (also grants 37 to 39),
  `check.js`, `migration-ledger.test.js`, `scripts/qa/phase4-upgrade.mjs`.
- Allowlists: `apps/api/test/integration/helpers/guard.ts` (36 to 38 tables), `g6b-preflight.test.js` (enum column
  `deposit_transactions.type`), `g6b-preflight.js` and `integration.js` (`deposit_transactions` append-only, from the earlier run).
- `scripts/ci/phase4-catalog.json`: regenerated on a CI-faithful cluster (bootstrap superuser `postgres`, CI role names).
  A pure addition: relations 37 to 39, triggers 30 to 32, functions 212 to 213, constraints 215 to 228; zero existing entries changed.
- Production: `grants.sql` and `verify_privileges.sql` (14 append-only tables including `deposit_transactions`),
  `restore-acl-verification.sql` and its `.validate.sh`, deploy-kit README and Railway runbook counts, and
  `scripts/ops/restore-verify.sql` (summary-to-ledger drift check and runtime privileges on the ledger).

## Evidence (fresh PostgreSQL 17.12, CI role and database names, loopback only)

- Integration, all 20 registered suites: 551 tests, **531 pass, 0 fail, 20 skipped** (the intentional `corrections` skips).
  `deposit` 51/51, `finance` 119/119, `resident-auth` 38/38, `checkin` 31/31. `database-migration` (initial profile) 6/6.
- API unit 701/701 (includes deposit rules 11 and service 30). Resident app 45/45.
- Typecheck, ESLint and Prettier (CI scope) exit 0. `scripts/ci` tests: g6b-migration 239, g6b-preflight 284,
  migration-ledger 41, reporter 122, catalog-arrays 21, diagnostics 46, g6a 24, all 0 failures. `scripts/ci/check.js` exit 0.
- Live catalog and exact privilege verification: 4/4 on a freshly migrated database. (Run it before the suites: the `corrections`
  suite's "historical withdrawal constraint" test rewrites `correction_proposals_self_review_check` and leaves the disposable
  database altered.)
- Production grants, on a production-like database with roles `nook_app`, `nook_backup`, `nook_migrator`: the real `grants.sql`
  then `verify_privileges.sql` returned zero violation rows. `nook_app` is denied `UPDATE`, `DELETE` and `TRUNCATE` on
  `deposit_transactions` ("permission denied") and keeps `SELECT` and `INSERT`. Injecting `GRANT UPDATE` is reported by the
  verifier and repaired by re-running `grants.sql`.
- Restore ACL verification: 0 violations; an injected `UPDATE` grant on the ledger is flagged.
- Drift check (`restore-verify.sql`): 0 across 47 deposits and 58 ledger rows from the full integration run; a one-cent
  corruption inside a rolled-back transaction is reported as 1.
- Scope verifier on a clean copy (no local `.env`, without the unrelated Renflair files): 18/18.

## Open items

1. **Scope verifier on the working tree: 16/18, and none of it is deposit-related.** S1 fails only because a local `.env` exists
   (environmental). S6 fails on the word `whatsapp` in the untracked files `renflair-whatsapp.contract.ts` and
   `renflair-whatsapp.provider.ts`; no slice approves that vocabulary. CI's `verify:scope` step stays red until the owner approves
   a slice for that adapter. One scope self-test (`test_real_repository_passes`) fails for the same reason.
2. The `full-integration` CI job pins `postgres:17.10-bookworm`; local evidence is 17.12 (Docker is unavailable here), so that
   job has not been executed.
3. Residual risks, accepted for v1: summary totals are application-reconciled (a runtime credential could drift them; the drift
   check detects it); the organization-wide lock serializes deposit writes with other lifecycle writes; the table owner or a
   superuser could disable the ledger triggers; no frontend; data-erasure policy for an append-only financial ledger is not addressed.
4. Production migration and deployment are not authorized by this work.
