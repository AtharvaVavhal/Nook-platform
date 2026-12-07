# Onboarding V2: production release plan

Status: **prepared, not executed.** Nothing in this document has been run against production, and nothing may be run without the owner's explicit go-ahead for that step. Commands use `<placeholders>` for anything that lives in a secret store. Statements are marked **VERIFIED** (observed locally or against the test bucket in this work), **OWNER-ATTESTED** (the owner said so; not independently checked) or **NOT VERIFIED** (cannot be checked from a development machine).

Companion documents: `ONBOARDING_V2.md` (design, storage, backups, rollback), `ONBOARDING_V2_OWNER_APPROVAL.md` (exact wording to sign), `docs/production/RAILWAY_DEPLOYMENT_RUNBOOK.md`, `docs/ops/BACKUP_RESTORE.md`.

## 1. What is being released

- Branch `feat/resident-onboarding-v2`: its commits over `origin/main` (`86791e5`), the latest of which carries this document. Two additive migrations: `20261211090000_resident_onboarding_v2` and `20261212090000_onboarding_v2_guardian_consent`. No existing table loses a column, row or constraint (one check constraint on `resident_onboardings` is replaced by a wider one).
- Resident app: eight onboarding screens (address, occupation, contacts, photograph (required at Nalanda Girls PG, optional elsewhere), privacy notice and rules). Owner app: submitted information, verification, guardian-consent recording, photograph removal. API: private, API-proxied photograph storage on Cloudflare R2, photograph retention report, backup tool.
- **Not** in this release: billing activation, Renflair changes, resident notifications, any change to the 43 residents' data.

## 2. Pre-release checks (the eight you asked for)

| #   | Check                                                     | Result                                                                                                                                                                                                                                                                                                                                         | Evidence                                                   |
| --- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 1   | Cloudflare test bucket privacy                            | **OWNER-ATTESTED** for public access, `r2.dev` URL, custom domain, storage class, CORS, lock. I have no Cloudflare connector and could not see the dashboard. **VERIFIED by me:** an unsigned read is refused (HTTP 400, nothing served), the credential cannot reach `nook-photos-production`, and the bucket was empty after every test run. | `scripts/qa/r2-smoke.ts`, bucket listing                   |
| 2   | Diff against `origin/main`                                | Reviewed by area (section 3). 75 files, +17.7k/-0.6k lines, of which 35 are generated Prisma client, 1,000 lines the lockfile, 1,000 the schema catalog.                                                                                                                                                                                       | `git diff --stat origin/main...HEAD`                       |
| 3   | History and clean tree                                    | Commit messages describe what and why and carry the co-author trailer. The working tree is clean after the final commit.                                                                                                                                                                                                                       | `git log origin/main..HEAD`, `git status`                  |
| 4   | Rollback recovery                                         | **VERIFIED locally** (previous release `86791e5` against a V2-migrated database): see section 6.                                                                                                                                                                                                                                               | `ONBOARDING_V2.md`, "Rollback safety"                      |
| 5   | Encrypted photo backup and retention                      | **VERIFIED**: unit tests, a real-database integration test, and the operator CLI driven with real `age` against **real R2** (backup, decrypt-and-verify against the database, drill restore, prune, refusal of a production-named restore target). Not configured in production.                                                               | `photo-backup.test.ts`, `photo-backup.integration.test.ts` |
| 6   | CI and automated tests                                    | Every step of `ci.yml` was run locally on the final commit (section 4). One genuine CI failure was found and fixed before any PR existed (the scope self-test fixture did not copy the slice 5.14 reference document).                                                                                                                         | section 4                                                  |
| 7   | Migration and grant order                                 | **VERIFIED** by a full rehearsal with the real `prisma migrate deploy` and the real `grants.sql`/`verify_privileges.sql`: 35 production migrations, then 2, then grants, then 0 violations (also after a second run).                                                                                                                          | section 5                                                  |
| 8   | 43 residents, accounts, bookings, beds, finance unchanged | **VERIFIED in rehearsal**: 43 residents, accounts, bookings, beds; 48 of 48 existing tables byte-identical by row hash; negative control proves the check fails when one name is changed. **NOT VERIFIED in production**, which is what steps 3 and 8 below do.                                                                                | `scripts/ops/data-fingerprint.mjs`                         |

