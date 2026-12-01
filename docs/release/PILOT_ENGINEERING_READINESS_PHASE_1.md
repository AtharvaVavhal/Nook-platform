# Pilot engineering readiness, phase 1

Prepared 2026-11-13 (~15:40–16:10 UTC) from `main` at `caf57fcb54209a99674e4c362d00a6444506ba8f`. **This is engineering preparation, not a readiness claim.** Nook is **not pilot-ready**. Test results are in `PILOT_TEST_EVIDENCE.md` (IDs `T-01…T-09`).

## Evidence conventions and limitations
- **VERIFIED** = observed in this task (command output or code read). **UNVERIFIED** = not observed. **DRAFT / PROPOSED** = written for owner review, not approved.
- Everything ran locally on disposable PostgreSQL with synthetic data. No production, Railway, Vercel, DNS or AWS contact; no secret read; nothing staged, committed or pushed.
- The proposed pilot scope (staff-operated, about 100 beds, manual payments/invoicing/reconciliation, paper KYC, no gateway, no OTP or resident portal) is **proposed, not approved**. No business rule was changed.
- Stop points (owner decisions needed) are marked **STOP**.

---

## 1. Task 1: Revalidation (VERIFIED, 2026-11-13 ~15:43 UTC)
- Branch `main`, `HEAD == origin/main == caf57fcb…`; CI green on that commit; 0 tracked modifications; 0 staged; untracked count 1,008 at start (1,013 now: the three new code files and two new documents are the difference).
- All four planning documents were present and untracked. The two new deliverables did not exist.
- Hardware/infra constraint met during the work: free disk was 299–515 MiB. Nothing was deleted; heavy outputs went to the scratchpad.

## 2. Task 2: Browser E2E on current `main` (T-01)
- **28 passed, 0 failed, 0 skipped**, including W11 and W12, which were skipped in the earlier reported run. 276 route/viewport checks, 0 page errors.
- Covers (by scenario id): login and protected routes (A01–A04), property/floor/room/bed setup (W01, W10), enquiry to resident (W02), booking and conflict (W03), admission and check-in (W04), invoice, partial payment, receipt, dues and reports (W05), correction approval rules (W06), transfer preview gate (W07), extension and checkout/history (W08), credits (W09), monthly generation (W11), reverse-and-replace payment (W12), manager route sweeps, role labels, session revocation, deactivated membership, temporary password enforcement, settings (P01–P04, S01–S02), accessibility and dark-screen checks (X01–X04).
- **Limits:** local only; not in hosted CI; no live stack; screenshots written outside the repo. Adding it to hosted CI is a CI change that needs an owner decision (G7-2).

## 3. Task 3: 100-bed concurrency test (T-03)
- **Implemented (new, untracked):** `apps/api/test/integration/hostel-scale.integration.test.ts` and the runner `scripts/qa/pilot-phase1-disposable.mjs`. Lint, Prettier and typecheck clean (T-09).
- **Result:** 300 competing requests on 100 beds: one winner per bed (201 × 100, 409 × 200), 0 overlapping bookings, no 5xx. Mixed adjacent/overlapping windows on 100 beds: {A,B} on 99 beds, {C} on 1, 0 overlaps. The first attempt failed because of the test client (300 simultaneous connections caused `ECONNRESET`); the final test sends 60 requests in flight.
- **What it supports:** the existing application-level protection (organization gate, row lock on the bed, overlap check) holds at hostel scale on one instance with synthetic data.
- **What it does not show:** behavior with many simultaneous real users, production hardware, network latency, or multiple API instances (the pilot plans one); a latency target (none approved, none asserted). The service has **no database-level exclusion constraint on bookings** (the only exclusion constraint found is for `stay_assignments`, which belongs to the gated transfers feature), so the guarantee is application-level.
- **Not added to CI** (`scripts/ci/test-files.json` unchanged). Adding it is a CI change for owner approval.

