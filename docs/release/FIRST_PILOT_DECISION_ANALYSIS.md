# First pilot — decision analysis (all 23 owner decisions)

Prepared 2026-11-13 (~15:40–16:20 UTC) from `main` at `caf57fcb54209a99674e4c362d00a6444506ba8f`. **Analysis only. No decision here is made, and no approval is given or implied.** "Recommendation" means what the evidence supports, or "none" where it is the owner's call. Nook is **not pilot-ready**.

## Evidence sources and limitations
- Companion files: `FIRST_PILOT_OWNER_DECISIONS.md` (the 23 questions, source of the quoted wording), `FIRST_PILOT_EXECUTION_PLAN.md`, `FIRST_PILOT_WORKFLOW_ASSESSMENT.md`, `POST_MERGE_PRODUCTION_READINESS_AUDIT.md`.
- Business rules were checked against `docs/nook-phase-3/PHASE_3_SCOPE_REGISTER.md`, `TASK_4F_FINANCE_PLAN.md`, `TASK_4F1_BASELINE_AND_CORRECTNESS_PLAN.md`, `TASK_4F3_INVOICE_SCHEDULER_PLAN.md`, `docs/ops/INVOICE_SCHEDULER.md`, and the code (`apps/api/src/{booking,finance,checkin,auth}`).
- No test was run in this task. Test evidence cited is from CI (green on the merge commit) or from repository documents.
- The numbering `D-01…D-23` is the first-pilot list. It is **not** the Phase 4 list `D1–D8` in `docs/phase-4/OWNER_DECISIONS_REQUIRED.md` (transfers, assignment adoption, etc.). Do not mix them.
- **D-13 and D-14:** a search of every tracked and untracked document found no definition of these numbers except in `FIRST_PILOT_OWNER_DECISIONS.md`. Their meaning below is therefore exactly what that document says (D-13 production roles and grants; D-14 migration runbook G-16), grounded in the repository evidence cited.
- Blocking classes used per decision: **Local dev** (code/tests on a disposable database), **Infra prep** (read-only evidence or non-production setup that needs access), **Prod deploy** (any production change). "Approval" means explicit owner approval.

---

## 1. Pilot scope under evaluation: the staff-operated model
Proposed scope (not approved): only `OWNER` and `PROPERTY_MANAGER` sign in; residents are records; staff create bookings and allocate beds; payments are recorded manually; no resident portal. This matches what is built (see assessment). It does **not** include phone OTP or tenant accounts, which are out of scope in `MILESTONE_0_SCOPE.md:19`, `PHASE_3_SCOPE_REGISTER.md:18` and `STAFF_ROLE_AND_MEMBERSHIP_CONTRACT.md:314`.

### 1.1 Existing business rules checked against the implementation
| Rule (as you listed) | Documented source | Implementation | Status |
|---|---|---|---|
| Instant booking and atomic bed availability validation | Phase 3 scope; `booking.service.ts:36–41` | Staff-created booking in one transaction: org gate, `SELECT … FOR UPDATE` on the bed, overlap check; race test in CI | **Matches** (staff-initiated, not tenant-initiated) |
| Immediate booking confirmation, payment afterward | `BookingStatus` is `CONFIRMED`/`CANCELLED` only; payments are separate records | No pending or payment-gated state | **Matches** |
| Monthly pricing | Scope register 3.6: "amount is a snapshot of the booking's monthly price" | Invoice amount = `booking.monthlyPrice`; manual amount override not found in code | **Matches** |
| Full first-month rent regardless of move-in date | Scope register 3.6; `TASK_4F_FINANCE_PLAN.md:84` | No proration; tests cover late move-in | **Matches** |
| Full final-month rent regardless of checkout date | Same | Tests cover mid-month checkout | **Matches** |
| First invoice generated after the 5th is due immediately | `TASK_4F_FINANCE_PLAN.md` §4.1 option B; `INVOICE_SCHEDULER.md:20` | Due date = later of the 5th and the IST issue date, fixed at issue (`finance.util.ts:125–131`); unit tests "due date is the later of the 5th and the issue date" | **Matches** |
| Owner-reviewed overdue payments | `TASK_4F_FINANCE_PLAN.md:91`: "overdue derived, no side effects" | `OVERDUE` is **derived at read time** (`finance.service.ts:158–175`: `storedStatus` vs computed `status`); no automatic action; the owner's "review" is the Outstanding view. No review workflow states exist | **Matches** (no review workflow beyond viewing) |
| Future-dated bookings subject to date-overlap availability | Booking tests; half-open IST ranges | Overlap rejected; 8-way race gives one winner | **Matches** |
| **Owner approval for extensions beyond the booking end date** | `PHASE_3_SCOPE_REGISTER.md:135` (approved 2026-11-02): "OWNER and PROPERTY_MANAGER may both approve"; `TASK_4F1…:411` raised the question and recommended both roles | `EXTENSION_APPROVER_ROLES = ['OWNER','PROPERTY_MANAGER']` (`booking.extension.ts`) | **Needs your decision (D-05).** The implemented behavior was approved 2026-11-02, but your rule as worded says "Owner approval". No code was changed |

