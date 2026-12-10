# First pilot — execution plan and tracker (one hostel, about 100 beds)

Prepared 2026-11-13 (~15:30–16:00 UTC) from `main` at `caf57fcb54209a99674e4c362d00a6444506ba8f`. **Planning only. This document authorizes nothing and records no owner approval.** Nook is **not pilot-ready**. No gate below is complete: a gate is complete only when every task in it has verification evidence, and none does yet.

Companion documents: `POST_MERGE_PRODUCTION_READINESS_AUDIT.md` (source of truth for blockers), `FIRST_PILOT_WORKFLOW_ASSESSMENT.md`, `FIRST_PILOT_OWNER_DECISIONS.md` (decision IDs `D-nn`).

## Evidence conventions and limitations
- Status values: **DONE (planning)** · **READY** (safe to start now) · **BLOCKED – OWNER** (needs a decision) · **BLOCKED – ACCESS** (needs infrastructure access) · **BLOCKED – DEPLOY** (must wait for deployment authorization) · **EVIDENCE NEEDED**.
- This task changed nothing outside three new planning files. No test was run; no infrastructure was modified; Railway and DNS were read only. Vercel was not readable (HTTP 403).
- Some statements in older documents are stale; where this plan relies on a document, it says so.

---

## 1. Phase 1 — Revalidation of the audit's findings (2026-11-13 ~15:31 UTC)

| # | Audit finding | Current classification | Evidence now |
|---|---|---|---|
| — | Git: `main` at the merge commit; CI green | **VERIFIED** | `HEAD == origin/main == caf57fcb…`; `CI completed/success`; 1,004 untracked, 0 tracked mods |
| — | Release candidate uncommitted; hosted CI never ran the finance suites | **RESOLVED** | Merged; the `full` CI profile includes `finance`, `invoice-scheduler`, `corrections` and passed |
| — | PR #2 was a draft | **RESOLVED** | Merged 2026-11-13 13:56:13 UTC |
| 1 | Railway API: 0 deployments, 0 variables | **VERIFIED (still open)** | `@nook/api` deployment list empty; 0 user-defined variables |
| 2 | Railway Postgres has no application tables; migrations not run | **VERIFIED earlier, not re-queried** | Only deployment `f2e6c53f` (17:29 IST) exists; no database connection was made in this task |
| 3 | `api.trynook.in` serves a Vercel placeholder | **VERIFIED (still open)** | `<title>Nook API — Coming soon</title>`, `/api/v1/health` is `text/html` |
| 4 | No production roles or grants | **VERIFIED earlier, not re-queried** | Roles-and-grants procedure still "not yet written" (`BACKUP_RESTORE.md` §6.3, §11) |
| 5 | Backup/restore not established | **VERIFIED (still open)** | No production backup; no off-site copy; no real-backup drill |
| 6 | Encryption-key custody not established | **VERIFIED (still open)** | Design proposed only; lab keys were lost; no deputy |
| 7 | Migration runbook G-16 incomplete | **VERIFIED (still open)** | Stated as "not documented in the repository" in `PRE_MIGRATION_BACKUP_CHECKLIST.md` (a local, untracked file) |
| 8 | Vercel mapping unverified | **UNVERIFIED (partly inferred)** | `www` and `api` hosts are byte-identical to files in the separate `trynook` repo (own Vercel project `trynook`); no Vercel signal on `Nook-platform`; dashboard unreadable |
| 9 | Sentry not configured | **VERIFIED (still open)** | `@nook/api` has no variables and no deployment |
| 10 | Incident roles unnamed | **BLOCKED BY OWNER DECISION** | `BACKUP_RESTORE.md` §7 table blank |
| 11 | Risk acceptance unsigned | **VERIFIED; BLOCKED BY OWNER DECISION** | SHA-256 `0a25bf18…`, "DRAFT", untracked |
| 12 | First-user provisioning procedure undocumented | **PARTLY RESOLVED** | Tool exists (`scripts/ops/provision-user.ts`, supports `--create-org`, temporary password shown once); a production procedure is not written |

New findings from Phase 4 (see the assessment): the product is staff-operated, phone OTP and tenant accounts are **not built and out of current scope**; monthly invoicing is manual unless a cron service is approved; browser E2E is not in hosted CI.

---

## 2. Phase 3 — Work classification