Two honest limits on 8. The rehearsal database holds synthetic residents, not the production ones, and has no invoices or payments (production's finance is also not yet loaded: the owner uploads it later). And the migration deliberately changes `resident_onboardings.step` (completed rows 5 to 7; unfinished rows resume earlier) and adds `organizations.resident_photo_policy` (default `OPTIONAL`); the fingerprint ignores exactly those two things and nothing else.

## 3. Diff review: what to look at

| Area         | Files                                                                | Reviewer focus                                                                                                                                                                                                             |
| ------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migrations   | `prisma/migrations/20261211…`, `20261212…`                           | Additive; the check-constraint swap; no `DELETE`/`DROP TABLE`. Checksums pinned in `g6b-migrations.json`; the first migration was **not** edited after commit (a CI guard enforces that).                                  |
| Server rules | `profile.rules.ts`, `profile.service.ts`, `profile-admin.service.ts` | Guardian consent gate runs before any image is processed; the photograph is never served without a session; staff routes are organisation-scoped with CSRF and Origin guards; audit events never contain the consent note. |
| Storage      | `photo.storage.ts`, `photo.processor.ts`, `photo.sweep.ts`           | Private bucket only; metadata stripped; failures are 503 with nothing half-written; orphan sweep is read-only unless told otherwise.                                                                                       |
| Backups      | `photo.backup.ts`, `scripts/ops/photo-backup.ts`                     | Public-key encryption only; the job holds no decryption key; prune only after a verified write; restore refuses production-named buckets.                                                                                  |
| Resident app | `apps/resident/src/features/onboarding/*`, `content.ts`              | Wording matches the approval document; no resident-ticked consent box.                                                                                                                                                     |
| Owner app    | `OnboardingProfile.tsx`, `opsApi.ts`                                 | Consent recorded only by staff; destructive actions confirm first.                                                                                                                                                         |
| Tests/CI     | `scripts/ci/*`, `scripts/test_phase_scope.py`, `test-files.json`     | Counts and lists updated deliberately, not loosened.                                                                                                                                                                       |

## 4. CI evidence on the final commit (all run locally)

| CI step                                                                                          | Result                                                                    |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| Scope guard self-tests (Python), `verify:scope`                                                  | 76 tests OK; 18/18 checks                                                 |
| Backend `tsc`, ESLint, Prettier; unit tests (`run-unit.js`)                                      | clean; 897 tests                                                          |
| Web and Resident TypeScript, ESLint, Prettier, unit tests; Resident browser regressions (Chrome) | clean; 197 web, 54 resident, 80 browser                                   |
| `check.js` (CI contract), G6A/G6B/ledger/script tests                                            | 811 tests, 0 failures                                                     |
| `npm run build`; `prisma validate`; secret scan; migration contents check                        | pass                                                                      |
| `npm audit --audit-level=high`                                                                   | pass (7 moderate only, same as `origin/main`)                             |
| Full integration (`integration.js full` equivalent, fresh PostgreSQL 17, 30 files)               | see the final report for the count on the final commit                    |
| Real-R2 live suites (`resident-profile-details`, `photo-backup`)                                 | 9 of 9 pass; bucket empty afterwards                                      |
| `pilot-rehearsals` job (disposable PostgreSQL in Docker)                                         | **NOT run**: Docker is unavailable on this machine. It runs in GitHub CI. |

## 5. Order of operations and what was rehearsed

The order is **backup, migrate, grants, verify privileges, deploy API, deploy frontends**. The reason it is safe to migrate before deploying: the previous API keeps working on the new schema (VERIFIED against `86791e5`: completed residents, residents at steps 2 to 4, and a completion at step 4 all work). The reason grants must come before the new API starts: the new tables have **no privileges** for `nook_app` until `grants.sql` runs, so the new API would fail on first use.

Rehearsal (`scratchpad/rehearsal/run.sh`, local PostgreSQL 17, production role layout `nook_migrator`/`nook_app`/`nook_backup`):

```
35 migrations from release 86791e5 applied with prisma migrate deploy   -> 35 recorded
grants.sql + verify_privileges.sql                                      -> 0 violations
43 residents with accounts, bookings, beds and check-ins; 5 completed and 2 part-way onboarding rows
data-fingerprint.mjs  > before.json
prisma migrate deploy (this branch)                                     -> 37 recorded
grants.sql + verify_privileges.sql                                      -> 0 violations; again after a second run -> 0
data-fingerprint.mjs --compare before.json                              -> 48 of 48 identical; 3 new tables; residents 43 -> 43
onboarding steps: before 3x2, 5x5; after 1x2, 7x5   (the one intended data change)
new tables 0 rows; organization photo policy OPTIONAL
negative control: rename one resident -> fingerprint reports "residents" changed, exit 1
```

## 6. Rollback

Application rollback (redeploy the previous API and frontends) needs **no** database change and loses nothing. VERIFIED against the previous release on a V2-migrated database:

- completed residents (step 7): sign in, no repeat onboarding;
- residents at steps 2 to 4: resume; a step-4 resident can finish (the second migration lets that completed row exist at step 5);
- residents who were at V2 screens 5 or 6 (financial or rules): **stuck** (409) under the previous release until restored.

Recovery for the stuck rows (VERIFIED locally; run in production **only** with separate approval at that time): list `SELECT resident_id, step FROM resident_onboardings WHERE completed_at IS NULL AND step IN (5,6)`; take a database backup; then, in one transaction, `UPDATE resident_onboardings SET step = 4, version = version + 1, updated_at = now() WHERE completed_at IS NULL AND step IN (5,6) AND profile_review IS NOT NULL AND profile_reviewed_at IS NOT NULL`, check the row count equals the listing before `COMMIT`, and re-run the listing (expect none). No deletions and no DDL. The new tables are left in place; the previous release ignores them. Database rollback (restoring the pre-release backup) is a different and much heavier action: it discards everything done since the backup, so it is for a failed migration only.

## 7. Production release sequence

Each step names who approves it, the commands, the gate that must pass, and what to do if it does not. **Stop at the first failed gate; do not continue "to see".** Steps 1 and 2 touch GitHub only; steps 3 onward touch production.

### Step 1: Push the feature branch and open the pull request

_Approver: owner._ Not executed.

```
git push -u origin feat/resident-onboarding-v2
gh pr create --base main --head feat/resident-onboarding-v2 \
  --title "Resident onboarding V2: details, contacts, private photograph" \
  --body-file docs/resident-portal/ONBOARDING_V2_RELEASE_PLAN.md
```

Gate: the required checks `quality`, `full-integration` and `pilot-rehearsals` pass on the PR head. If `pilot-rehearsals` or `full-integration` fail, fix on the branch; nothing else proceeds.

### Step 2: Review and approve the merge

_Approver: owner (only reviewer; `main` is protected, administrators included)._ Before merging, the owner has signed `ONBOARDING_V2_OWNER_APPROVAL.md`. Merge with a merge commit, as for earlier releases: `gh pr merge <number> --merge`. Record the merge SHA: every later step deploys exactly that SHA. Not executed.

### Step 3: Fresh encrypted production database backup, and a verified restore

_Approver: owner._ Use the existing procedure (`docs/ops/BACKUP_RESTORE.md`, the `nook-backup` job, `scripts/ops/restore-age-artifact.sh`, drill in section 8 of that document).

1. Record the current state: the baseline fingerprint, run through the same authenticated-TLS path as the migration job with the read-only `nook_backup` credential: `DATABASE_URL=<backup-role-url> node scripts/ops/data-fingerprint.mjs > before.json`. Keep `before.json` (it holds counts and hashes, not records). Also record `select count(*) from residents` (expect 43).
2. Take the backup. Gate: a completed encrypted artifact exists, with the artifact digest recorded where volume writers cannot edit it.
3. **Restore it into an isolated local database and run the fingerprint on the restore.** Gate: identical to `before.json`.

**Known gap, stated plainly:** `RAILWAY_DEPLOYMENT_RUNBOOK.md` and `BACKUP_RESTORE.md` both say a full restore of a real Railway backup is **NOT VERIFIED**, and `age` key custody (who holds the private key, and its recovery) must be settled. If this step cannot be completed, **do not proceed to step 4.** That is the single most important gate in this plan: every later step is recoverable only if this one is real.

### Step 4: Run the two additive migrations

_Approver: owner._ Use the `nook-migrate` job (authenticated TLS; it refuses to run if either TLS check fails): `prisma migrate deploy`. Expected log: 37 migrations found, 2 applied. Gate:

```
select count(*) from _prisma_migrations where finished_at is not null and rolled_back_at is null;  -- 37
select count(*) from _prisma_migrations where finished_at is null;                                 -- 0
```

If a migration fails: it is atomic and additive, so nothing partial remains. Stop, read the error, do not retry blindly. The previous API is still serving and unaffected.

### Step 5: Apply grants and verify privileges

_Approver: owner._ As `nook_migrator`: `psql "$MIGRATION_URL" -f docs/production/deploy-kit/grants.sql`, then `psql "$MIGRATION_URL" -At -f docs/production/deploy-kit/verify_privileges.sql`. Gate: **zero rows**. Then the data check: `node scripts/ops/data-fingerprint.mjs --compare before.json`. Gate: `changed: []`, `residentsAfter: 43`, three new tables. Any `changed` entry stops the release.

### Step 6: Deploy the API with photograph storage disabled

_Approver: owner._ Deploy the merge SHA to `nook-api` with **`PHOTO_STORAGE_*` unset** (the feature is then off; no upload control is shown). Build: `npm ci && npm run build --workspace @nook/api`; start `sh scripts/ops/start-api.sh`. Gates:

- Build log shows `sharp` installed for the platform. **The API imports `sharp` at start-up even with photographs off**, so if its native binary is missing the service will not boot. The lockfile includes Linux glibc and musl builds (VERIFIED), but a Railway build is **NOT VERIFIED**. If it fails to start, redeploy the previous deployment (instant rollback in the platform).
- `GET /api/v1/health` is 200; then `node scripts/ops/verify-api.mjs --base https://api.trynook.in --web-origin https://app.trynook.in` exits 0.
- Sign-in as the owner works; the residents list still reports 43.

### Step 7: Deploy the owner and resident frontends

_Approver: owner._ Deploy the merge SHA to the owner app (`app.trynook.in`) and the resident app (`resident.trynook.in`) through the existing hosting setup (`apps/resident/vercel.json` holds the resident app's headers and `VITE_API_BASE`). Gates: `curl -sI` shows the headers from `vercel.json`; the owner app loads and shows a resident profile with the new "Resident-submitted information" section (empty for everyone: no one has submitted anything yet). A real Vercel build from this configuration is **NOT VERIFIED**.

### Step 8: Verify production health and existing resident data

_Approver: owner._ Run `node scripts/ops/data-fingerprint.mjs --compare before.json` again and the API check from step 6. Gate: still 43 residents, `changed: []`. Confirm in the owner app that rooms, beds and bookings look as before. If anything differs, stop and follow section 6.

### Step 9: Create the private `nook-photos-production` bucket and its credentials

_Approver: owner, in the Cloudflare dashboard._ Bucket `nook-photos-production`; public access off, no `r2.dev` URL, no custom domain, no CORS. A **new** token scoped to that one bucket (Object Read & Write), separate from the test token. `scripts/qa/r2-smoke.ts` is deliberately locked to `nook-photos-test` and must not be pointed at production; production storage is verified in step 12 through the application itself with synthetic data. Credentials go into the platform's secret store only, never a file in the repository, a chat or a log.

### Step 10: Configure encrypted photograph backups and retention

_Approver: owner._ Create the private bucket `nook-photos-backup`, an object-expiry rule of 7 days on it, and two bucket-scoped tokens (read on the photo bucket; read/write/list/delete on the backup bucket). Generate an `age` identity **offline**; only the public recipient goes to the job (`AGE_RECIPIENTS`). Schedule `node --import tsx scripts/ops/photo-backup.ts backup` daily, with an alert when a run does not complete (a missed run lengthens retention beyond the 7 days the notice promises). Gate, once, before enabling photographs: a backup of synthetic data, `verify --identity <file>` clean, and a drill `restore` into a test bucket identical. Also decide who runs `scripts/ops/photo-retention-report.ts`, and how often (weekly suggested); without that the "30 days after checkout" sentence is untrue.

### Step 11: Enable photograph storage

_Approver: owner._ Set the five `PHOTO_STORAGE_*` variables on `nook-api` (names in `.env.example`), redeploy the API. Gate: `/api/v1/health` 200; organisation photograph policy is still `OPTIONAL` (the policy change is step 11b, taken only after storage is verified in step 12).

### Step 11b: Set Nalanda Girls PG photograph policy to REQUIRED

_Approver: owner. Not executed; needs the signed approval document and its own go-ahead, after step 12 passes._ One change to one organization row: `resident_photo_policy = 'REQUIRED'` for Nalanda Girls PG only. No resident record changes. Residents who finish without a photograph (under 18 awaiting guardian consent, or storage unreachable) are the follow-up list the hostel must work through. Gate: a synthetic resident cannot finish without a photograph while storage is reachable, and can when it is not; a synthetic resident who finished without one sees the dashboard action, adds the photograph from Profile, and the owner portal shows "Photo missing" before and nothing after. The 5 residents who finished the earlier release will see the dashboard action for the same reason once the policy is `REQUIRED`; nothing is sent to them. Rollback: set the value back to `OPTIONAL`.

### Step 12: Verify production storage with synthetic data

_Approver: owner._ Use a **synthetic** test resident only (never one of the 43): upload a generated image, see it in the owner app, replace it, remove it, and confirm the bucket holds no object afterwards (list it with the production-scoped token). Confirm an unauthenticated request to the image route is refused, and that another hostel's session cannot read it. Remove the synthetic resident's data afterwards through the application's own actions.

### Step 13: Renflair sign-off and live OTP testing

_Approver: owner and Renflair._ Outside this branch: Renflair sign-off and the live OTP test follow `RENFLAIR_OWNER_DECISIONS.md` and `RENFLAIR_CLOSURE_REPORT.md`. This release changes nothing about Renflair and sends no notifications. Residents cannot sign in to onboard until live OTP works, so this is a hard prerequisite for step 14.

### Step 14: One consenting resident's pilot

_Approver: the resident and the owner._ One resident who has agreed, onboarded on their own phone, with the owner watching the owner-app view. Gates: the notice and rules shown match `ONBOARDING_V2_OWNER_APPROVAL.md` word for word and the recorded version is `2026-12-12`; their details and (if given) photograph appear for staff only; nothing else about their record changed (fingerprint, ignoring their own onboarding rows). If the resident is under 18, staff record guardian consent first.

### Step 15: Roll out to the remaining residents

_Approver: owner, after the pilot._ In batches the owner chooses, by the owner's own messages (this system sends none). Watch for 5xx, upload failures (`PHOTO_STORAGE_UNAVAILABLE`), and residents stuck on a screen. Re-run the fingerprint after each batch.

## 8. GO / NO-GO

**Technical readiness: GO to proceed with steps 1 and 2** (push, PR, CI), because every local gate passes and the evidence above is real. **Production execution (steps 3 onward): NO-GO until all of these are closed:**

1. The owner signs the exact wording in `ONBOARDING_V2_OWNER_APPROVAL.md` (notice, proposed rule 1, who runs the retention report).
2. `pilot-rehearsals` and `full-integration` are green in GitHub CI on the PR (not run here: no Docker).
3. A real encrypted production database backup exists **and has been restored and compared** (step 3). This has never been verified on Railway.
4. `age` key custody for both the database and the photograph backups is settled.
5. The Cloudflare bucket settings in check 1 are confirmed by the owner (I could not see them).
6. Renflair sign-off and a live OTP test (step 13) before any resident is invited.