### 1.2 Workflow evaluation for the staff-operated pilot
Proposed acceptance criteria are **proposals for owner review**, not agreed criteria. "Failure cases" lists those with test evidence today.

| # | Workflow | Existing implementation | Missing behavior | Test coverage | Failure cases evidenced | Proposed pilot acceptance |
|---|---|---|---|---|---|---|
| 1 | Hostel setup | Properties, floors, rooms, beds, archive, summary (`inventory.controller.ts`) | No API/UI for organization creation (ops CLI only); no bulk bed creation | `inventory.integration` (9, CI); browser W01, W10 (local) | Duplicate active bed label blocked by unique index | Operator creates the organization and hostel per a written procedure and the structure is visible to the owner on the real stack |
| 2 | Room and bed configuration | Create/update/archive rooms and beds | Bulk path for about 100 beds | As above | As above | About 100 beds exist with correct labels and none are duplicated |
| 3 | Resident registration by staff | `POST /residents`, enquiry conversion | Phone not verified (not needed under staff model) | `resident-enquiry.integration` (21, CI); W02, W10 | Validation errors; foreign-organization ids return 404 | Staff register a resident and see them only in their organization |
| 4 | Booking creation by staff | `POST /bookings`, availability search | — | `booking.integration` (35, CI); W03 | Overlap rejected | Staff book an available bed instantly and a conflicting booking is refused |
| 5 | Atomic bed allocation | Row lock + overlap check + org gate | No DB-level exclusion on bookings; no hostel-scale test | 8-way race test (:256) and extension-vs-booking race (:395) in CI | One winner under race | 0 overlapping bookings after a concurrent run at hostel scale (new test needed) |
| 6 | Check-in and check-out | Admissions, check-ins, check-out, occupancy | — | `checkin.integration` (24), `lifecycle.integration` (18); W04, W08 | State-order and overlap rules | A resident is checked in and out and occupancy updates correctly |
| 7 | Extension and overstay approval | `POST /bookings/:id/extend` (reason required); overstay flagged; overstay days unbilled unless extended | Role rule (D-05); no separate overstay step | Extension tests (:353, :395); unit overstay rules | Overlap blocks extension | An extension is approved by the agreed role, with reason and audit event |
| 8 | Monthly invoicing | Generate-monthly endpoint; scheduler job exists | Scheduler not operational (no cron service) | `finance.integration` (119) and `invoice-scheduler.integration` (12), CI; W11 skipped in the reported run | Existing invoice not duplicated | A month's invoices are generated and issued with the agreed due-date rule |
| 9 | Manual payment recording | Payments (`CASH`, `UPI`, `BANK_TRANSFER`), reversal, adjustments, voids, receipts, reports | No bank/UPI reconciliation tool | Finance integration; W05; W12 skipped in the reported run | Overpayment rejected; reversal preserves history | A payment is recorded, receipted, and reversible with history |
| 10 | Overdue payment tracking | Derived `OVERDUE`, days overdue, Outstanding view | No follow-up workflow (out of scope by design) | Finance integration; W05 dues | No auto-cancel | The owner can list overdue invoices and days overdue |
| 11 | Owner/manager permissions | Default-deny layer; owner-only financial corrections | Production grants unverified | `permission-layer` test (CI quality); A02 | Unknown roles refused | Each role sees and does only what the matrix allows, verified on the real stack |
| 12 | Tenant (organization) isolation | Org scoping, composite keys | Independent validation | Cross-organization cases in booking/check-in/finance/corrections integration (CI); A02 | Foreign ids → 404, no list leakage | A second organization sees nothing of the first, validated independently |
| 13 | Occupancy and financial dashboard | Occupancy, inventory summary, Finance dashboard, Outstanding, monthly reports | Home page shows labeled demo data | R01 route sweep (local) | — | Real occupancy and pending-payment figures match the data entered |