| Class | Meaning | Tasks |
|---|---|---|
| **A** Safe documentation-only | No system touched | G1-5, G1-6 (draft), G1-7, G1-8, G1-9, G1-10, G2-4, G4-1a. Writing drafts is safe; **committing them needs D-22** |
| **B** Local code or tooling on synthetic data | Disposable local database only; tests added; isolated and reviewable | G2-1, G2-2, G2-3, G3-2, G3-3, G7-1, G7-2, G7-4, G7-5 — each only after its scope is approved (named in the task) |
| **C** Needs owner approval | A decision or sign-off | All G0 tasks; G1-4; G3-5, G3-6, G3-10; G6-3 |
| **D** Needs infrastructure access | Dashboard, CLI or API access | G3-1, G3-4, G4-2, G5-1, G6-1, G6-5 |
| **E** Blocked until deployment authorization | Production or live-stack action | G2-5, G2-6, G2-7, G3-7, G3-8, G3-9, G4-4, G4-5, G5-3, G5-4, G5-5, G6-4, G7-6, G7-7 |

**What was done in this task (A):** the three planning documents only. No class-B work was started, because each class-B item needs its scope confirmed first (listed in §3 per task).

---

## 3. Gate tracker

Risk: L low · M medium · H high. Every "Owner approval" cell is a requirement, not a given approval. "Verification evidence" is empty unless something exists today.

### G0 — Owner decisions and approvals
| ID | Description | Depends on | Risk | Owner approval | Acceptance criteria | Verification evidence | Status | Next action |
|---|---|---|---|---|---|---|---|---|
| G0-1 | Sign the pilot risk acceptance personally | — | H | D-01 | Every §3 row chosen, expiry set, §5 name/date/signature in the owner's hand | none (file unsigned, `0a25bf18…`) | BLOCKED – OWNER | Owner completes the document |
| G0-2 | Pilot operating model (staff-operated vs tenant self-service/OTP) | — | H | D-02 | Written choice; if B, a scope slice exists | none | BLOCKED – OWNER | Decide D-02 |
| G0-3 | Pilot limits (hostel, beds, users, start date) | — | M | D-03 | Written limits | none | BLOCKED – OWNER | Decide D-03 |
| G0-4 | Confirm manual payment recording | — | M | D-04 | Written; no gateway scope | none | BLOCKED – OWNER | Decide D-04 |
| G0-5 | Overstay approval semantics | — | L | D-05 | Written | none | BLOCKED – OWNER | Decide D-05 |
| G0-6 | Define "reconciliation" for the pilot | — | M | D-06 | Written | none | BLOCKED – OWNER | Decide D-06 |
| G0-7 | Monthly invoicing mode | — | M | D-07 | Written | none | BLOCKED – OWNER | Decide D-07 |
| G0-8 | KYC handling | — | M | D-08 | Written | none | BLOCKED – OWNER | Decide D-08 |
| G0-9 | Web hostname and origin | — | M | D-09 | Hostname fixed; `WEB_ORIGIN` and `VITE_API_BASE` values agreed | none | BLOCKED – OWNER | Decide D-09 |
| G0-10 | Approve `api.trynook.in` cut-over | G1-8 | H | D-10 | Approval of a written procedure | none | BLOCKED – OWNER | After G1-8 exists |
| G0-11 | Vercel access and `nookcd` identity | — | M | D-11 | Access granted or settings supplied | none | BLOCKED – OWNER | Authorize (link or `vercel login`) |
| G0-12 | Railway deployment shape | — | M | D-12 | Repo, branch, auto-deploy off, `@nook/web` decision | none | BLOCKED – OWNER | Decide D-12 |
| G0-13 | Roles and grants approach | — | H | D-13 | Roles named; credential holders named | none | BLOCKED – OWNER | Decide D-13 |
| G0-14 | Migration runbook and abort criteria approval | G1-6 | H | D-14 | Approved runbook | none | BLOCKED – OWNER | After G1-6 draft |
| G0-15 | Backup path decisions (platform evidence, S3, workflow location) | G3-1 | M | D-15 | Written | none | BLOCKED – OWNER | Decide D-15 |
| G0-16 | Key custody (custodians, locations, deputy, token, rotation) | — | H | D-16 | Named custodians and locations | none | BLOCKED – OWNER | Decide D-16 |
| G0-17 | Retention and legal retention | — | M | D-17 | Accountant-confirmed period | none | BLOCKED – OWNER | Decide D-17 |
| G0-18 | Sentry and uptime monitoring | — | M | D-18 | Region, recipients, backup person | none | BLOCKED – OWNER | Decide D-18 |
| G0-19 | Name incident roles | — | M | D-19 | `BACKUP_RESTORE.md` §7 filled | none | BLOCKED – OWNER | Decide D-19 |
| G0-20 | Independent validation owner | — | M | D-20 | Reviewer and scope named | none | BLOCKED – OWNER | Decide D-20 |

