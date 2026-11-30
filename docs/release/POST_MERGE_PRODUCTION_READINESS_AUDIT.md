# Post-merge production readiness audit — Nook (no deployment)

Audit time: 2026-11-13 ~14:03–14:10 UTC. Auditor: Claude Code, **read-only**. Scope: audit and planning only.

**Verdict: NO-GO for any production deployment or pilot launch.** CI passing is a necessary condition, not a sufficient one. This document grants no approval, edits no approval document, and implies no owner sign-off.

## Evidence conventions
- **VERIFIED** = observed directly in this audit (command, API response, file content) at the time stated.
- **DOC** = stated in a repository document that this audit read but did not re-test.
- **UNVERIFIED** = no evidence available, or access was denied.
- Nothing was deployed, migrated, written to a database, changed in DNS/Vercel/Railway, or committed. No secret value was read or printed.

## Limitations
- Vercel dashboard/API access was **HTTP 403** (team `team_29KGJPXDxtahyPdnQRi2n6oS`). No Vercel project setting was read.
- Railway was inspected through the CLI read-only (project listing, deployment lists, variable **names/classification only**).
- No application test was run in this audit. Test results cited come from CI or from repository documents.
- Several release documents exist only in the local working tree (untracked) and are **not in `main` or on GitHub** (see §2).

---

## 1. Executive summary
- Code is merged: PR #2 → `main` at `caf57fcb54209a99674e4c362d00a6444506ba8f`; post-merge CI `quality` and `full-integration` both succeeded (VERIFIED).
- **Nothing is deployed.** Railway has a PostgreSQL 17.10 service, empty and with no application tables, and two application services with no deployments (VERIFIED).
- **`api.trynook.in` points at Vercel, not Railway.** It serves a static "Nook API — Coming soon" page that is byte-identical to `ecosystem/api/index.html` in the **separate** repo `AtharvaVavhal/trynook` (VERIFIED). The Nook API topology document expects it on Railway.
- `www.trynook.in` is served from the same `trynook` repo (byte-identical `index.html`, VERIFIED). **Merging PR #2 into `Nook-platform` has no verified path to alter these sites.** No Vercel check, status or comment exists on the Nook-platform merge commit or PR (VERIFIED, supportive only; Vercel project settings for Nook-platform were not readable).
- Backup and restore are **not established**: no production backup, no off-site copy, no production restore drill, no key custody.
- The pilot risk acceptance is **unsigned** and untracked.
- No error alerting exists (Sentry not configured), no incident contacts are named, and the production database has no application roles.
- Deployment cannot start until the blockers in §4 are closed and the criteria in §9 are met.

---

## 2. Verified Git and CI state

| Item | Result | Evidence |
|---|---|---|
| Repository | `/Users/atharva/Downloads/nook-phase4-1`, branch `main` | `git rev-parse` |
| HEAD / local `main` / `origin/main` | all `caf57fcb54209a99674e4c362d00a6444506ba8f` | `git rev-parse` after fetch, VERIFIED |
| PR #2 | MERGED 2026-11-13 13:56:13 UTC, merge commit as above | `gh pr view 2` |
| Post-merge CI on `main` | `completed/success`; jobs `quality`: success, `full-integration`: success | `gh run view`, VERIFIED |
| Hosted CI coverage | `full` profile runs 13 integration files incl. `finance`, `invoice-scheduler`, `corrections` (these three were listed as "never run on the final tree" in `docs/release/PILOT_RELEASE_READINESS.md` §1; hosted CI now covers them) | `scripts/ci/test-files.json` |
| Feature branch | `feature/pilot-release-candidate` still `74d4ed2` | `git rev-parse` |
| Working tree | 0 tracked modifications, 0 staged, 1,003 untracked (+1 new report file created by this audit) | `git status` |
| Unsigned risk acceptance | SHA-256 `0a25bf18f1870ebeebdc35e1e00fe553e6dfe34286fac71f1a1117781c3ecf00`, untracked, status "DRAFT" | file read |
| Release docs **not in `main`** (local only) | `PILOT_RISK_ACCEPTANCE.md`, `PRE_MIGRATION_BACKUP_CHECKLIST.md`, `BACKUP_RESTORE_OPERATOR_CHECKLIST.md`, `OWNER_DECISION_PACK_BACKUP_AND_PERMISSIONS.md`, `restore-acl-verification.*` | `git status --short docs/release` |
| Tracked release docs | `docs/ops/{BACKUP_RESTORE,INVOICE_SCHEDULER,OBSERVABILITY,WEB_API_TOPOLOGY}.md`, `docs/release/{PILOT_RELEASE_READINESS,BACKUP_RESTORE_VERIFICATION_PROCEDURE}.md`, `scripts/ops/*` | `git ls-files` |