**No workflow is marked complete.** Missing tests: hostel-scale concurrency; browser E2E on the current `main` (including W11/W12) and in hosted CI; independent isolation validation; anything on a live stack.

---

## 2. Decision-by-decision analysis

### D-01 — Sign the pilot risk acceptance
- **Question:** Sign the pilot risk acceptance (§3 rows, §4 expiry, §5 name/date/signature, personally).
- **Why it matters:** It is the owner's formal acceptance of six named risks (unverified backups, unmeasured RTO, single operator, no second failure domain, untested migration recovery, unverified production grants). Exit criterion 14 requires it.
- **Current state:** Unsigned draft, 0 boxes ticked, untracked, SHA-256 `0a25bf18…`. It says it authorizes no merge, deployment or production activity.
- **Options:** (a) Sign as written. Consequence: you accept those six risks for the initial pilot only; it expires at your set date, on a data-loss incident, on scope widening or on enabling Phase 4 features. (b) Amend the conditions, then sign. (c) Decline: the pilot cannot proceed.
- **Recommendation:** None; the signature must be yours. Evidence-based note: the row "Confirm merge to `main` does not trigger production deployment" is moot for the merge (done) but the document's deployment-verification rule still applies to any future deployment; it cannot honestly read "Confirmed" until the Vercel and Railway settings are read.
- **Depends on:** D-03 (scope limits), D-15, D-16, D-19 (it asks about recovery contact).
- **Blocks:** Prod deploy only. **Approval:** Yes, personal signature.

### D-02 — Pilot operating model
- **Question:** Staff-operated, or tenant self-service with phone OTP and tenant accounts?
- **Why it matters:** It decides whether any new build is needed before a pilot.
- **Current behavior:** Staff-operated is what is built. No OTP, no resident accounts, no self-registration route.
- **Options:** (A) Staff-operated: no new build; phone stays an unverified field. (B) Tenant self-service: new scope (OTP provider and credentials, resident principal tied to one resident record, notification channel, new security review). Both contradict nothing in the business rules; B contradicts current scope documents.
- **Recommendation:** **A**, supported by the implementation and by three scope documents that exclude OTP and resident accounts.
- **Depends on:** None. **Blocks:** Local dev (G7-3 only). **Approval:** Yes (scope).

### D-03 — Pilot limits
- **Question:** Name the hostel, maximum beds (about 100), staff user count, start date, day-one data.
- **Why it matters:** Sizes the scale test, feeds the risk acceptance, defines the blast radius.
- **Current behavior:** No limit exists in code. No bulk bed creation: about 100 beds means about 100 manual creations.
- **Options:** Fix limits in writing; or leave open (not recommended for a risk acceptance).
- **Recommendation:** Fix them. Ask the operator how beds will be created.
- **Depends on:** None. **Blocks:** Local dev (scale test sizing); informs D-01. **Approval:** Yes.