### G1 — Documentation and operational procedures
| ID | Description | Depends on | Risk | Owner approval | Acceptance criteria | Verification evidence | Status | Next action |
|---|---|---|---|---|---|---|---|---|
| G1-1 | This execution plan | — | L | — | File exists, reviewed | this file (untracked) | DONE (planning) | Owner review |
| G1-2 | Workflow assessment | — | L | — | File exists | `FIRST_PILOT_WORKFLOW_ASSESSMENT.md` | DONE (planning) | Owner review |
| G1-3 | Owner decisions list | — | L | — | File exists | `FIRST_PILOT_OWNER_DECISIONS.md` | DONE (planning) | Owner answers |
| G1-4 | Commit untracked release docs and these planning docs via an approved PR | D-22 | M | D-22 | PR merged with an explicit file list; no bulk staging | none | BLOCKED – OWNER | Owner approves a PR |
| G1-5 | Correct doc drift: re-date `PILOT_RELEASE_READINESS.md`; fix `WEB_API_TOPOLOGY.md` host assumption; fix `BACKUP_RESTORE.md` §3.2 (Cron/TCP proxy vs GitHub Actions/no exposure) | G0-9, G0-15 | L | G1-4 | Docs match decisions | none | READY (draft) | Draft after decisions |
| G1-6 | Migration runbook (G-16): command, verification queries, abort criteria, P3009 handling, pre-migration backup gate | D-14 | H | D-14 | Reviewed against a disposable rehearsal (G2-3) | none | READY (draft) | Draft; do not run anything |
| G1-7 | First-organization and first-user provisioning procedure (`provision-user.ts`) | D-13 | M | D-13 | Procedure with confirm-target, temporary-password handling, audit trail | none | READY (draft) | Draft |
| G1-8 | `api.trynook.in` cut-over procedure (Vercel DNS, wildcard, TLS, rollback) | D-10, G5-1 | H | D-10 | Reviewed procedure | none | READY (draft, needs G5-1 facts) | Draft after Vercel read |
| G1-9 | Incident-response runbook (using `OBSERVABILITY.md` §5, `BACKUP_RESTORE.md` §7) | D-19 | M | D-19 | Roles, escalation, contacts | none | READY (draft) | Draft |
| G1-10 | Restore operator runbook for the hardened tools | G3-3 | M | — | Walkthrough on synthetic data | none | READY (draft) | After G3-3 |

### G2 — Database roles, grants and migration safety
| ID | Description | Depends on | Risk | Owner approval | Acceptance criteria | Verification evidence | Status | Next action |
|---|---|---|---|---|---|---|---|---|
| G2-1 | Roles-and-grants procedure/script (migrator, runtime, read-only backup) developed on a disposable local database | D-13 | H | D-13 (design) | Runtime role has no DELETE; no UPDATE on `audit_events`/`invoice_voids`; matches CI-tested matrix | none | BLOCKED – OWNER (class B once approved) | Decide D-13 |
| G2-2 | Verify grants against the matrix using `docs/release/restore-acl-verification.sql` | G2-1 | M | — | 0 violations on the baseline; deviations detected (the document records 31/31 on a local run; not re-run) | `restore-acl-verification.validation-2026-11-13.txt` (untracked) | EVIDENCE NEEDED | Re-run on the approved roles |
| G2-3 | Migration rehearsal on disposable PostgreSQL 17.10 including injected failure (P3009) and forward repair | G1-6 | H | — | Documented outcomes for success and failure | none | READY (class B, synthetic only) | Needs scope confirmation |
| G2-4 | Abort criteria and rollback decision tree | G1-6 | M | D-14 | Written; reviewed | none | READY (draft) | Draft |
| G2-5 | Create roles in the Railway database | G2-1, G0-13 | H | explicit deploy authorization | Roles exist; grants verified read-only | none | BLOCKED – DEPLOY | Wait |
| G2-6 | Run production migrations (24) | G3-7, G2-5, G1-6 | H | explicit deploy authorization | Ledger lists all 24 finished; no failed rows | none | BLOCKED – DEPLOY | Wait |
| G2-7 | Read-only ledger check before and after | G2-6 | M | — | `_prisma_migrations` state recorded | none | BLOCKED – DEPLOY | Wait |