Note: CI green does **not** establish production readiness. CI ran on disposable PostgreSQL 17.10 with synthetic data.

---

## 3. Infrastructure topology

| Component | Intended platform | Verified current state | Evidence | Missing information | Required next action |
|---|---|---|---|---|---|
| Nook API (NestJS) | Railway, custom domain `api.trynook.in` | Service `@nook/api` exists in project `sunny-charisma`; **0 deployments**; **0 user-defined variables**; no source repo shown | `railway deployment list`; `railway variable list` (names only) — 2026-11-13 | Connected repo/branch, build/start commands, healthcheck, auto-deploy, Wait-for-CI (CLI cannot show for a service without instances) | Owner decides deployment sequence; set variables per `WEB_API_TOPOLOGY.md` §3 and `OBSERVABILITY.md` §3 |
| Primary database | Railway PostgreSQL | Service `Postgres`, image `postgres-ssl:17.10`, status SUCCESS, volume `postgres-volume` 5 GB at `/var/lib/postgresql/data`, **no application tables**, no migrations run, only the default superuser | `railway service status`; earlier read-only checks in this engagement | Railway backup/snapshot capability for this **custom-image** service; plan and retention | Capture dashboard evidence (Volume/Backups); do not assume managed-Postgres backups |
| Application roles | Migrator + runtime roles (`BACKUP_RESTORE.md` §6.3, §11) | None created in production | Earlier setup; docs say the roles-and-grants script is "not yet written" | Grants script; matrix check | Owner approves writing and reviewing the roles/grants procedure |
| Web app (Vite, `@nook/web`) | Vercel, `https://trynook.in` per `WEB_API_TOPOLOGY.md` §1 | **Not deployed.** `trynook.in` 308-redirects to `www.trynook.in`, which is the separate `trynook` countdown site | `curl -I`; byte-identical `index.html` vs repo `trynook` | Which host will serve the Nook app (docs say `trynook.in`; `app.trynook.in` is routed to a placeholder in `trynook/vercel.json`) | Owner decides the web host, then sets `WEB_ORIGIN` and `VITE_API_BASE` to match |
| `www.trynook.in` | Separate repo `AtharvaVavhal/trynook` | Served from Vercel; page byte-identical to `trynook/index.html`; repo has a Vercel commit status → Vercel project **`trynook`** in team `atharvavavhal-gmailcoms-projects` | `gh api` repo/commit status; HTTP 200 `server: Vercel`, 2026-11-13 14:04Z | Production-branch setting (only branch is `master`) | None for PR #2; list under "do not disturb" |
| `trynook.in` apex | Same | 308 → `www.trynook.in` | `curl -I` | — | — |
| **`api.trynook.in`** | **Railway** (`WEB_API_TOPOLOGY.md` §4) | **Vercel** placeholder: byte-identical to `trynook/ecosystem/api/index.html` (14,147 B); every path, including `/api/v1/health`, returns that HTML (`text/html`). `trynook/vercel.json` routes host `api.trynook.in` to it | Hash compare; `vercel.json` read | Who manages the Vercel domain assignment; whether the placeholder must stay until cutover | Owner decision: cut-over plan (see §7) |
| DNS | Records for `api` → Railway CNAME | **Nameservers are Vercel's** (`ns1/ns2.vercel-dns.com`); apex and `api` resolve to Vercel IPs; random non-existent subdomain also resolves (wildcard) and returns `DEPLOYMENT_NOT_FOUND`; TLS cert is `*.trynook.in` | `dig`, `curl`, `openssl` | Explicit record list in Vercel DNS | Any `api` change must be made in Vercel DNS (or the NS delegation changed): owner action |
| Mapping of the three hostnames to projects | — | `www` and `api` both served from the `trynook` repo/project (inferred from byte identity and `vercel.json`); apex redirects | As above | Direct confirmation from the Vercel dashboard | Owner authorizes Vercel access or reads **Domains** and **Git** settings |
| Vercel project for **Nook-platform** | None known | **No Vercel status/check/comment** on PR #2 or on the merge commit; 0 GitHub deployments; 0 visible webhooks | `gh api` | Whether any Vercel project is connected to `Nook-platform` (settings unreadable, 403) | Owner confirms in Vercel (Settings → Git) before any deploy |
| Repo `nookcd` | Described as the temporary frontend | **Not found** under this GitHub login (search empty; no org memberships). `trynook` fits the evidence instead | `gh search repos`, `gh repo list` | Whether `nookcd` is private, renamed, or another account | Owner names the exact repo |
| Off-site backup (AWS S3) | Planned | **Not provisioned**; no account/bucket/role touched or verified | Engagement record | Everything | Owner approvals (see §6) |
| Error monitoring (Sentry) | API-side, approved 2026-11-03 | Code implemented; **off until `SENTRY_DSN` is set**; `@nook/api` has no variables | `OBSERVABILITY.md` §7; Railway variable check | Sentry org/project, region, alert recipients | Operator steps in `OBSERVABILITY.md` §7 |
| `CORRECTIONS_FINANCIAL_APPLY_ENABLED` | Must stay off | **UNSET** on `@nook/api` | Railway variable classification | — | Keep unset |