### D-04 — Payments
- **Question:** Manual recording only, or an online gateway?
- **Why it matters:** A gateway adds credentials, webhooks and reconciliation, and a new security surface.
- **Current behavior:** Manual only: `CASH`, `UPI`, `BANK_TRANSFER`; no gateway code; no stored payment credentials.
- **Options:** (A) Manual: nothing to build. (B) Gateway: new scope, key management, new tests.
- **Recommendation:** **A** (scope register 3.6 approved these three methods).
- **Depends on:** None. **Blocks:** None for A. **Approval:** Yes (confirmation).

### D-05 — Overstay approval meaning (and who approves extensions)
- **Question (original):** Is approving a booking extension the overstay approval, or is a separate approval required?
- **Added by this analysis:** Your rule says "Owner approval for extensions beyond the booking end date", but the implementation lets both `OWNER` and `PROPERTY_MANAGER` approve (approved 2026-11-02, `PHASE_3_SCOPE_REGISTER.md:135`).
- **Why it matters:** It changes who may extend stays and therefore who may un-block overstay billing ("overstay days are never billed unless an extension is approved", `checkin.rules.ts:15`).
- **Options:** (a) Keep both roles (current; approved earlier). (b) Owner-only: needs a code and permission-test change, and the manager could no longer extend. (c) Manager requests, owner approves: a new two-step workflow.
- **Recommendation:** **None.** The evidence shows two owner statements that differ; only you can say which governs. No change was made.
- **Depends on:** D-02. **Blocks:** Local dev only if (b) or (c) is chosen. **Approval:** Yes.

### D-06 — "Reconciliation" for the pilot
- **Question:** Reports checked by hand, or a bank/UPI statement import?
- **Current behavior:** Monthly reports, outstanding views, receipts. No import.
- **Options:** (A) Manual; (B) new import tool (new scope).
- **Recommendation:** **A**, with a written monthly checklist.
- **Depends on:** None. **Blocks:** None for A. **Approval:** Yes.

### D-07 — Monthly invoicing mode
- **Question:** Manual, or scheduled?
- **Current behavior:** Generation endpoint works (drafts by default; issuing is separate). The scheduled job exists but no cron service is deployed and `BILLING_SCHEDULER_ENABLED` must stay unset until you approve each step (`INVOICE_SCHEDULER.md`).
- **Options:** (A) Manual by staff each month: simple; relies on a person. (B) Scheduler: automatic, needs a cron service, approvals and a first dry run.
- **Recommendation:** **A** for the first pilot.
- **Depends on:** D-12. **Blocks:** Prod deploy only for B. **Approval:** Yes.

### D-08 — KYC and identity documents
- **Question:** Paper outside Nook, or upload and verification?
- **Current behavior:** Verification status shown read-only; no storage or upload.
- **Options:** (A) Paper; (B) build upload with a storage, access and retention policy.
- **Recommendation:** **A**; seek advice on personal-data obligations either way.
- **Blocks:** None for A. **Approval:** Yes.

### D-09 — Web hostname and origin
- **Question:** Which hostname serves the Nook web app: `trynook.in`, `app.trynook.in`, or another?
- **Why it matters:** `WEB_ORIGIN` accepts exactly one origin; cookies are host-only on the API host and `SameSite=Strict`, which works because web and API share the registrable domain (`WEB_API_TOPOLOGY.md` §1–3).
- **Current state (verified today):** `trynook.in` 308-redirects to `www.trynook.in`, the separate countdown site; `app.trynook.in` and `api.trynook.in` are both routed to placeholder pages by the `trynook` repo's `vercel.json`.
- **Options:** (a) `trynook.in`: matches the doc, but displaces the live countdown site. (b) `app.trynook.in`: leaves the countdown undisturbed; needs the placeholder route for that host removed in the `trynook` repo and the domain assigned to a new Vercel project. (c) `www`: displaces the countdown.
- **Recommendation:** The evidence leans to **(b)**, because it disturbs the live site least. This is a lean, not a decision; the choice is a product/branding call.
- **Depends on:** D-11. **Blocks:** Infra prep and Prod deploy; not local dev. **Approval:** Yes.

