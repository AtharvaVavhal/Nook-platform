# Pilot engineering phase 1: test evidence

Run on 2026-11-13 between 15:45 and 15:52 UTC (21:15–21:22 IST), from `main` at `caf57fcb54209a99674e4c362d00a6444506ba8f`. **Engineering evidence only. Nothing here claims pilot readiness.** Everything ran locally against disposable, synthetic data. No production system, Railway, Vercel, DNS or AWS was contacted.

## Environment
macOS laptop; Node v24.22.1; Docker 29.8.0; Prisma 7.10.1; disposable PostgreSQL `postgres:17.11-alpine` on a tmpfs, bound to `127.0.0.1` on a random port, labeled and removed after each run (every run printed `CLEANUP VERIFIED`); Chrome at `/Applications/Google Chrome.app` for the browser run. CI uses PostgreSQL 17.10; the repository's disposable harness uses 17.11, which is what ran here.

## Results at a glance
| ID | What ran | Result | Skipped |
|---|---|---|---|
| T-01 | Browser E2E, existing harness, `full` profile | **28 passed, 0 failed** | **0** (W11 and W12 included) |
| T-02 | Existing migration-failure test (installed Prisma engine) | 1 passed | 0 |
| T-03 | **New** 100-bed concurrency test | 2 passed (after one failed attempt caused by the test client, below) | 0 |
| T-04 | **New** migration forward-repair rehearsal | 1 passed | 0 |
| T-05 | **New** roles-and-grants draft rehearsal with the repository ACL verifier | Passed (after one failed attempt caused by my output pattern, below) | 0 |
| T-06 | API database-free unit tests (`npm run test --workspace @nook/api`) | 452 passed, 0 failed | 0 |
| T-07 | Web unit tests (`npm run test --workspace @nook/web`) | 120 passed, 0 failed | 0 |
| T-08 | CI's database-free runner (`node scripts/ci/run-unit.js`, includes the permission-layer tests) | 440 passed, 0 failed | 0 |
| T-09 | ESLint, Prettier check and `tsc --noEmit` on the three new code files / API project | exit 0 / clean / exit 0 | — |

Attempts that failed and why are reported in §T-03, §T-05 and §T-08 below; none is hidden.

---

## T-01 Browser end-to-end (existing scenarios, current `main`)
- **Command:** `NOOK_ALLOW_DISPOSABLE_INTEGRATION_DB=1 NOOK_UI_AUDIT_PHASE=<scratch dir> NOOK_UI_SKIP="" node --import tsx scripts/qa/ui-readiness-disposable.mjs full regression`. The audit-phase variable was set to an absolute scratch path so screenshots were **not** written into `docs/ui-readiness/evidence/` (the existing untracked evidence there was not touched).
- **Started:** 15:45:05 UTC; finished before 15:47:08 UTC (about two minutes).
- **Result (machine-read from `results.json`):** 28 scenarios, 28 PASS, **0 SKIP, 0 FAIL**; 276 route/viewport checks; 0 page errors; 6 probes. Scenarios: A01 A02 A03 A04, W01–W12, R01 R02, X01–X04, P01–P04, S01 S02.
- **Compared with the earlier reported run** (`PILOT_RELEASE_READINESS.md` §4: 26 passed, 2 skipped): W11 (monthly invoice generation skips the existing invoice) and W12 (reverse and replace payment preserves history) **now ran and passed**.
- **Limits:** real Chrome, Vite and Nest on one machine with a disposable database. It is not part of hosted CI. Not run against any deployed stack.
- **Evidence:** `e2e.log` (2,897 B, sha256 `a30f29e1c93d14c5…`), `e2e-shots/results.json` (73,301 B, `75bfbfe53923a03f…`), 151 files / 12 MB of screenshots; all under the session scratchpad `pilot-eng/`.

## T-02 Existing migration-failure test
- **Command:** `NOOK_ALLOW_DISPOSABLE_INTEGRATION_DB=1 node --import tsx scripts/qa/phase4-disposable.mjs full migration-failure`.
- **Result:** 1 passed in about 1 s. Output: error `P3018` on the injected failing migration, retry blocked with `P3009`, **`partialDdlRemains: true`**, the 24 prior migrations preserved.
- **Meaning:** with Prisma 7.10.1 on PostgreSQL 17.11, the statements before the failing one stay applied.
- **Evidence:** `migration-failure.log` (587 B, `1d4ed94507ee088e…`).