### G3 — Backup, restore and encryption-key recovery
| ID | Description | Depends on | Risk | Owner approval | Acceptance criteria | Verification evidence | Status | Next action |
|---|---|---|---|---|---|---|---|---|
| G3-1 | Capture Railway Volume/Backups dashboard evidence (E1–E9 of the checklist) | — | M | — | Screenshots/notes recorded with dates | none | BLOCKED – ACCESS | Owner or operator reads the dashboard |
| G3-2 | Key-custody rehearsal on synthetic data with keys stored in two independent places, then destroy the operator environment and recover | D-16 | H | D-16 | Restore succeeds from the recovery key alone after lab destruction | none (earlier lab lost its keys) | BLOCKED – OWNER (class B once approved) | Decide D-16 |
| G3-3 | Adopt hardened producer and restore-from-artifact tooling (currently outside the repo) | D-15 | M | D-15 (location) | Reviewed, tested; refusal and tamper cases pass | lab results (copied to `~/Documents/Nook-Backup-Audit/`) | EVIDENCE NEEDED | Decide where it lives |
| G3-4 | Test `railway ssh` transport (binary stream, exit codes, token scope) on a throwaway service | G3-1 | M | creation approval | Fidelity and exit-code behavior proven | none | BLOCKED – ACCESS | Needs approval for a throwaway resource |
| G3-5 | S3 bucket, Block Public Access, versioning/Object Lock, KMS, OIDC role, least-privilege IAM | D-15, D-16 | H | each resource | Resources exist and are policy-checked | none | BLOCKED – OWNER/ACCESS | Decide D-15 |
| G3-6 | GitHub Actions backup workflow (schedule, manual, pre-migration, OIDC, concurrency, alerts) | G3-3, G3-5 | H | D-15 | Workflow tested against a test target | none | BLOCKED – OWNER | After G3-5 |
| G3-7 | Pre-migration backup of the real database, verified | G2-5, G3-3 | H | explicit deploy authorization | Manifest, checksum, authenticated decryption check | none | BLOCKED – DEPLOY | Wait |
| G3-8 | Isolated restore drill from a **real** backup, RTO measured | G3-7, G2-1 | H | explicit deploy authorization | Drill passes; RTO recorded; owner ratifies RPO/RTO | none | BLOCKED – DEPLOY | Wait |
| G3-9 | Recovery-key verification by each custodian | G3-2, D-16 | M | D-16 | Each custodian decrypts a recent `fingerprint` file | none | BLOCKED – DEPLOY | Wait |
| G3-10 | Retention and lifecycle implemented (14/8/12 + pre-migration) | G3-5, D-17 | M | D-17 | Lifecycle rules verified | none | BLOCKED – OWNER | Decide D-17 |

### G4 — Railway API configuration and controlled deployment preparation
| ID | Description | Depends on | Risk | Owner approval | Acceptance criteria | Verification evidence | Status | Next action |
|---|---|---|---|---|---|---|---|---|
| G4-1a | Confirm from code which variables are mandatory at start-up with all gates off (`APP_ENV`, `WEB_ORIGIN`, `TRUST_PROXY_HOPS`, `DATABASE_URL`; whether `CORRECTION_RECEIPT_SECRET` is needed when corrections are gated) | — | L | — | Written list with file/line refs | partial: `config.ts`, `OBSERVABILITY.md` §3 | READY (A) | Read code, write list |
| G4-1b | Set variables (runtime-role `DATABASE_URL`, `APP_ENV=production`, `WEB_ORIGIN`, `TRUST_PROXY_HOPS=1`, `LOG_LEVEL`, `SENTRY_*`); **never** `CORRECTIONS_FINANCIAL_APPLY_ENABLED` | G0-9, G2-5 | H | explicit authorization; secrets generated only with approval | Names present, values never printed; gate UNSET | none (0 variables today) | BLOCKED – DEPLOY | Wait |
| G4-2 | Service settings: source repo/branch, root directory, Node 24, build `npm run build --workspace @nook/api`, start `node dist/main.js`, healthcheck `/api/v1/health`, auto-deploy off, Wait for CI | D-12 | M | D-12 | Dashboard evidence recorded | none | BLOCKED – ACCESS | Decide D-12 |
| G4-3 | Decide fate of `@nook/web` Railway service | D-12 | L | D-12 | Removed or documented as unused | none | BLOCKED – OWNER | Decide D-12 |
| G4-4 | First controlled API deployment | G0-1, G2-5, G3-7, G4-1b, G4-2 | H | explicit deploy authorization | Health and DB-health return JSON 200 | none | BLOCKED – DEPLOY | Wait |
| G4-5 | Post-deploy verification, `WEB_API_TOPOLOGY.md` §6.1 | G4-4 | M | — | Evidence recorded | none | BLOCKED – DEPLOY | Wait |