## 4. Task 4: CI authorization and database-role test harness (read-only inspection)
- **Authorization layer:** `apps/api/src/auth/permissions.ts`: a fixed in-code table; `OWNER` and `PROPERTY_MANAGER` hold every permission; any other role holds none. Finer rules (for example owner-only financial approvals) live in services. Tested database-free by `scripts/qa/permission-layer.test.ts` (included in `scripts/ci/run-unit.js`, 440 pass, T-08) and against a baseline fixture `scripts/qa/fixtures/permission-baseline.json`.
- **Database roles in CI:** `scripts/ci/integration.js` (lines about 180–270) creates three roles: **migrator** (database owner), **runtime**, and a **verifier** (`SELECT` on `_prisma_migrations` only, used by the ledger preflight). All are `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`. It revokes everything from `PUBLIC` on the databases and on schema `public`, grants runtime `CONNECT` and schema `USAGE`, then grants per-table privileges after migration (`scripts/qa/phase4-disposable.mjs:271–276` is the same logic for the local harness).
- **Privilege assertions:** `scripts/ci/g6b-preflight.js` `verifyPrivileges` (line 360) asserts the runtime role owns nothing, cannot create schemas or databases or temp objects, and holds exactly `SELECT, INSERT, UPDATE` on ordinary tables, `SELECT, INSERT` on the append-only set, and `SELECT` on `effective_stay_assignments`. `apps/api/test/integration/booking.integration.test.ts:550` and `helpers/isolation.ts:87` check `has_table_privilege` for `audit_events` at runtime.
- **Append-only set (9 tables):** `audit_events`, `invoice_voids`, `correction_command_receipts`, `transfers`, `transfer_command_receipts`, `stay_assignment_replacements`, `transfer_finance_reviews`, `transfer_finance_resolutions`, `correction_finance_links`.
- **Finding:** the role-and-grants setup exists **only as test-harness code**, not as a deployable procedure. The repository's own documentation says the production grants script is "not yet written" (`BACKUP_RESTORE.md` §6.3, §11).
- **Not verified here:** how Railway's custom-image service exposes administrator privileges.

## 5. Task 5 and 6: see §6 (roles and grants) and §7 (migration rehearsal)

## 6. Task 5: Roles-and-grants procedure (DRAFT, derived from the tested harness)
**Status: DRAFT for owner review (D-13). Not applied to any production database.** Rehearsed on a disposable cluster (T-05): the repository's ACL verifier returned **0 violations**.

### 6.1 Procedure (placeholders: `<migrator>`, `<runtime>`, `<readonly>`, `<db>`)
```sql
-- Step 1: cluster administrator. Passwords are set out of band; never put them in this file.
CREATE ROLE <migrator> LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE <runtime>  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE <readonly> LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON DATABASE postgres, template0, template1 FROM PUBLIC;   -- as the CI harness does
CREATE DATABASE <db> OWNER <migrator>;      -- or ALTER DATABASE <existing> OWNER TO <migrator> (OPEN, §6.4)
REVOKE ALL ON DATABASE <db> FROM PUBLIC;
GRANT CONNECT ON DATABASE <db> TO <runtime>;
GRANT CONNECT ON DATABASE <db> TO <readonly>;
ALTER ROLE <readonly> SET default_transaction_read_only = on;

-- Step 2: as <migrator>, connected to <db>, BEFORE migrating.
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO <runtime>, <readonly>;

-- Step 3: as <migrator>: prisma migrate deploy (24 migrations). Needs no superuser (see §6.3).

-- Step 4: as <migrator>, AFTER migrating, for every table in schema public except _prisma_migrations:
GRANT SELECT, INSERT, UPDATE ON <table> TO <runtime>;        -- ordinary tables
GRANT SELECT, INSERT         ON <table> TO <runtime>;        -- the 9 append-only tables listed in §4 (no UPDATE)
GRANT SELECT ON effective_stay_assignments TO <runtime>;     -- the view
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO <runtime>;   -- no sequences exist today
GRANT SELECT ON ALL TABLES IN SCHEMA public TO <readonly>;
-- Nothing is ever granted DELETE. <runtime> gets no access to _prisma_migrations.

-- Step 5: verify (read-only). Expect SUMMARY|violations|0 and no FAIL lines:
--   psql -X -q -At -F'|' -v ON_ERROR_STOP=1 -v runtime_role=<runtime> -v migrator_role=<migrator> -v readonly_role=<readonly> \
--        -f - < docs/release/restore-acl-verification.sql
```
Sources: role attributes, `REVOKE`s, `CONNECT` and schema `USAGE` from `scripts/ci/integration.js` (about 185–215); per-table rule from `scripts/qa/phase4-disposable.mjs:271–276`; expected privileges from `verifyPrivileges` and the verifier's `expected_table`; read-only role from the operator checklist §12.7 (untracked document, previously "UNTESTED"; now exercised on a disposable cluster).