---

## 4. Production blockers (Phase 3 items)

| # | Blocker | State | Evidence / reference | Specification exists? |
|---|---|---|---|---|
| 1 | **Unsigned risk acceptance** | OPEN | Draft, 0 ticks, blank signature; document itself says it authorizes no merge or deployment | Yes: `docs/release/PILOT_RISK_ACCEPTANCE.md` (local only) |
| 2 | **Railway API deployment** | NOT STARTED | `@nook/api`: 0 deployments, 0 variables | Yes: `WEB_API_TOPOLOGY.md` §3, §6; `OBSERVABILITY.md` §3–4 |
| 3 | **Database provisioning and migrations** | Database provisioned; **migrations not run** | Empty `Postgres`; 24 migrations in repo; no production roles; a failed migration leaves a P3009 lock and has no down-migration (DOC `PRE_MIGRATION_BACKUP_CHECKLIST.md`) | Partly: the migration **command, verification queries and abort criteria are "not documented in the repository" (launch roadmap G-16, P0, open)** per that checklist |
| 4 | **`api.trynook.in` DNS/routing** | MISROUTED (to a Vercel placeholder) | §3 | Yes (target) in `WEB_API_TOPOLOGY.md` §4; the **cut-over procedure is not written** |
| 5 | **Vercel project and branch mapping** | UNVERIFIED | 403 | No: owner decision needed on which project hosts the Nook web app |
| 6 | **Backup and restore readiness** | NOT ESTABLISHED | No production backup; no Railway backup evidence; no off-site copy; no production restore drill (`BACKUP_RESTORE.md` §10 exit criterion = drill 2) | Yes: `BACKUP_RESTORE.md`; RPO 24 h and 14/8/12 retention approved as **planning targets**; RTO 4 h provisional |
| 7 | **Encryption-key custody and recovery** | NOT ESTABLISHED | Synthetic-lab keys were lost with their container; no custody design approved; no deputy | Design proposed in `Nook-Backup-Audit/…/KEY_CUSTODY_DESIGN.md` (outside the repo); `BACKUP_RESTORE.md` §5 requires two custodians |
| 8 | **Security / authentication / tenant isolation / authorization** | Implemented and tested in CI and local runs; **not independently reviewed; not tested on a live deployment** | See §5 | Partly |
| 9 | **Payment integration** | **Not applicable as built:** the system records payments (`CASH`, `UPI`, `BANK_TRANSFER`); no payment-gateway code exists; no stored payment credentials | `prisma/schema.prisma` enum `PaymentMethod`; `git grep` for gateway SDKs: none | If online payments are intended, no specification exists: owner decision |
| 10 | **Monitoring, logging, incident response** | Logging implemented; **no alerting**; no incident contacts named | `OBSERVABILITY.md` §1, §6, §7; `BACKUP_RESTORE.md` §7 roles table is blank | Yes (procedures), but all operator steps are unchecked |