### D-10 — `api.trynook.in` cut-over
- **Question:** Approve moving the `api` record from the Vercel placeholder to Railway?
- **Current state:** The host serves a static page from the `trynook` project; DNS is on Vercel nameservers with a wildcard; the TLS certificate is `*.trynook.in`.
- **Options:** (a) Explicit `api` CNAME in Vercel DNS to Railway, plus removing the domain from the `trynook` project and its `vercel.json` host route. (b) Move DNS elsewhere (larger change). (c) Use the default Railway host: rejected by the topology doc (cross-site cookies are dropped).
- **Recommendation:** Approve **only a written, reviewed procedure** (G1-8), executed after the API is healthy on Railway, with before/after hashes of the other hosts.
- **Depends on:** D-11, D-12. **Blocks:** Prod deploy. **Approval:** Yes (plus deployment authorization).

### D-11 — Vercel access and `nookcd` identity
- **Question:** Authorize read access (or supply settings), and say whether `nookcd` is private, renamed, or is `trynook`.
- **Current state:** Vercel API returns 403; `nookcd` is not visible to this GitHub login; `trynook` matches the live site byte for byte and has a Vercel project.
- **Options:** Authorize via the approval link or `vercel login`; or read Settings → Git and Domains yourself.
- **Recommendation:** Do it before any deployment decision; read-only suffices.
- **Blocks:** Infra prep. **Approval:** Yes (access).

### D-12 — Railway deployment shape
- **Question:** Repo and branch for `@nook/api`? Auto-deploy off? Keep or remove `@nook/web`?
- **Current state:** Two application services with no instances and no variables; Node `>=24.22.1 <25`; build `tsc`, start `node dist/main.js`; healthcheck path `/api/v1/health`. `@nook/web` is a static Vite app destined for Vercel.
- **Options:** Connect with auto-deploy off and deploy manually on authorization; or connect with auto-deploy (not recommended).
- **Recommendation:** Auto-deploy **off**; remove or leave `@nook/web` unused; do nothing until authorized.
- **Blocks:** Infra prep; Prod deploy. **Approval:** Yes.

### D-13 — Production roles and grants
- **Exact original meaning:** "Approve writing and reviewing a roles-and-grants procedure (migrator, runtime, read-only backup roles); decide who holds each credential."
- **Why it matters:** The immutability of finance and audit records partly depends on privileges: the runtime role must have no DELETE anywhere and no UPDATE on `audit_events` and `invoice_voids` (`BACKUP_RESTORE.md` §6.3 step 4). A restore also needs these roles to exist.
- **Current state:** The production database has only its default superuser. The grants setup exists **only inside test harness code**: `scripts/ci/integration.js` (database owner = migrator; `REVOKE` from `PUBLIC`; runtime gets `CONNECT` and schema `USAGE`; per-table privileges; sequences: none) and `scripts/qa/phase4-disposable.mjs`. The `BACKUP_RESTORE.md` text calls the production grants script "not yet written (P1 #5)". `restore-acl-verification.sql` (untracked) checks a database against the CI matrix and was validated locally on 2026-11-13 (31 of 31 injected deviations detected; not run on a hosted platform).
- **Options:** (a) Write a production procedure derived from the CI harness, review it, rehearse it on a disposable database and verify with the ACL script. (b) Apply grants ad hoc on deployment day: **not recommended**.
- **Credential holders (to name):** migrator (owner/operator only, never in the app environment); runtime (Railway API variable); read-only backup role (backup job).
- **Recommendation:** **(a)**; supported by the audit finding that no procedure exists.
- **Depends on:** D-16 (custody), D-12. **Blocks:** Local dev: no (rehearsal can start after design approval). Prod deploy: yes. **Approval:** Yes.