## T-03 New: 100-bed concurrency test
- **Files:** `apps/api/test/integration/hostel-scale.integration.test.ts` (new) and the runner `scripts/qa/pilot-phase1-disposable.mjs` (new).
- **Design:** one synthetic organization with 100 beds (5 floors × 5 rooms × 4 beds) and 600 synthetic residents; real HTTP requests to the real Nest application (supertest) with a real login (owner). Test 1: for every bed, three competing requests for the same window. Test 2: for every bed, windows A (2026-12-01→2027-03-01), B (2027-03-01→2027-06-01, adjacent to A) and C (2027-02-01→2027-04-01, overlapping both) at once.
- **Asserted invariants (only ones the service already promises):** statuses are 201 or 409 only; test 1: exactly one 201 and two 409 per bed, exactly one live booking per bed, **0 overlapping live bookings**; test 2: 0 overlaps, and each bed ends with exactly {A,B} or {C}. No latency threshold is asserted because none has been approved.
- **Attempt 1 failed (test-client artifact):** sending 300 simultaneous connections from one test process produced `ECONNRESET` at connect, before the API saw the requests (`hostel-scale.attempt1-econnreset.log`, sha256 `e328d174bb50fda9…`). Fix: requests are sent in waves of 20 beds (60 in flight), so each bed still has its three competing requests in flight together.
- **Attempt 2 result:** both tests passed.
  | Test | Requests | Statuses | Wall clock | Latency p50 / p95 / max |
  |---|---:|---|---:|---|
  | Same-window contention | 300 | 201 × 100, 409 × 200 | 1,834 ms | 216 / 475 / 547 ms |
  | Mixed windows | 300 | 201 × 199, 409 × 101 | 1,738 ms | 200 / 335 / 382 ms |
  Mixed-window outcomes: {A,B} on 99 beds, {C} on 1 bed; 0 overlaps; no 5xx.
- **Limits:** client and server share one process and one machine (no network latency); one database; one organization (bookings in an organization are serialized by the organization gate, so these numbers reflect that design); synthetic data; 60 requests in flight, not 300. This does not show behavior under many simultaneous staff users on production hardware.
- **Evidence:** `hostel-scale.log` (21,236 B, `a9ac920d265f20af…`).

## T-04 New: migration forward-repair rehearsal
- **Files:** `scripts/qa/pilot-migration-recovery.test.ts` (new), run through the same runner (`migration-recovery` mode).
- **Steps and outcome (disposable database, synthetic migration only):** deploy a failing migration → `P3018`, earlier statement's table remained (partial DDL) → blind redeploy refused with `P3009` → `migrate status` names the failed migration → reviewed cleanup (`DROP TABLE` of the partial object) → `prisma migrate resolve --rolled-back <name>` → corrected migration file → `migrate deploy` succeeds → status "up to date"; the 24 original ledger rows and checksums unchanged; 25 migrations finished.
- **Limits:** forward repair only. **Restore from a backup was not rehearsed.** The probe is synthetic; a real failure may leave different partial state. Whether this repair path is acceptable for production is D-14, an owner decision, and it was not decided here. The repository's own runbook note says not to "mark a migration as applied"; this rehearsal marks one as **rolled back** (a different state) and does not mark anything applied.
- **Evidence:** `migration-recovery.log` (885 B, `9594de4f43aa3fee…`).