### 6.2 What the rehearsal showed (T-05)
Verifier baseline 0 violations; runtime refused (42501) for `DELETE`/`UPDATE` on `audit_events`, `UPDATE` on `invoice_voids`, `DELETE` on `residents`, `CREATE TABLE`, and reading `_prisma_migrations`; read-only role could read and was refused writes (25006); four injected deviations were detected and reverted.

### 6.3 Observations
- **The migrator ran all 24 migrations as a non-superuser.** One migration runs `CREATE EXTENSION IF NOT EXISTS "btree_gist"` (the transfers migration); on PostgreSQL 17 that extension is installable by a database owner. This was observed on the disposable cluster, not on Railway's image.
- The read-only role's write refusals returned 25006 because its session is read-only by default; that does not by itself prove it lacks table privileges, so the verifier's `readonly_can_write` check is the proof (its detection was tested).
- The CI harness's third role (a ledger verifier with `SELECT` on `_prisma_migrations`) is optional for production; whether to create one is part of D-13.

### 6.4 Open items (owner/infrastructure, not decided)
1. **Existing database:** the Railway Postgres already has a default database owned by the default superuser. Create a new database, or `ALTER DATABASE … OWNER TO <migrator>` (needs a check of the custom image's defaults).
2. Who holds each credential, and where (migrator never in the application environment; runtime in the Railway API variable; read-only for the backup job).
3. Whether Railway's service exposes an administrator role able to run Step 1.
4. First-organization and first-user provisioning (`scripts/ops/provision-user.ts`) runs with a database connection; the route to the private-network-only database is undecided (D-12/G1-7).

---

## 7. Task 6: Migration failure and recovery rehearsal (T-02, T-04)
- **Existing test (T-02):** installed Prisma 7.10.1 engine: failing migration → `P3018`; retry → `P3009`; **partial DDL remains**; prior 24 migrations preserved.
- **New rehearsal (T-04), forward repair:** failure → `P3018`; partial DDL present → blind redeploy refused (`P3009`) → status names the failed migration → reviewed cleanup of the partial object → `prisma migrate resolve --rolled-back` → corrected migration → `migrate deploy` succeeds → "up to date"; original 24 ledger rows and checksums unchanged (25 finished).
- **Implications for the runbook (D-14, owner decision, STOP):**
  - A failed migration on this engine is **not** automatically rolled back; the plan must assume partial changes.
  - Forward repair is mechanically possible for a simple synthetic case. Whether it is acceptable for production, and when to prefer restore instead, is an owner decision. **Restore-from-backup was not rehearsed.**
  - The decision tree and abort criteria are **not written** and were not invented here.
  - The repository checklist forbids marking a migration as *applied*; `--rolled-back` is a different state, but this should be reviewed in the runbook.
- **Not covered:** real migrations with data; concurrency during migration; production-specific permissions.

## 8. Task 7: Review of the key-custody proposal and a synthetic recovery rehearsal design
**Status: DESIGN ONLY. Not executed. STOP: needs D-16.**

### 8.1 Review of the proposal (`KEY_CUSTODY_DESIGN.md`, outside the repo)
Sound for the requirements stated (public recipients on the producer; two independently stored private keys; separation of producer and restore operator). Gaps found in review:
1. The design needs **at least two independent custodians**; today only the owner exists, so independence cannot be demonstrated by one person alone.
2. A rehearsal run by one person can test mechanics (keys stored apart, recovery from one copy) but **cannot prove** "no single operator". State that limit in the evidence.
3. The earlier synthetic lab lost its keys because they lived with the operator container. The rehearsal must store keys **outside** any lab container before any artifact is produced.
4. Key-use logging is currently manual (owner-kept); the rehearsal should test that the log is actually written.

### 8.2 Proposed rehearsal (synthetic only; local; pass criteria are proposals for the owner)
Preconditions: D-16 answered (custodians, locations, token yes/no, rotation); approval to use a pinned, checksum-verified `age` build again; the disposable lab rebuilt (synthetic data); no AWS, Railway or production.
| Step | Action | Evidence to record |
|---|---|---|
| S0 | Generate R1 and R2 per the ceremony; place each in its own independent location (not the lab); record public fingerprints | Inventory entry; locations (not the secrets) |
| S1 | **Custody proof:** encrypt a canary to all recipients; each custodian decrypts with their own stored copy | Canary hash, who, when, result |
| S2 | Produce a synthetic backup with the producer holding public keys only; scan the producer for private-key text | Manifest, scan result |
| S3 | **Destroy the operator environment** (containers, temporary directories) | Confirmation |
| S4 | In a clean environment, recover using **only R2**: authenticated decryption, restore into a fresh database, compare with the backup-time fingerprint | Restore report |
| S5 | Repeat using **only R1** | Restore report |
| S6 | Negative cases: wrong key, tampered ciphertext (refused) | Refusals |
| S7 | Rotation drill: replace R1 with R1′; confirm old R1 cannot decrypt new backups; old backups still open with R2 | Results |
| S8 | Compromise drill (paper exercise): document the response steps and decisions | Notes |
| S9 | Key-access log filled for every key use | The log |
Proposed pass criterion (consistent with the plan, not newly invented): S4 and S5 each succeed with a single stored key after the lab is destroyed, and no private key appears in the producer, logs, repository or CI configuration.

## 9. Task 8: Booking extension approval path and the exact changes for owner-only approval
**Status: TRACED. NOT IMPLEMENTED. STOP: D-05.** Currently **both** `OWNER` and `PROPERTY_MANAGER` may approve extensions (approved 2026-11-02, `PHASE_3_SCOPE_REGISTER.md:135`); your pilot rule wording says "Owner approval". No change was made.

### 9.1 Current path (VERIFIED in code)
1. `POST /bookings/:id/extend` (`apps/api/src/booking/booking.controller.ts:66–73`): permission `booking.extend`, then `OriginGuard` and `CsrfGuard`; passes `{organizationId, userId, role}` to the service.
2. Permission layer (`apps/api/src/auth/permissions.ts:60–62`): both roles hold every permission including `booking.extend`.
3. `BookingService.extend` (`booking.service.ts:209–218`): `if (!canApproveExtension(context.role)) throw ForbiddenException('Only an owner or property manager can approve a booking extension')`.
4. `canApproveExtension` / `EXTENSION_APPROVER_ROLES = ['OWNER','PROPERTY_MANAGER']` (`booking.extension.ts:5–9`).
5. Request parsing requires `newEndDate` and a `reason` (≤500 characters); the transaction locks the bed then the booking, checks overlap, updates the end date, and writes an audit event `booking.extended` with `approvedByRole` (`booking.service.ts:286–296`).
6. UI: the "Approve extension" form (`apps/web/src/ops/Bookings.tsx` about 171–206) and the check-in extension form (`apps/web/src/ops/CheckIns.tsx` about 405–420) are **not role-gated**; the capability table `apps/web/src/access.ts:49–53` lists the manager as "allowed".
7. Overstay interaction: overstay days are never billed unless an extension is approved (`apps/api/src/checkin/checkin.rules.ts:15`). The only other route to change a booking end date is a correction, which is financial and gated off.

### 9.2 Exact changes for owner-only approval (smallest set)
| # | File | Change |
|---|---|---|
| 1 | `apps/api/src/booking/booking.extension.ts:4–9` | `EXTENSION_APPROVER_ROLES = ['OWNER']`; update the comment |
| 2 | `apps/api/src/booking/booking.service.ts:214–218` | Update the 403 message ("Only an owner can approve a booking extension"); no logic change; audit metadata unchanged |
| 3 | `apps/api/test/booking.extension.test.ts:6–10` | `canApproveExtension('PROPERTY_MANAGER')` becomes `false`; rename the test |
| 4 | `apps/api/test/integration/booking.integration.test.ts` (extension block, about 279–400) | The existing tests use an `OWNER` organization by default and keep passing; **add** a test with `newOrg('PROPERTY_MANAGER')` expecting 403, no state change and no audit row |
| 5 | `scripts/qa/fixtures/permission-baseline.json:53` | The manager's `POST /bookings/:id/extend` expectation changes from `400` to the forbidden outcome; the exact string must be produced by the baseline probe (not run) |
| 6 | `apps/web/src/access.ts:49–53` and its test | Manager capability `allowed` → `denied` |
| 7 | `apps/web/src/ops/Bookings.tsx`, `apps/web/src/ops/CheckIns.tsx`, overstay banner | Hide or disable the approval controls for managers and say "ask the owner"; map the 403 message |
| 8 | `scripts/e2e/ui-readiness.e2e.mjs` (A02 or a new case) | Manager cannot extend |
| 9 | Docs | A new dated approval record superseding `PHASE_3_SCOPE_REGISTER.md:135` (do not edit history); `TASK_4F1…:411` question |
Alternative at the permission-table level: remove `booking.extend` from the manager's permission set in `permissions.ts`; this would also require changing the "hold every permission" tests (`permission-layer`) and the baseline, so it is the larger change.
**Operational consequence to put to the owner:** managers could no longer clear an overstay; the owner would be a bottleneck. A "manager requests, owner approves" flow would be a new feature (state, endpoint, notification), not a toggle, and is not covered above.

## 10. Task 9: Is bulk room/bed creation needed for about 100 beds?
- **Facts (VERIFIED):** inventory endpoints create one room or one bed per request (`POST properties/:id/rooms`, `POST rooms/:id/beds`); no bulk or count parameter exists in the API, and the UI has no bulk path (code search found none). A partial unique index prevents duplicate active bed labels in a room.
- **Effort estimate:** for example 25 rooms of 4 beds is about 25 room creations plus 100 bed creations (plus floors) through the UI, or the same number of API calls by an operator script (needs session cookie and CSRF handling).
- **Answer:** **not required for correctness**; required only if the owner finds roughly 125 manual form submissions unacceptable. The options are: (a) manual UI entry; (b) a one-time operator script calling the API (keeps validations); (c) direct SQL (bypasses validations and audit; not recommended); (d) a new bulk endpoint and UI (new scope with tests and permission handling). **STOP:** choosing is part of D-03/G7-8; nothing was built.
- Note: the new 100-bed test builds its beds by SQL **in the test only** to create synthetic data; it is not a provisioning method.

## 11. Task 10: Workflow assessment updated
`FIRST_PILOT_WORKFLOW_ASSESSMENT.md` was updated (same task) with an evidence section and corrections: browser E2E now ran with W11 and W12 (28/28); a hostel-scale concurrency test now exists (local; not in CI); `OVERDUE` is derived at read time (`finance.service.ts:158–175`); extension/overstay trace and the owner-only change list; bulk-creation finding. Pilot acceptance statuses were **not** promoted: no workflow is accepted.

## 12. Owner decisions and stop points surfaced
| Stop | Task | Decision |
|---|---|---|
| Owner-only extension approval | 8 | D-05 |
| Roles-and-grants procedure approval and credential holders | 5 | D-13 |
| Migration runbook, abort criteria, forward repair vs restore | 6 | D-14 |
| Custodians, locations, token, rotation | 7 | D-16 |
| How the 100 beds are created | 9 | D-03 |
| Adding the new tests to hosted CI | 2, 3 | G7-2 |
| Committing the new files | all | D-22 |

## 13. Files changed
- **New, untracked, code:** `apps/api/test/integration/hostel-scale.integration.test.ts`, `scripts/qa/pilot-phase1-disposable.mjs`, `scripts/qa/pilot-migration-recovery.test.ts`.
- **New, untracked, docs:** `docs/release/PILOT_ENGINEERING_READINESS_PHASE_1.md` (this file), `docs/release/PILOT_TEST_EVIDENCE.md`.
- **Edited (untracked file I created earlier):** `docs/release/FIRST_PILOT_WORKFLOW_ASSESSMENT.md`.
- **No tracked file modified; nothing staged, committed or pushed.** The existing untracked files, evidence screenshots and the unsigned risk acceptance were not touched.

## 14. What this phase does not establish
Pilot readiness; any production behavior; hosted-CI results for the new files; behavior with many users or multiple instances; restore from backup; independent validation of isolation and authorization; owner approval of any decision above.