### D-14 — Migration runbook (G-16)
- **Exact original meaning:** "Approve writing the migration command, verification queries and abort criteria; confirm a verified pre-migration backup is mandatory (you already decided it is)."
- **Why it matters:** There is no down-migration. A failed `prisma migrate deploy` can leave partial DDL and a P3009 lock; recovery is forward repair or restore. 24 migrations are in the repo (18 earlier plus 6 additive Phase 4 ones).
- **Current state:** The deployment runbook is "not documented in the repository" (launch roadmap G-16, P0, open, per `PRE_MIGRATION_BACKUP_CHECKLIST.md`, a local untracked file). CI has offline migration-ledger tests (`scripts/ci/g6b-*.js`); CI applies the chain to a fresh PostgreSQL 17 and passes.
- **Options:** (a) Write the runbook, rehearse success **and** injected failure on a disposable database (local, synthetic), then approve it. (b) Run migrations without a rehearsed abort path: not recommended.
- **Recommendation:** **(a)**.
- **Depends on:** D-13, D-15, D-16. **Blocks:** Prod deploy; local rehearsal is allowed once the scope is confirmed. **Approval:** Yes.

### D-15 — Backup path
- **Question:** Capture Railway Volume/Backups evidence; confirm AWS account, region and S3; confirm GitHub Actions scheduling and where the workflow lives.
- **Current state:** The Railway database is a custom-image service; backup capability is unknown. S3 is not provisioned. The workflow must live in a repository while the script is "outside the repo", so a separate private ops repo or a decision to place it in the main repo is needed.
- **Recommendation:** Capture the dashboard evidence first; decide the repo question; approve each AWS resource separately.
- **Depends on:** D-16. **Blocks:** Infra prep; Prod deploy. **Approval:** Yes.

### D-16 — Encryption-key custody
- **Question:** Name R1 (owner), R2 (offline recovery holder with a second person), optionally R3 (deputy); locations; hardware token; rotation.
- **Why it matters:** Losing every key makes every backup unreadable. This already happened in the synthetic lab.
- **Current state:** Design proposed (recipient-based encryption, public keys only on the producer, independent offline recovery key). No custodians named; no deputy exists.
- **Recommendation:** Approve the proposed design or amend it; without a second custodian the "no single operator" requirement is not met.
- **Depends on:** None. **Blocks:** Local dev (custody rehearsal); Prod deploy. **Approval:** Yes.

### D-17 — Retention and legal retention
- **Question:** Confirm 14/8/12 backup retention, pre-migration retention (180 days proposed), key retention, and the accountant's period for finance records.
- **Current state:** 14/8/12 and RPO 24 h are approved as planning targets; RTO 4 h is provisional and unmeasured; legal retention is not confirmed.
- **Recommendation:** Have the accountant confirm; keep keys longer than the longest-retained backup plus a margin.
- **Blocks:** Prod deploy. **Approval:** Yes.

### D-18 — Error alerting
- **Question:** Approve Sentry (region, recipients, backup person) and decide whether an uptime monitor is needed.
- **Current state:** Sentry code exists and stays off until `SENTRY_DSN` is set; no alert can fire today; Railway is not known to alert on log content (`OBSERVABILITY.md` §4, §6–7).
- **Recommendation:** Approve both; "errors are found by looking, which is not enough for launch" (`OBSERVABILITY.md` §4).
- **Blocks:** Prod deploy. **Approval:** Yes.

### D-19 — Incident-response roles
- **Question:** Name each role in `BACKUP_RESTORE.md` §7.
- **Current state:** Table blank (owner/decision maker, operator, second operator, developer on call, communicator).
- **Options:** Name people; or state that one person holds several roles and accept the risk in D-01.
- **Recommendation:** Name them before the pilot; the risk acceptance asks for a recovery contact.
- **Blocks:** Prod deploy. **Approval:** Yes.

### D-20 — Independent validation
- **Question:** Who validates tenant isolation and authorization independently, and how deeply?
- **Current state:** Own tests only (CI plus documented local runs); no independent reviewer.
- **Recommendation:** Name a reviewer and scope (for example an independent review of the permission layer and cross-organization queries).
- **Blocks:** Prod deploy (exit criterion 3). **Approval:** Yes.