## T-05 New: roles-and-grants draft rehearsal
- **Procedure:** the draft in `PILOT_ENGINEERING_READINESS_PHASE_1.md` §6, built from the CI harness's tested role setup, applied to a fresh disposable cluster (roles named `nook_draft_*`), migrations run by the migrator, grants applied after migration.
- **Checks and results:**
  - The repository's ACL verifier (`docs/release/restore-acl-verification.sql`, run read-only) reported **`SUMMARY|violations|0`** on the draft.
  - Real statements as the runtime role: `SELECT` on `residents` succeeded; `DELETE` and `UPDATE` on `audit_events`, `UPDATE` on `invoice_voids`, `DELETE` on `residents`, `CREATE TABLE`, and reading `_prisma_migrations` were each refused with SQLSTATE `42501` (insufficient privilege).
  - Real statements as the read-only role: `SELECT` succeeded; `INSERT` and `DELETE` were refused with SQLSTATE `25006` (read-only session). Because the session setting fires first, these two checks do not by themselves prove the absence of table privileges; the verifier's `readonly_can_write` check covers that, and its detection was tested below.
  - Four injected deviations (runtime gains DELETE on `payments`; runtime gains UPDATE on `audit_events`; read-only gains INSERT on `residents`; runtime loses UPDATE on `beds`) were each detected by the verifier and, after reverting, the verifier returned 0 again.
- **Attempt 1 failed (my pattern):** the verifier printed `SUMMARY|violations|0|` with a trailing separator that my regular expression rejected (`roles-grants.attempt1-regex.log`, `3b188fee66ccc3da…`); the draft already had 0 violations. Fixed the pattern and re-ran.
- **Limits:** a disposable PostgreSQL 17.11 cluster with a superuser available to the administrator step. Not run on Railway's custom-image service, not run as a non-superuser administrator, not applied to any production database. The verifier's own limits (documented in its header) apply.
- **Evidence:** `roles-grants.log` (1,828 B, `8c533053a766e128…`).

## T-06 / T-07 / T-08 Unit suites
- API: 452 passed, 0 failed (`api-unit.log`, 112,383 B, `b1517802f20b1441…`). Web: 120 passed, 0 failed (`web-unit.log`, `6a9bee387d7c15ff…`). CI's database-free runner: **440 passed**, 0 failed (`ci-run-unit.log`, `4fce91483d951268…`); it includes the permission-layer tests ("OWNER and PROPERTY_MANAGER hold every permission; anything else holds none", "every permission in the table is used by at least one route", "the seven previously session-only controllers expose only permission-protected routes").
- **Failed attempt (my invocation):** running `scripts/qa/permission-layer.test.ts` directly failed with "Parameter decorators only work when experimental decorators are enabled" because the API's TypeScript configuration (`TSX_TSCONFIG_PATH`) was not set; CI runs it through `scripts/ci/run-unit.js`, which passed (`permission-layer.attempt1-no-tsconfig.log`, `a6fb9b7719d3d039…`).
- The counts differ (452 vs 440) because the two commands select different file sets; both passed.

## T-09 Static checks on new code
`eslint` exit 0 on the three new code files; `prettier --check` "All matched files use Prettier code style"; `tsc --noEmit -p apps/api/tsconfig.json` exit 0 (the API tsconfig includes `test/**/*.ts`).

---

## Not run
The full database integration suite (hosted CI ran it green on the merge commit; it was not re-run locally); the repository's `performance`, `a6`, `transfer-*` and `probes` modes; the web production build; any test of the new files in hosted CI (the new files are untracked and not in `scripts/ci/test-files.json`); anything on Railway, Vercel or the real hostnames.

## Skipped tests
None in any run above.

## Reproducing
Each command in §T-01…T-05 is repeatable on a machine with Docker, Node 24 and the local `postgres:17.11-alpine` image. New-file commands: `NOOK_ALLOW_DISPOSABLE_INTEGRATION_DB=1 node --import tsx scripts/qa/pilot-phase1-disposable.mjs <hostel-scale|migration-recovery|roles-grants>`.

## Evidence location and durability
Logs and screenshots are in the session scratchpad under `pilot-eng/` (a temporary directory). The hashes above identify them. They are not in the repository.

## Files changed by this task
New, untracked: `apps/api/test/integration/hostel-scale.integration.test.ts`, `scripts/qa/pilot-phase1-disposable.mjs`, `scripts/qa/pilot-migration-recovery.test.ts`, this file and `docs/release/PILOT_ENGINEERING_READINESS_PHASE_1.md`; plus an edit to the previously untracked `docs/release/FIRST_PILOT_WORKFLOW_ASSESSMENT.md`. No tracked file was modified.