### Additional findings
- **A. Documentation drift.** `PILOT_RELEASE_READINESS.md` §1 still lists "release candidate is uncommitted" and the three financial suites as unrun: both are now resolved by the merge and hosted CI. Its verdict ("NOT READY") should be re-dated. `WEB_API_TOPOLOGY.md` assumes the web app lives on `trynook.in`, which currently hosts the separate countdown site. `BACKUP_RESTORE.md` §3.2 still describes a Railway Cron job and a TCP-proxy connection, which conflict with the owner's decisions (GitHub Actions, no public exposure).
- **B. `.env` item.** The readiness doc lists a root `.env` (scope check S1 failing 17/18, local only). A 346-byte `.env` exists in the working tree, is git-ignored, and was **not read**. Hosted CI's `verify:scope` step passes, so this does not block CI; whether the local check is still failing was not re-run.
- **C. Wildcard DNS.** Any subdomain of `trynook.in` resolves to Vercel today; an explicit `api` record is required for Railway.
- **D. Provisioning of the first users.** There is no public sign-up route; users are created by the operator CLI (`scripts/ops/provision-user.ts`), which needs database access. The first-user procedure for production is not documented here (UNVERIFIED).

---

## 5. Security posture: what is verified and what is not

| Area | Verified | Not verified |
|---|---|---|
| Sessions/auth | Server-side opaque sessions, scrypt password hashing, CSRF double-submit, `helmet`, persistent sign-in throttling in `login_throttles` (code read, `apps/api/src/app.setup.ts:49`, `auth/throttle.service.ts`) | Behavior behind Railway's real proxy (`TRUST_PROXY_HOPS=1` is "provisional", `WEB_API_TOPOLOGY.md` §5); cookie attributes on a live host |
| Tenant isolation | Composite-key migration (`20261101190000_tenant_composite_keys…`); DOC: 8/8 tenant tests, cross-tenant browser checks | Independent review; live test |
| Authorization | DOC: default-deny layer, 87 routes declared, unknown roles refused on all 80 protected routes, OWNER/PM baseline 259/259; hosted CI passed | Production role grants (`PILOT_RISK_ACCEPTANCE.md` risk 6) |
| Restricted features | Transfers, adoption and financial correction apply are hard-gated in code; `CORRECTIONS_FINANCIAL_APPLY_ENABLED` is UNSET on Railway | Owner approvals D1–D8, A1, F1, R1 (DOC, not given) |
| Secrets | `PAYMENT_CREDENTIALS_MASTER_KEY` and `JWT_SECRET` are not used by this code (verified earlier in this engagement) | Secret scan beyond CI's baseline scan |

---

## 6. Risk register (auditor's qualitative assessment)