### G5 — API domain routing and frontend hosting verification
| ID | Description | Depends on | Risk | Owner approval | Acceptance criteria | Verification evidence | Status | Next action |
|---|---|---|---|---|---|---|---|---|
| G5-1 | Read Vercel: project per hostname, connected repo, production branch, ignored build step, domain assignments, DNS records | D-11 | M | D-11 | Table of host → project → repo → branch | partial inference only | BLOCKED – ACCESS | Owner authorizes |
| G5-2 | Decide web host and origin | D-09 | M | D-09 | Decision recorded | none | BLOCKED – OWNER | Decide D-09 |
| G5-3 | `api.trynook.in` → Railway cut-over (Vercel DNS; remove the host route from the `trynook` project in coordination) | G0-10, G1-8, G4-4 | H | D-10 + deploy authorization | `/api/v1/health` returns JSON from Railway; countdown sites unaffected | none | BLOCKED – DEPLOY | Wait |
| G5-4 | Vercel project and env (`VITE_API_BASE`) for the Nook web app | G5-1, G5-2 | H | deploy authorization | Production build points at the API | none | BLOCKED – DEPLOY | Wait |
| G5-5 | Cookie, CORS, CSRF, proxy-address and session-expiry checks on the real hostnames (`WEB_API_TOPOLOGY.md` §6.2–6.5) | G5-3, G5-4 | M | — | Each check recorded | none | BLOCKED – DEPLOY | Wait |
| G5-6 | Confirm no change to `www.trynook.in` and the placeholder hosts at any step | — | M | — | Before/after byte hashes | baseline hashes taken 2026-11-13 | READY | Re-hash at each step |

### G6 — Security, monitoring and operational validation
| ID | Description | Depends on | Risk | Owner approval | Acceptance criteria | Verification evidence | Status | Next action |
|---|---|---|---|---|---|---|---|---|
| G6-1 | Sentry project, DSN on the API service, alerts, one end-to-end verification (`OBSERVABILITY.md` §7) | D-18, G4-4 | M | D-18 | Test issue received by owner and backup person | none | BLOCKED – OWNER | Decide D-18 |
| G6-2 | Uptime monitor for `/api/v1/health` | D-18 | L | D-18 | Alert fires on a simulated outage | none | BLOCKED – OWNER | Decide D-18 |
| G6-3 | Independent validation of tenant isolation and authorization | D-20 | H | D-20 | Reviewer report; no cross-organization access | none (own tests only) | BLOCKED – OWNER | Decide D-20 |
| G6-4 | `TRUST_PROXY_HOPS` check on live Railway | G4-4 | M | — | Per-address limit counts the real client over IPv4, forged `X-Forwarded-For` has no effect | Measured 2026-12-10, see `docs/platform/TRUST_PROXY_HOPS.md`: value 1 was wrong (rotating proxy addresses); value 2 is correct for IPv4; forged header ignored; the API has no AAAA record, so no native IPv6 client reaches it (an earlier IPv6 finding was a measurement error) | DONE (set to 2); IPv6 /64 grouping added as a preventive change | Re-measure if an AAAA record is ever added |
| G6-5 | Record Railway log retention; decide drain | D-21 | L | D-21 | Recorded | none | BLOCKED – ACCESS | Read plan details |
| G6-6 | Name incident roles and test the contact route | D-19 | M | D-19 | Table filled; contact drill done | none | BLOCKED – OWNER | Decide D-19 |
| G6-7 | Confirm Phase 4 gates remain off in the deployed environment | G4-1b | H | — | `CORRECTIONS_FINANCIAL_APPLY_ENABLED` UNSET; transfers disabled | UNSET today (no deployment) | EVIDENCE NEEDED | Re-check after deploy |