### D-21 — Log retention
- **Question:** Record what the Railway plan keeps; decide whether a log drain is needed.
- **Current state:** Unknown ("short" per `OBSERVABILITY.md` §4).
- **Recommendation:** Record it first; decide later.
- **Blocks:** Infra prep. **Approval:** Yes.

### D-22 — Adding planning documents to the repository
- **Question:** Approve a PR adding the untracked release documents and these planning files.
- **Evidence (scan of the four planning/audit files):** no secrets. They do contain: a local absolute path, a Vercel team id, Railway project/deployment ids, and references to local folders (`~/Documents/Nook-Backup-Audit/`). Several reference untracked documents (the unsigned risk acceptance, the pre-migration checklist, the ACL verification files, the key-custody design) that would dangle if only the planning files were committed.
- **Options and recommended list:** see §5.
- **Blocks:** None technically. **Approval:** Yes.

### D-23 — Final deployment authorization
- **Question:** The form of the separate deployment authorization and who gives it.
- **Recommendation:** A written, per-step authorization naming exactly what may change (which service, which variables, which DNS record), given only after the final review (G8) and after D-01 is signed.
- **Blocks:** Prod deploy. **Approval:** Yes.

---

## 3. Decision priority (what unlocks work soonest)
1. **D-02, D-05, D-03** (scope), **D-13, D-14, D-16** (rehearsals can start locally once confirmed).
2. **D-09, D-10, D-11, D-12** (hosting) before any infrastructure preparation.
3. **D-01, D-19, D-23** (formal gates) before any deployment.

## 4. Safe implementation work, by class
| Class | Tasks | State |
|---|---|---|
| **A. Documentation-only** | This analysis (done). Drafts for: migration runbook (G1-6), first-organization and first-user provisioning procedure (G1-7), `api.trynook.in` cut-over procedure (G1-8), incident-response runbook (G1-9), doc-drift corrections (G1-5) | Only this analysis was written. Others wait for the decision they depend on |
| **B. Local code or tests on synthetic data** | B1 re-run browser E2E on a disposable stack with W11 and W12 enabled (no code change; criterion: no scenario skipped or failing). B2 a hostel-scale concurrent-booking test (about 100 beds; criterion: zero overlapping bookings). B3 roles-and-grants rehearsal and ACL verification on a disposable database (after D-13). B4 migration success and P3009 failure rehearsal (after D-14 scope confirmation). B5 key-custody rehearsal (after D-16). B6 an owner-only extension option (only if D-05 chooses it) | **None begun.** Each needs its scope confirmed first; none is a required change today |
| **C. Owner approval** | All 23 decisions; any CI change (adding browser E2E to hosted CI) | Open |
| **D. Infrastructure access** | Railway backup evidence; Vercel settings; Sentry; Railway service settings; log retention | Blocked on access |
| **E. Production-only** | Roles in the Railway database, migrations, API deployment, DNS cut-over, live cookie/CORS/proxy checks, real-backup drill | Blocked until deployment authorization |

## 5. Database and recovery preparation (review)
- **Schema:** about 30 models (organizations, users, memberships, sessions, audit events, inventory, residents, enquiries, bookings, admissions, check-ins/outs, invoices, payments, reversals, adjustments, voids, idempotency keys, login throttles, plus Phase 4 corrections and transfers tables). **24 migrations**; the six Phase 4 migrations are additive and have no destructive statements.
- **Roles and grants:** see D-13. No production roles exist.
- **Migration failure:** see D-14 (P3009, no down-migration).
- **Backup and restore:** procedures exist on paper; no production backup, no Railway evidence, no real-backup drill. Synthetic lab results exist outside the repo.
- **Key custody:** see D-16.
- **First-user provisioning:** `scripts/ops/provision-user.ts` creates a user (and optionally the organization with `--create-org`), requires `--confirm-target host:port/db`, generates a random temporary password shown once, and refuses an existing e-mail (`reset-password.ts` exists). A forced password change is covered by browser scenario A04. **Gap:** the production database is reachable only on Railway's private network; the route by which an operator runs this script (in-project job, Railway shell, or another path) is undecided and undocumented.
- **Missing procedures (to write):** roles/grants, migration runbook, first-organization/first-user procedure, `api.trynook.in` cut-over, incident response, restore-operator runbook.
- **Proposed local synthetic rehearsals (none run yet):** (1) role setup plus ACL verification; (2) migration success and injected-failure recovery; (3) first-user provisioning with forced password change; (4) backup, custody and restore of an encrypted artifact; (5) restore drill with `--with-acl`.
- **Not done and not assumed:** no production connection, role creation, key generation, AWS provisioning or Railway backup assumption.