| ID | Risk | Basis | Likelihood | Impact | Status |
|---|---|---|---|---|---|
| R1 | Data loss with no verified backup | §3 database row; `PILOT_RISK_ACCEPTANCE.md` risk 1 | Medium once data exists | High | Open |
| R2 | Recovery exceeds 4 h | RTO unmeasured | Medium | High | Open |
| R3 | Lost encryption key makes backups unreadable | Lab keys were lost; no deputy | Medium | High | Open |
| R4 | Hosting-account loss removes data and backups | No off-site copy | Low–Medium | Very high | Open |
| R5 | Failed production migration (P3009), no down-migration | Checklist; G-16 runbook missing | Medium | High | Open |
| R6 | Wrong or missing production DB grants (immutability relies partly on privileges) | No roles exist; script not written | High if deployed as-is | High | Open |
| R7 | `api.trynook.in` stays on Vercel placeholder; cookies need same-site custom domain | §3 | Certain until changed | Blocks login | Open |
| R8 | A deploy on the wrong Vercel project or domain exposes the app or breaks the live countdown/placeholder sites | Mapping unverified; DNS is on Vercel | Medium | Medium–High | Open |
| R9 | Errors go unnoticed (no alerting, no on-call) | `OBSERVABILITY.md` §6 | High | Medium | Open |
| R10 | `TRUST_PROXY_HOPS` wrong behind Railway: lockout of all users, or throttle evasion | `WEB_API_TOPOLOGY.md` §5 | Medium | Medium | Open (verifiable only on a live service) |
| R11 | Deploying with `CORRECTIONS_FINANCIAL_APPLY_ENABLED` set would open financial corrections | Gate is a single env var | Low | High | Controlled: currently UNSET |
| R12 | Resident personal data (KYC) handling undefined | `PILOT_RELEASE_READINESS.md` §1 class C | n/a | High | Owner decision |
| R13 | Documents drifting from reality mislead operators | Finding A | High | Low–Medium | Open |
| R14 | Evidence and release docs exist only on one laptop (untracked, temporary directories) | §2 | Medium | Medium | Partly mitigated (audit evidence copied to `~/Documents`) |

---