### G7 — End-to-end first-hostel pilot testing
| ID | Description | Depends on | Risk | Owner approval | Acceptance criteria | Verification evidence | Status | Next action |
|---|---|---|---|---|---|---|---|---|
| G7-1 | Re-run the browser E2E on current `main` against a disposable stack, **including W11 and W12** | — | M | scope: disposable DB, synthetic data | 28/28 pass, none skipped | readiness doc reports 26 passed, 2 skipped (not re-run) | READY (class B) | Needs your go-ahead to run |
| G7-2 | Add browser E2E to hosted CI (a CI change) | G7-1 | M | approval of a CI change | CI job passes on a PR | none | BLOCKED – OWNER | Decide whether to add |
| G7-3 | Resolve workflow gaps per D-02 (OTP, tenant accounts) | D-02 | H | D-02 | Scope slice or documented exclusion | none | BLOCKED – OWNER | Decide D-02 |
| G7-4 | Hostel-scale synthetic test (about 100 beds, concurrent staff) incl. concurrent bookings | — | M | scope confirmation | No duplicate allocation; PERF numbers recorded | none | READY (class B) | Needs scope confirmation |
| G7-5 | Trace and test how `OVERDUE` is set | — | M | — | Documented transition with a test | none | READY (class A/B) | Read code; add test if gap |
| G7-6 | Staging-style rehearsal on Railway with synthetic data | G4-4 | H | deploy authorization | Full workflow run | none | BLOCKED – DEPLOY | Wait |
| G7-7 | First-hostel dry run with real staff | G7-6, G0-1 | H | owner | Staff complete the 13 workflows | none | BLOCKED – DEPLOY | Wait |
| G7-8 | Check how 100 beds will be created (no bulk path) | D-03 | L | D-03 | Method agreed | none | READY (A) | Ask operator |

### G8 — Final go/no-go review
| ID | Description | Depends on | Risk | Owner approval | Acceptance criteria | Verification evidence | Status | Next action |
|---|---|---|---|---|---|---|---|---|
| G8-1 | Final review against every exit criterion in §4, then the owner's separate written deployment authorization | all gates | H | D-23 | Every criterion has linked evidence | none | BLOCKED – OWNER | Wait |
| G8-2 | Evidence bundle copied to durable storage | G8-1 | L | — | Hash manifest verified | prior bundle exists (`~/Documents/Nook-Backup-Audit/`) | READY | Repeat at G8 |

---

## 4. Phase 5 — Pilot exit criteria (all must have evidence)

| # | Criterion | Linked tasks | Evidence today |
|---|---|---|---|
| 1 | Required workflows pass end-to-end testing | G7-1, G7-3, G7-6, G7-7 | None current (local e2e reported earlier; not re-run) |
| 2 | No duplicate bed allocation possible under concurrency | G7-4 | Partial: 8-way race test in CI; no scale test; lock is application-level |
| 3 | Tenant isolation and permissions independently validated | G6-3 | None independent |
| 4 | Production database roles and grants verified | G2-1, G2-2, G2-5 | None |
| 5 | Migration procedure and abort criteria documented | G1-6, G2-4 | None |
| 6 | Pre-migration backup verified | G3-7 | None |
| 7 | Real backup restore drill passed | G3-8 | None |
| 8 | Encryption-key recovery demonstrated with approved custodians | G3-2, G3-9 | None |
| 9 | API health and DB-health endpoints return valid JSON | G4-5 | None (`api.trynook.in` serves HTML) |
| 10 | Domain routing verified | G5-1, G5-3 | None |
| 11 | Cookie, CORS, CSRF and proxy behavior tested on the real hostnames | G5-5, G6-4 | None |
| 12 | Error alerting works | G6-1, G6-2 | None |
| 13 | Incident-response roles named | G6-6 | None |
| 14 | Owner risk acceptance signed | G0-1 | None |
| 15 | Owner separately authorizes deployment | G8-1 | None |

---

## 5. Dependency overview (critical path)
Decisions D-13, D-14, D-16 → roles/grants and migration rehearsal (local, synthetic) → key custody rehearsal (local) → Railway evidence and backup path → [deployment authorization] → roles → pre-migration backup → migrations → API deploy → domain cut-over → live checks → drill with real backup → dry run → final review.
Items that can proceed **before** any deployment authorization: all G0 decisions, class-A drafts (after D-22 for committing), class-B local work once its scope is confirmed, G3-1 and G5-1 (read-only dashboard evidence).

## 6. Rules in force for every task
No deployment, production migration, DNS/Vercel/Railway change, AWS provisioning, secret creation, gateway enablement, or enabling of gated features without explicit authorization for that step. No signing or editing of the risk acceptance. No `git add .`/`-A`; no destructive Git operations. Every status change needs linked evidence.