## 6. Proposed PR (not created; nothing staged, committed or pushed)
**Purpose:** add planning and release-readiness documents to source control. **Staging method:** each file added by explicit path; never `git add .` or `-A`.

| File | Proposal | Needed edits before inclusion |
|---|---|---|
| `docs/release/FIRST_PILOT_EXECUTION_PLAN.md` | **Include** | Replace Railway deployment id and `~/Documents/Nook-Backup-Audit/` references with neutral wording; remove or generalize references to untracked files |
| `docs/release/FIRST_PILOT_WORKFLOW_ASSESSMENT.md` | **Include** | None found (no secrets, no local paths) |
| `docs/release/FIRST_PILOT_OWNER_DECISIONS.md` | **Include** | Neutralize `Nook-Backup-Audit/…` and the key-custody design path |
| `docs/release/FIRST_PILOT_DECISION_ANALYSIS.md` | **Include** | None found; re-check after owner decisions |
| `docs/release/POST_MERGE_PRODUCTION_READINESS_AUDIT.md` | **Include, after redaction** | Remove the local absolute path, Vercel team id and Railway project name/ids; these identify infrastructure and are unnecessary in source control |
| `docs/release/PILOT_RISK_ACCEPTANCE.md` | **Exclude** | Unsigned draft; commit only after you sign it, by your choice |
| `PRE_MIGRATION_BACKUP_CHECKLIST.md`, `BACKUP_RESTORE_OPERATOR_CHECKLIST.md`, `OWNER_DECISION_PACK_BACKUP_AND_PERMISSIONS.md`, `restore-acl-verification.sql`, `restore-acl-verification.validate.sh`, `restore-acl-verification.validation-2026-11-13.txt` | **Not proposed yet** | Candidates (the audit and plan refer to them) but **not reviewed in this task** for host-specific data or credentials; decide after a review |
| Anything in `docs/ui-readiness/evidence/**`, lab results, key-custody design, backup artifacts, `.env`, scratchpad files | **Exclude** | Private evidence or temporary lab material; not for source control |

Branch/PR mechanics (for later, on approval): create a documentation branch from `main`; add the listed files individually; open a PR; CI runs; owner approves the merge. Nothing is deployable from documents, and none of this triggers a deployment.

## 7. Unresolved owner questions (exact)
1. D-05: Should extensions beyond the end date need **OWNER** approval only, or may a property manager approve them as the 2026-11-02 approval says?
2. D-02: Is the first pilot staff-operated (no OTP, no resident accounts)?
3. D-09: Which hostname serves the Nook web app (`trynook.in`, `app.trynook.in`, other)?
4. D-11: Will you authorize Vercel read access, and what is `nookcd`?
5. D-13/D-14/D-16: Do you approve writing and rehearsing the roles-and-grants procedure, the migration runbook, and the key-custody design (who are R1, R2, R3)?
6. D-19: Who fills the incident roles?
7. D-22: May a PR add the files marked "Include" above, after the listed edits?
8. D-01 and D-23: when you are ready, the signature and the separate deployment authorization.

## 8. What was not done
No code change, test run, commit, staging, push or deletion. No production, Railway, Vercel, DNS, AWS or environment change. No secrets read or printed. The unsigned risk acceptance was not edited, signed or relied on.