## 7. Owner decisions required
1. **Risk acceptance:** complete and sign it personally (§3 rows, §4 expiry, §5 signature). Until then it must not be cited as approval.
2. **Web host and origin:** which hostname serves the Nook web app (docs say `trynook.in`; it is currently the countdown site). Fix `WEB_ORIGIN` and `VITE_API_BASE` accordingly.
3. **`api.trynook.in` cut-over:** approve a procedure that (a) leaves the live placeholder sites undisturbed until cut-over, and (b) moves the `api` record to Railway in Vercel DNS (the NS delegation is Vercel's).
4. **Vercel access:** authorize Vercel access (or read **Settings → Git** and **Domains** yourself) to confirm which project serves each hostname and that none is connected to `Nook-platform`. Name the repo `nookcd` or confirm it is `trynook`.
5. **Railway deployment shape:** repository connection and branch for `@nook/api`; whether `@nook/web` stays on Railway at all (it is a static Vite app destined for Vercel).
6. **Production database roles and grants:** approve writing and reviewing the roles-and-grants procedure; confirm migrator/runtime separation.
7. **Backups:** confirm Railway backup capability for the custom-image service; approve off-site storage and the key-custody design (custodians, second location, deputy); approve rehearsal drills.
8. **Migration runbook (G-16):** approve writing the migration command, verification queries and abort criteria; pre-migration backup is mandatory per the owner.
9. **Monitoring:** approve Sentry setup (region, alert recipients, backup person); decide whether an uptime monitor is required.
10. **Incident response:** name the roles in `BACKUP_RESTORE.md` §7 (owner, operator, second operator, developer, communicator).
11. **Payments:** confirm the pilot records payments manually (no gateway). If gateways are wanted, a scope decision is needed.
12. **KYC:** decide whether the pilot may run KYC outside Nook (`PILOT_RELEASE_READINESS.md` §1, class C).
13. **Scope limits:** pilot size/data volume; Phase 4 restricted features stay disabled.

---

## 8. Ordered remediation plan (planning only; every step needs its own approval)
1. **Decisions first (no system change):** items 1–13 in §7.
2. **Documentation hygiene:** commit the untracked release documents that should live in the repo; re-date `PILOT_RELEASE_READINESS.md`; correct `WEB_API_TOPOLOGY.md` and `BACKUP_RESTORE.md` against actual decisions. (Needs an approved PR.)
3. **Evidence gathering (read-only):** Vercel domain/project/Git settings; Railway backup capability; Railway service settings.
4. **Specification gaps:** write the roles-and-grants procedure, the migration runbook (G-16), the `api.trynook.in` cut-over procedure, and the first-user provisioning procedure.
5. **Key custody:** approve the design, create keys per ceremony, rehearse recovery on synthetic data in a local lab.
6. **Backup path:** transport test, then off-site storage, then scheduled backup; take a pre-migration backup.
7. **Isolated restore drill** with a real production backup, with measured RTO (exit criterion `BACKUP_RESTORE.md` §10).
8. **Monitoring:** configure Sentry and alerts; verify end to end once.
9. **Staging-style verification of the API on Railway** against the topology checklist (`WEB_API_TOPOLOGY.md` §6), with the financial gate still UNSET.
10. **Deployment decision** only after §9 is met.

---

## 9. Go / no-go criteria for a future deployment
These are drawn from existing specifications; where none exists the criterion is marked **[owner to define]**.

**Go requires ALL of:**
1. Risk acceptance personally signed by the owner, every §3 row completed, expiry set (`PILOT_RISK_ACCEPTANCE.md`).
2. A **production backup exists and a restore of a real production backup has passed an isolated drill**, RTO measured, owner ratified RPO/RTO (`BACKUP_RESTORE.md` §10: "Restore readiness may be claimed only when drill 2 has passed and the owner has ratified RPO/RTO").
3. Backup go/no-go table of `PRE_MIGRATION_BACKUP_CHECKLIST.md` §1 complete, including a **named manual backup before the first migration** (document is local only: commit it first).
4. Production runtime grants equal the CI-tested matrix (`BACKUP_RESTORE.md` §6.3 step 4).
5. Key custody approved and recovery proven by at least two custodians **[custody design: owner to approve]**.
6. `api.trynook.in` routes to Railway, verified by `GET /api/v1/health` and `/api/v1/health/database` returning 200 JSON (`WEB_API_TOPOLOGY.md` §6.1).
7. Cookie, CORS and CSRF behavior verified on the live hosts (`WEB_API_TOPOLOGY.md` §6.2–6.3); `TRUST_PROXY_HOPS` verified (§6.4); session-expiry check (§6.5).
8. Error alerting verified end to end (`OBSERVABILITY.md` §7) and incident roles named (`BACKUP_RESTORE.md` §7).
9. `CORRECTIONS_FINANCIAL_APPLY_ENABLED` UNSET; Phase 4 restricted features disabled (`PILOT_RISK_ACCEPTANCE.md` header).
10. Vercel and Railway auto-deploy behavior verified and recorded; no unintended deployment path (risk-acceptance §3 row on deployment).
11. Migration runbook with verification queries and abort criteria written and approved (G-16).
12. Hosted CI green on the exact commit to be deployed (necessary, not sufficient).
13. Owner gives separate, explicit deployment authorization **[owner to define the form]**.

**No-go if ANY of:** an unsigned acceptance; no passed restore drill on a real backup; unverified production grants; `api.trynook.in` still serving the placeholder; unverified Vercel/Railway deploy behavior; financial gate set or unknown.

---

## 10. What this audit did not do
No deployment, build, release workflow, migration, database write, DNS/Vercel/Railway/AWS change, environment-variable change, secret display, `.env` change, deletion, or Git write operation. The unsigned risk acceptance was not edited, signed or relied on.
