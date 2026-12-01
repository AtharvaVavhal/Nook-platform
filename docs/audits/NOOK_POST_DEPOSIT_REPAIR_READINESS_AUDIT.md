# Nook post-deposit-repair readiness audit

Audit date: **2026-12-01 IST** (observations on 2026-11-30 UTC). Scope: repository inspection, existing evidence review, database-free checks, public HTTPS/DNS probes, platform metadata and explicitly read-only production PostgreSQL catalog queries. **Audit and planning only. No release authorization is given.**

## 1. Executive verdict

**NO-GO for a controlled pilot using real resident or financial data today.** Nook has a substantial, locally tested staff operations product. Its intended production application is not operational: the named Railway project has no NestJS API service, the API and staff hostnames serve placeholders, the resident custom domain is assigned to the wrong Vercel project, and the production `nook` database has no application schema or migration ledger. Recovery and operational acceptance remain unproven.

The deposit repair closes a real test defect and supplies meaningful rollback/retry evidence. It does not establish deployment, production authorization boundaries, recoverability, notification delivery or readiness of the rest of the release candidate.

| Independent measure | Estimate | Meaning |
| --- | ---: | --- |
| A. Product implementation completion | **86%** | Weighted implementation of the current manual-operations product and approved resident read-only product; includes partial features and known UI gaps. |
| B. Engineering verification completion | **63%** | Evidence across static checks, unit tests, database integration, browser flows, release provenance and security/recovery validation. |
| C. Production and controlled-pilot readiness | **22%** | Progress toward the operational release gates; wrong destinations and an unapplied schema receive no working-application credit. |

These are transparent planning indices, **not measured code coverage, guarantees, or a probability of safe launch**. Reasonable uncertainty is approximately ±5 points for A and ±10 for B/C. An agreed release scope and immutable candidate evidence would narrow that uncertainty. No average of these three numbers is presented as “overall done.” Hard P0 gates take precedence over every percentage.

**Shortest proposed path:** one named hostel, tightly limited OWNER/PROPERTY_MANAGER users, manual invoicing and payment recording, reviewed onboarding/reconciliation and support procedures. Keep resident self-service, external OTP delivery, financial-correction activation and transfer execution outside that first pilot unless their additional gates are explicitly closed. Deposit use needs its own operating decision because the ledger API is implemented but no staff deposit UI was found. These are recommendations requiring an owner decision, not scope changes made by this audit.

## 2. Repository preservation and release identity

Initial observations, before substantive audit work:

| Item | Observed value |
| --- | --- |
| Branch | `feat/resident-portal-preview` |
| HEAD | `e8deb2cadc23d7f322765d8a94c69f022992667e` |
| Configured upstream | **None**; `@{upstream}` does not resolve. |
| Remote branch SHA, live `git ls-remote` | `49d3fabaa4bc384eafe0c1ede3a640f6690e1cdc` |
| Remote main SHA, same live check | `245765f7b1c408bcc1453551644d42fc6b77a70e` |
| Staged files | **0** |
| Modified tracked files | **8** |
| Untracked entries, ordinary status | **1,090**; directories may be grouped. |
| Untracked files, explicit `--untracked-files=all` | **1,376**; use this count for file-level preservation. |
| Initial free disk | **5.608 GiB**; remained above 5 GiB for substantial checks. |
| Origin | `github.com/AtharvaVavhal/Nook-platform` |

The eight tracked modifications were `.env.example`, `README.md`, the deposit integration test, `apps/web/src/ops/ResidentProfile.tsx`, two Renflair documents, `scripts/db/README.md`, and `scripts/seed_milestone_3c_fixtures.sh`.

A preservation inventory of all 1,384 changed/untracked file paths was saved outside the repository at `/private/tmp/nook-readiness-audit-20261201-baseline.json`. Regular files were SHA-256 fingerprinted except secret-sensitive paths, which were recorded by path/status only and not read. Recomparison before report creation found **zero content changes** among fingerprinted files. The report is the only intentional repository addition by this audit. No reset, stash, clean, rebase, staging, commit, push, deployment, database mutation, infrastructure change or deletion was performed. No real environment file or credential-store content was inspected. Standard authenticated CLIs were used without requesting or displaying their credentials.

### PR #9 and the seven local commits

Live GitHub evidence: [PR #9](https://github.com/AtharvaVavhal/Nook-platform/pull/9) is **OPEN**, with head `49d3fab…`, not current local HEAD. Its quality, resident-frontend, full-integration and pilot-rehearsals checks succeeded on November 25. [CI run 45572704004](https://github.com/AtharvaVavhal/Nook-platform/actions/runs/45572704004) and [resident run 45572703994](https://github.com/AtharvaVavhal/Nook-platform/actions/runs/45572703994) support that historical head only.

`gh run list --commit e8deb2cadc23d7f322765d8a94c69f022992667e` returned **no runs**. The local branch contains exactly seven commits after the remote PR head:

1. `984eb67` — deposit ledger API, schema, migration and tests.
2. `f7c6e8c` — deposit migration approval/production grants.
3. `28aa77e` — resident installable PWA.
4. `9d7cf6c` — inactive Renflair adapter and sign-in hardening.
5. `8b596c4` — resident OTP backend inventory.
6. `fb70c14` — capture safety CI and restore-drill coverage.
7. `e8deb2c` — resident correction/transfer lifecycle tests.

The deposit repair is a further **uncommitted** test change. `ResidentProfile.tsx` also imports untracked `PortalAccess.tsx` and related files. The working tree passes local compilation, but a release assembled from only a SHA or selected tracked changes would omit work. Current-candidate hosted verification is **NOT VERIFIED**. Nothing was published to remedy this during the audit.

## 3. Deposit repair verification

Source: [deposit.integration.test.ts](../../apps/api/test/integration/deposit.integration.test.ts), lines 734–865; service order: [deposit.service.ts](../../apps/api/src/finance/deposit.service.ts), transaction insert, summary update, audit insert around lines 284–317. PostgreSQL requires trigger functions to have no declared SQL arguments and supplies `CREATE TRIGGER` arguments through [`TG_ARGV`](https://www.postgresql.org/docs/17/plpgsql-trigger.html).

| Requirement | Audit finding |
| --- | --- |
| Valid marker transport | **CONFIRMED in source.** `CREATE TRIGGER … EXECUTE FUNCTION …(marker, depositId)` supplies SQL-escaped literals using `c.escapeLiteral`; the function reads `TG_ARGV[0]` and `[1]`. The invalid function-body `$1` is gone. |
| Unique, safe identifiers | **CONFIRMED safe generation/validation.** Independent UUID-derived 10-hex suffixes; both names pass `assertFaultInjectionName` and its fixed lowercase/hex allowlist in `helpers/guard.ts`. **Identifiers are unquoted**, unlike argument literals. Thus “quoted identifiers” is not literally satisfied; their restricted alphabet makes present interpolation safe. No injection defect is established. |
| Failure after financial writes | **CONFIRMED design; corroborated by runtime logs.** `AFTER INSERT ON audit_events`, scoped to the marker, target and collection action. The function requires the transaction row and `collected_amount = 500.00` to be visible before raising the unique injection error. A distinct `TEST_ROLLBACK_WRITES_MISSING` error fails the intended assertion. |
| Real error rather than arbitrary HTTP 500 | The call-through `t.mock.method` runs the real service. Its rejected promise must contain the unique PostgreSQL marker; HTTP output remains generic. No service replacement or production fault switch is introduced. |
| Complete rollback | Direct baseline comparison covers the whole deposit row, all transaction rows for the new organization and all its audit rows. It separately checks zero transactions and an identical complete API summary: collected/held `0.00`, outstanding `1000.00`. |
| Retry and replay | Fault trigger is removed, then **identical key and payload** are retried. Expected 201/new, then 201/replay, same transaction ID, one persisted financial transaction, unchanged retry summary and one additional audit event. |
| Setup/assertion cleanup | Setup and assertions are inside the outer `try`; `finally` removes trigger and function even after setup or assertion errors. Nested `finally` attempts function removal if trigger removal throws. Test-context spy restoration is automatic. **Deliberately failing assertions/setup were not separately executed**; those paths are verified structurally, not by a negative execution artifact. |
| Object cleanup | Earlier tool execution recorded catalog counts of **0 triggers / 0 functions** and successful owned-cluster shutdown. The runner contains the catalog check. Persisted PostgreSQL log confirms shutdown. The cleanup count itself is in the prior execution transcript, not a separately signed artifact. |
| Production scope | Repair changed test imports/body only. `git diff --name-only -- apps/api/src prisma/migrations` is empty. Earlier pre-repair status already contained the unrelated web modification. The deposit feature/migration belong to earlier local commits; they were not introduced by this repair. |

### Execution evidence and its limit

Inspected raw local logs under `/private/tmp/nook-deposit-repair-a5Ampl/`:

- `focused.log`: **1 test, 1 pass, 0 fail, 0 skipped**, including rollback and identical-key retry diagnostics (lines 200–208).
- `run.log`: **51 tests, 51 pass, 0 fail, 0 skipped**, including the repaired test (lines 227–258).
- `preflight.log`: `DISPOSABLE_PREFLIGHT_PASS`.
- `postgres.log`: PostgreSQL **17.12 Homebrew**, loopback listener; orderly shutdown at `2026-11-30 19:09:43 UTC`.
- The prior tool transcript corroborates exit 0, a fresh disposable database, 26 migrations, 38 application tables and cleanup counts. This audit did not restart that server or rerun the integration suite.

Current source SHA-256:

`62be6565fdb3a70265b85f14eaa0a8f95951b032a3bfc411926df0064a4b0cfd`

Evidence hashes observed now:

| Artifact | SHA-256 |
| --- | --- |
| `focused.log` | `4851a931a55b92c0669f0bc1c10cc99abc29743eb8db50081aa4feb8ee65c865` |
| `run.log` | `39251d5e17394006b163ae8eedefc7242a477709060df82b2de1a27449c2e38f` |
| `postgres.log` | `60b5acc34fb7f09105f419e66f08e296b854cc3c9ff6f5802e7f387621e8d25a` |

**Provenance qualification:** execution logs end at 19:09:43 UTC; the current source mtime is 19:10:13 UTC. The preceding tool transcript shows the intervening change was the TypeScript-only non-null assertion on `mock.calls[0]!.result!`, followed by passing typecheck/lint/format checks. It does not change emitted runtime behavior. Nevertheless, there is **no source digest captured at integration-run time**, so a byte-exact, immutable execution attestation for the current file is **NOT VERIFIED**. The logs substantiate successful runtime execution and the source substantiates the repaired assertions; they are not equivalent to hosted CI on the full final candidate. An approved candidate run recording its SHA/tree digest closes this gap. No redundant integration run was undertaken solely to improve an audit percentage.

The previously reported 8/8 connection-path checks were observed in the earlier tool transcript. Current backend database-free tests also include that file. This does not demonstrate production tenant isolation.

## 4. Current verification and deployment findings

### Checks actually executed during this audit

Commands ran with scrubbed child environments. No database integration command was executed. Disk was checked before substantial work.

| Check | Result | Evidence |
| --- | --- | --- |
| All workspace typechecks | **PASS**, exit 0 | `/private/tmp/nook-readiness-typecheck-20261201.log` |
| ESLint: API, web, resident, CI scripts | **PASS**, exit 0 | `/private/tmp/nook-readiness-scoped-eslint-20261201.log` |
| Prettier: same application scopes, generated API excluded, CI workflow | **PASS**, exit 0 | `/private/tmp/nook-readiness-scoped-prettier-20261201.log` |
| Scope/database-guard self-tests | **76/76 PASS** | `/private/tmp/nook-readiness-scope-unit-20261201.log` |
| Phase-scope guard | **17/18; exit 1** | Only failure: `.env` exists. Its existence was checked, contents not read. No file was deleted or exception weakened. |
| Static CI contract | **PASS** | 46 backend unit files, 1 initial-migration file, 21 full integration files, 0 manual; manifest hashes/job ordering accepted. |
| Foundation migration static verifier | **10/10 PASS** | `python3 scripts/verify_initial_migration.py`; does not prove production schema. |
| Backend database-free CI runner | **701/701 PASS**, 0 skips | `/private/tmp/nook-readiness-backend-unit-authorized-20261201.log` |
| Owner web unit tests | **178/178 PASS**, 0 skips | `/private/tmp/nook-readiness-web-unit-20261201.log` |
| Resident unit/build/hosting/PWA tests | **53/53 PASS**, 0 skips | `/private/tmp/nook-readiness-resident-unit-20261201.log`; includes test-driven temporary build checks, not a deployment. |

The first backend attempt failed because the sandbox prohibited loopback listeners; the authorized rerun passed. This is an execution-environment failure resolved by rerun, not an identified product defect. Repository-wide lint/format, a complete release build, dependency audit and browser suites were **not rerun**. Passing scoped checks must not be advertised as passing repository-wide checks.

### Railway, Vercel and public domains

Read-only live evidence supersedes older reports:

| Target | Current observation | Consequence |
| --- | --- | --- |
| Railway `nook-production` | Only services `postgres-17` and `Postgres`; both metadata status SUCCESS. No API, migration-job or backup-job service is listed. | No real NestJS API service in the requested project. Other projects were not exhaustively audited; even an API elsewhere would need explicit provenance and routing. |
| PostgreSQL services | `postgres-17` image `postgres-ssl:17.11`; legacy `Postgres` image `postgres-ssl:18`. | Use an explicitly selected database; do not accidentally target the legacy service. No service/volume was removed. |
| `api.trynook.in/api/v1/health` | HTTP **200 text/html**, title **Nook API — Coming soon**, 14,147 bytes. | Fails health contract: expected JSON from `HealthController`. Status 200 alone is misleading. |
| `api.trynook.in/api/v1/health/database` | Same 200 HTML, identical SHA-256 `471dcb2868de9332502feaf10754eed68a72946a88cf5f987760cc19a2194735`. | Does not prove any API-to-database connection. |
| `app.trynook.in` | HTTP 200 HTML, **Nook Management Dashboard — Coming soon**. | Staff application not available at its intended host. |
| `resident.trynook.in` | HTTP **404**, text/plain with deployment-not-found marker. | Does not serve the resident application. |
| Vercel `nook-resident` | Project exists, root `apps/resident`, Node 24.x. Production deployment `dpl_6jd4744nhZxUpWEmfjjHagDDASHj` is **Ready**; canonical alias `nook-resident.vercel.app`. | Partial deployment progress only; complete artifact/source provenance and authenticated behavior remain **NOT VERIFIED**. |
| Resident domain assignment | `vercel domains inspect` associates `resident.trynook.in` with **trynook**, not `nook-resident`. | Correct the domain/project assignment through an approved cutover. DNS resolution alone cannot fix a wrong project association. |
| Zone authority | Current and intended NS are `ns1.vercel-dns.com` / `ns2.vercel-dns.com`. All three hosts resolve. | DNS authority is verified; route destinations are wrong. Older Cloudflare assumptions are not current evidence. |

HTTPS probes used normal certificate validation; no insecure bypass was used. Full certificate expiry/TLS-policy review and live security headers are **NOT VERIFIED**. Saved sanitized observations: `/private/tmp/nook-readiness-live-20261201.json`. The browser/search fetcher could not access these hosts; direct HTTPS/DNS probes supplied the observations above. No authenticated request, OTP request or resident data retrieval was made.

Vercel inspection initially requested automatic confirmation from an unlinked directory. No `--yes` linking or project creation was performed. Explicit named-project reads were used instead. Only Nook-related project details are included here.

### Production database: actual progress and remaining gap

Catalog reads ran via Railway SSH on `postgres-17`, using `psql -X -w`, a scrubbed environment and **READ ONLY transactions**. No password files, environment files, application rows, credential hashes or certificate material were selected.

- **Actual server version confirmed:** `17.11 (Debian 17.11-1.pgdg13+2)`; server `ssl` setting **on**. This is distinct from the disposable test version **17.12** and hosted CI's pinned **17.10** image.
- `nook` **does exist**, owned by `nook_migrator`. Older documents stating it does not exist are stale.
- `nook_app`, `nook_backup`, `nook_migrator` **exist**. All returned false for superuser, createdb, createrole, replication and bypassrls attributes.
- `SELECT … FROM pg_tables WHERE schemaname='public'` returned **no table rows in nook**. Querying `public._prisma_migrations` failed with **relation does not exist**. The 26-migration application chain, including resident authentication and deposits, is **not deployed in this database**.
- The repository manifest has 26 migrations, ending `20261128100000_security_deposit_v1`, checksum `8ffc25fdee70d043ddfa2441f048550f5cebf44337327c9c0196aa2d671ceefb`.
- The read-only production privilege verifier could not complete: the transaction aborted on the missing ledger before its verifier query. Therefore **application grants, schema constraints, indexes, immutability triggers, role memberships/ownership beyond the observed database owner, HBA plaintext rejection, runtime certificate verification and backup-role dump access remain NOT VERIFIED**. Role attributes and `ssl=on` alone are insufficient.

Catalog log: `/private/tmp/nook-readiness-db-metadata-20261201.log`. An earlier pager-blocked read-only inspection was closed; a later pager-disabled inspection completed. No PostgreSQL service was stopped or reconfigured. Do not represent a catalog connection over the service's local socket as proof of authenticated TLS from a deployed application.

### Resident authentication, Renflair and F4

Current code inspection: `app.setup.ts` restricts resident-origin CORS to `/resident-auth` and `/me`; controllers use separate host-only, HttpOnly, SameSite=Strict cookies, Secure in production. Config rejects production mock delivery, requires portal origin/OTP secrets and enforces the Renflair risk acknowledgement. Current unit tests exercise these controls; real-host cookies, proxy trust, cross-origin persistence, CSRF, expiry/revocation and resident sign-in remain **NOT VERIFIED**.

Important correction to the November 26 closure report: `RENFLAIR_WHATSAPP_CONTRACT` is **implemented**, accepting HTTP 200 plus a JSON object with exact `status === 'SUCCESS'`. Current owner-decision documentation records separate observed success/invalid-key captures on November 27. This audit inspected the contract and documentation, not private raw captures or handset delivery. One observed provider acceptance is not a documented delivery guarantee or coverage of balance/rate-limit/error semantics.

`scripts/phase_scope.json` records **slice 5.4 approved November 30**, limited to exact adapter file identifiers; S6 and S11 pass now. The older claim that the contract is null and the file-scope approval is still blocked is stale.

**F4 remains OPEN:** `RENFLAIR_OWNER_DECISIONS.md` section 3 has no completed A/B selection or signature. GET request construction still puts API credential, destination and OTP in the URL query. Option A requires a documented safer transport and tested implementation. Option B requires signed acceptance and all listed safeguards: dedicated key, spend limits/alerts, rotation, provider log-policy evidence and deliberate technical acknowledgement. The acknowledgement variable is not consent.

Repository default remains `disabled`; no API service exists in this Railway project and no adapter was activated here. Claims about any other environment's provider settings are **NOT VERIFIED**; no secret configuration was enumerated. Resident launch is blocked until F4 and approved delivery verification close. Staff-only pilot exclusion is possible only with explicit scope agreement and resident exposure kept off. No real OTP was sent.

### The 20 previously skipped tests

Inspected `docs/resident-portal/evidence/closure-2026-11-26/checks.json` and `integration-skips.txt`: **458 tests / 438 pass / 20 skipped / 0 fail** in that historical local run. They are not 458 passes.

The 20 are **one opt-in performance case plus 19 A6 interleaving cases**, including same/different-field proposals, booking/admission/check-in/out races, price/invoice/payment/reversal/credit/void conflicts, approval/reject/withdraw/idempotency and scheduler races. Current source still gates them on `NOOK_PERFORMANCE_EVIDENCE=1` and `A6_INTERLEAVINGS > 0` (`corrections.integration.test.ts`, around lines 194 and 2473–2532). Current CI's explicitly constructed integration environment does not set those flags. Thus the standard workflow does **not close this coverage gap**. No later exact-candidate artifact demonstrating execution of these 20 was established in this audit.

These are stress/depth cases, not evidence that all basic deterministic workflows fail. Keep financial corrections and transfers gated for the minimal pilot. A relevant enabled high-risk workflow makes its missing stress evidence a P0 acceptance dependency; otherwise run/review them as P1 before broader financial reliance. Never remove the skip or claim success without an authorized disposable run and recorded seed, iterations, completion and invariants.

## 5. Module-by-module scorecard

Legend: **PASS** = current audit execution, at the stated scope. **H / NV-current** = historical local artifacts or prior execution inspected, but exact-current-candidate coverage is NOT VERIFIED. **NV** = NOT VERIFIED. “No” in the final column is a readiness verdict, not a claim that all code is missing. Aggregate test counts establish selected-suite success, not universal coverage of every behavior in a module.

| Area | Implemented | Typechecked / linted | Unit tested | Integration tested | End-to-end tested | Deployed | Verified in target | Production-ready |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1. Core backend/API | Broad Nest modules, validation, transactions, health | PASS API scope | PASS selected backend suite | H / NV-current full stack | H local / NV-current | No API service | NV functional API | **No** |
| 2. Authentication/authorization | Staff/resident sessions, CSRF, default-deny permissions; admin gaps remain | PASS | PASS auth/config/permission files | H auth/security | H local; live NV | No API | NV live cookies/proxy/origins | **No** |
| 3. Multi-tenant isolation | Org scoping, composite FKs, resident principal separation | PASS relevant TS | PASS selected tenant/security tests | H cross-org/resident isolation; recent deposit evidence | H local; independent deployed exercise NV | Constraints not deployed | NV target ACL/data boundaries | **No** |
| 4. Hostel/room/bed management | Inventory CRUD, bulk creation, availability; richer rate/admin configuration partial | PASS | PASS inventory/bulk/dashboard | H inventory/bulk | H staff browser artifacts | No staff app/API | NV | **No** |
| 5. Booking/admission | Confirm/cancel/extend, allocation/overlap, admission rules | PASS | PASS rules/audit selections | H booking/lifecycle/scale | H local; current full journey NV | No | NV | **No** |
| 6. Check-in/out/lifecycle | State transitions/history/corrections; transfer execution remains hard-gated | PASS | PASS selected lifecycle/occupancy/transfer tests | H lifecycle/check-in; latest candidate full DB NV | H local; recent resident test source exists | No | NV | **No** |
| 7. Billing/finance | Manual invoices/payments, reversal/adjustment/reporting; scheduler code, operational automation absent | PASS | PASS finance/rules/scheduler | H finance/scheduler; A6 depth gap | H local; target reconciliation NV | No | NV | **No** |
| 8. Deposit ledger | Backend/API complete for defined policies; staff/resident deposit UI not found | PASS | PASS deposit files | 51/51 recent evidence; exact-byte caveat §3 | NV deposit user journey | No schema/API | NV | **No** |
| 9. Resident portal/PWA | Read-only stay/rent/payments/profile; install metadata/icons, deliberately no offline cache | PASS | PASS 53 resident tests | H resident-auth/self/isolation | H 18 synthetic-browser tests; new browser file not executed here | Vercel project Ready; custom domain broken | NV authenticated live portal | **No** |
| 10. Frontend/UI | Real property dashboard/ops/finance; account-access UI partly untracked; staff/admin placeholders | PASS | PASS 178 owner web tests | H backend backing flows | H local screens; target full journeys NV | Intended staff host is placeholder | NV functional target | **No** |
| 11. OTP/notifications | Adapter/dispatch/throttles implemented; F4 open; general reminders/notifications absent | PASS | PASS selected adapter/policy tests | H synthetic-provider DB flows | NV production request-to-handset flow | Activation not established; default disabled | NV delivery/limits/alerts | **No** |
| 12. Migrations/production schema | 26-file chain and deploy/grant/verifier tooling; prod schema unapplied | Manifest/CI static PASS; SQL live grants NV | Guard/CI-contract PASS; older migration-tool tests H | H disposable migration chain | NV target app/schema flow | PG17.11 + database/roles only | Version/role attributes yes; schema absent | **No** |
| 13. Railway/Vercel deployment | Runbooks, start/build/TLS tooling; resident project exists | App TS/lint PASS; complete release build NV | Current local hosting checks; other tooling H | H local startup/TLS rehearsal | NV deployed functional flow | Partial: databases + resident Vercel artifact | API absent; canonical artifact provenance NV | **No** |
| 14. Domains/DNS | Zone/hostnames exist; mapping incorrect | Config checks PASS where selected | Resident hosting config PASS | NV application routing contract | Public probes verify wrong endpoints | DNS/HTTPS reachable | Wrong targets confirmed | **No** |
| 15. Backups/DR | Encrypted dump/upload scripts and restore procedures; schedule/retention/custody not established | Shell/infra lint not established: NV | Restore-drill wrapper tests PASS (fake targets) | H synthetic isolated restore only | NV off-site real backup restore | NV scheduled backup system | NV artifact, retention, custody, RPO/RTO | **No** |
| 16. Automated tests/CI | Pinned jobs/guards/suites; 20 opt-in gaps | Current scoped PASS; local S1 env-existence fail | 701 + 178 + 53; 76 guards PASS | Recent deposit + H full suite | H local/synthetic, no full deployed flow | Hosted jobs green at older PR head | Current HEAD/working tree hosted NV | **No** |
| 17. Monitoring/logging/alerts | Structured redaction/request IDs, exception handling, Sentry hooks | PASS API | PASS selected observability tests | H local observability | NV alert receipt/on-call exercise | No API telemetry deployment | NV alert routing/log retention | **No** |
| 18. Procedures/pilot support | Onboarding/reset/revoke, incident/recovery/scheduler docs; owner fields incomplete | Procedures not executable lint coverage: NV | Some ops wrapper tests PASS | H operator rehearsals | NV complete operator/owner drill | NV staffed pilot operation | NV signed scope, support rota, recovery acceptance | **No** |

Representative implementation/test source locations: `apps/api/src/{auth,inventory,booking,admission,checkin,finance,dashboard,resident-auth,resident-self}`, corresponding `apps/api/test` and `test/integration` files; `apps/web/src/{dashboard,ops,finance,admin}`; `apps/resident/src`, `public`, `tests`; `.github/workflows`; `scripts/ci/test-files.json`; `scripts/ops`; `docs/production/deploy-kit`.

This is not an independent penetration test or exhaustive line-by-line security review. No proof of absence of vulnerabilities is claimed.

## 6. Completion calculations

### A. Product implementation: 85.85%, rounded to 86%

Scope is the current staff manual-operations product plus approved read-only resident product. Deployment, DR and support are scored in C rather than awarded product-feature points twice. Full online payments, resident self-edit, complaints, maintenance, broad notification campaigns, staff invitations and KYC uploads are not silently counted as built; several are absent/outside approved scope. This is not a percentage against an unspecified future “complete SaaS” roadmap.

Each rating reflects implemented workflow breadth, known missing behavior and human usability, not simply file existence. The deposit backend receives only 65 because an operator UI/journey is absent. No implementation credit was added merely because a test was repaired.

| Product area | Weight | Implementation rating /100 | Principal deduction |
| --- | ---: | ---: | --- |
| Core API | 8 | 95 | Release/onboarding polish; not every operational workflow self-contained |
| Authentication/authorization | 9 | 90 | Staff administration/reset workflow limitations |
| Tenant isolation | 8 | 95 | Code boundary coverage strong; independent assurance remains in B/C |
| Inventory | 8 | 90 | Rich property/rate configuration incomplete |
| Booking/admission | 10 | 95 | Limited configured approval/admin behavior |
| Lifecycle | 10 | 90 | Transfer execution deliberately unavailable |
| Billing/finance | 14 | 85 | Operational scheduling, export/reconciliation limitations; restricted corrections |
| Deposits | 8 | 65 | API/ledger present, staff transaction UI/journey absent |
| Resident/PWA | 10 | 90 | Approved read-only scope implemented; broader self-service absent |
| Frontend/UI | 10 | 85 | Admin/staff placeholders and incomplete release packaging |
| OTP/notifications | 5 | 45 | Narrow adapter exists; general notification capability and resolved delivery semantics incomplete |
| Total | **100** | **85.85 weighted points** | `sum(weight × rating) / 100` |

### B. Engineering verification: 62.75%, rounded to 63%

Ratings are evidence-maturity judgments, not test-case coverage fractions. A pass count is never divided by all features to manufacture a completion rate.

| Evidence category | Weight | Rating /100 | Basis |
| --- | ---: | ---: | --- |
| Current scoped typecheck/lint/format | 15 | 100 | All applicable selected scopes passed now; root-wide quality is outside this category |
| Unit/contract checks | 15 | 100 | Current selected backend/frontend suites passed; does not assert every possible behavior is covered |
| Database integration/concurrency | 25 | 75 | Recent real deposit run and historical full PG17 evidence; 20 stress skips and candidate binding gap |
| Full workflow/browser verification | 20 | 45 | Historical local/full-stack and synthetic resident browser evidence; current real backend-to-browser and target runs absent |
| Exact candidate hosted CI/provenance | 15 | 0 | No run at local HEAD; dirty/untracked release inputs; old PR checks cannot cover them |
| Independent security/recovery verification | 10 | 50 | Guards, boundary tests and historical lab recovery; no deployed isolation review or real off-site restore proof |
| Total | **100** | **62.75 weighted points** | Same weighted-sum formula |

### C. Production/controlled-pilot readiness: 22.25%, rounded to 22%

Partial credit recognizes useful prerequisites already established, not operational safety. A target-environment requirement never receives full credit solely from local implementation.

| Release gate | Weight | Progress rating /100 | Current evidence |
| --- | ---: | ---: | --- |
| Candidate/release control and hosted CI | 15 | 30 | Branch/history/pipeline exist; current candidate not hosted or immutable |
| API and frontend deployment | 20 | 10 | Resident Vercel project Ready; API absent and intended staff app is placeholder |
| Production database/schema/roles/TLS | 15 | 35 | Real PG17.11/database/unelevated roles; zero application tables/ledger, grants/client TLS unverified |
| Domains and HTTPS routing | 10 | 25 | Working zone/HTTPS reachability; wrong application destinations |
| Live authentication/isolation validation | 10 | 20 | Locally tested design; no live functional application or independent target exercise |
| Backup/recovery/custody | 15 | 20 | Local tooling/lab evidence only; real encrypted off-site restore chain unverified |
| Monitoring/support operations | 10 | 20 | Code/runbooks exist; alert exercise, staffed operation and retention unverified |
| Agreed pilot scope/acceptance | 5 | 20 | Decision templates exist; named bounded acceptance not completed |
| Total | **100** | **22.25 weighted points** | No working-API or schema-deployment credit awarded |

### Comparison with the earlier approximate 75–76%

The user-provided earlier **75–76% overall** estimate has no reproducible denominator/weighting in the evidence inspected. It cannot be independently confirmed or treated as a baseline using this model. The older `NOOK_COMPLETE_FUNCTIONALITY_AUDIT.md` actually reports **62.1% of 87 features** and **31.0% pilot readiness** on November 13—different scope, date and weights again.

Since then, actual code includes a real dashboard, bulk inventory, resident authentication/read-only app, PWA and deposit backend. That supports a higher **implementation** estimate than either older code snapshot. The deposit repair chiefly improves verification, not feature implementation. Current **verification (63%)** and especially **readiness (22%)** are materially below a blended 75–76% claim because exact-candidate CI, working target applications, schema rollout and recoverability have not been demonstrated. This is evidence separation, not a claim that code regressed by 50 points. Stale documents overstate some blockers (no database/roles, null contract, F2) and understate others if they treat a platform “Ready” label or HTTP 200 as a working release.

## 7. Verified achievements

- Real transaction/audit-backed financial workflows and default-deny authorization exist; current selected unit suites pass.
- Deposit rollback test now targets failure after financial writes and compares persisted state before/after; recent PG17.12 logs support successful retry/replay and 51 passing deposit cases.
- Current scoped static checks and 76 scope/database-guard self-tests pass. Narrow Renflair slice approval is represented in the manifest; no vocabulary-wide exception was introduced.
- Tenant-scoped resident DTOs/authentication and separate cookies/origin policy are implemented; local test evidence exists, without a production-isolation claim.
- The resident app has tested installation metadata/icons and intentionally ships no service worker, offline data cache or simulated online payment flow.
- Production PG17.11, the `nook` database and separate non-elevated roles now exist. This is genuine progress beyond the November 18 documentation.
- A resident Vercel project/deployment exists. Its custom-domain routing and release provenance still need correction/verification.

## 8. Remaining blockers and P0/P1/P2 action plan

P0 means required before the proposed controlled pilot. Conditional P0s apply only if the owner includes that feature. P1 must close before paying customers rely on the relevant capability. P2 is optional improvement, not a reason by itself to delay the narrow pilot. No action below was executed by this audit.

| ID / priority | Exact issue and evidence/source | Required action | Verification criterion | Dependencies | Risk if ignored |
| --- | --- | --- | --- | --- | --- |
| R1 **P0** | No reproducible current candidate: remote/PR head `49d3fab`, local seven commits plus dirty/untracked work; no HEAD CI runs. `ResidentProfile.tsx` imports untracked portal components. | Review/select a complete release file set, preserve unrelated assets; under later authorization publish a candidate and require hosted checks. | Clean checkout reproduces intended app; current SHA/tree recorded; quality, integration, resident browser and rehearsal checks green; test manifest/skips explicitly reviewed. | Owner release scope and later publish authorization. | Shipping an older or incomplete tree; missing imports, tests and migrations; false green CI. |
| R2 **P0** | Production `nook` has no public tables and no `_prisma_migrations`; manifest requires 26. Catalog log and `scripts/ci/g6b-migrations.json`. | Through an approved migration procedure, deploy the immutable chain and verify ledger/schema before app traffic. Do not edit old migrations. | 26 exact checksums, completed/no unresolved failed entries; expected tables/FKs/indexes/append-only triggers present; no drift. | Selected database, reviewed candidate, backup/prechange policy, approved operator. | API fails immediately or finance/tenant constraints absent. |
| R3 **P0** | Runtime grants/client TLS not proven. Roles exist but are insufficient; live verifier did not complete. `deploy-kit/{grants,verify_privileges}.sql`, `config.ts`. | After schema rollout apply reviewed grants and execute complete read-only ACL/ownership/membership checks; verify authenticated TLS from the eventual API/migration/backup paths. | Zero privilege deviations; no runtime DDL/DELETE/TRUNCATE or immutable-table UPDATE; runtime owns nothing; ledger inaccessible to runtime/readable by backup; CA/hostname verification and plaintext rejection demonstrated. | R2, approved network/TLS configuration; do not expose DB publicly merely for convenience. | Tenant/financial data alteration, privileged runtime or insecure/misdirected DB connections. |
| R4 **P0** | No API service in `nook-production`; health URLs return identical static HTML. Railway metadata, `HealthController`, live probes. | Create/deploy the reviewed NestJS service under later authorization, with explicit source, build/start, readiness/liveness and private DB target. | Expected commit/build identity; JSON liveness and DB readiness; restart/graceful shutdown; no placeholder or leaked internals. | R1–R3, reviewed proxy/origin configuration. | No functioning product; monitors falsely green from static 200s. |
| R5 **P0** | Staff host serves placeholder; API route not on real API. DNS authority Vercel. Resident custom domain points to `trynook`. | Approve and execute explicit staff/API domain/project cutover; preserve unrelated marketing site. Include resident mapping only if launching it. | Correct application artifacts at intended hosts, JSON health paths, trusted HTTPS and explicit record/project assignments. | R4; Vercel/Railway owners and chosen topology. | Users reach wrong site, credentials/session failures, hidden outage. |
| R6 **P0** | No demonstrated scheduled encrypted backup, off-site retained artifact, key recovery and isolated restore. `deploy-kit/README.md` backup row, `BACKUP_RESTORE.md`, draft risk acceptance. No backup service/workflow shown in audited project/repo. | Establish one executable backup topology, retention/custody and alerting; take an encrypted off-site backup and authorize an isolated restore with measured recovery. Reconcile GitHub scheduling proposals with private Railway connectivity. | Recent encrypted artifact+integrity manifest, off-site access proof, successful isolated restore/schema+finance comparison, named recovery custodian/deputy, ratified RPO/RTO and retention. | Owner storage/key/network decisions; schema/candidate; separate isolated restore authorization. | Irrecoverable resident/financial records or backups that cannot be decrypted/restored. |
| R7 **P0** | No live-stack staff auth/CORS/cookie/proxy, tenant isolation or complete operational acceptance. `app.setup.ts`, auth guards/services; target is placeholder. | Run a scoped approved test-organization rehearsal against deployed candidate with independent authorization/isolation review. | Two orgs and both staff roles; secure cookies, CSRF/origin failures, logout/expiry/revocation, conflict/race refusal, booking→admission→stay→invoice→payment→checkout and reconciliation; no cross-tenant reads/writes. | R1–R5; explicit test identities/data authorization. Never point integration suites at production. | Account/session breakage, leakage or financial workflow failure first encountered by real residents. |
| R8 **P0** | No demonstrated alert delivery, support rota, incident/recovery owner, bounded pilot consent. `OBSERVABILITY.md` unchecked operator steps, `PILOT_RISK_ACCEPTANCE.md` unsigned, owner-decision pack. | Name owners/deputies, agree scope and limits, establish monitoring and tested alert receipt, document manual reconciliation/onboarding/recovery and final acceptance. | Alert exercise reaches named people; expected API JSON monitored, DB/backup failures covered; runbook drill and signed bounded acceptance with stop criteria. | All relevant P0 evidence; do not use signature to imply controls exist. | Undetected outage/data loss, unsupported users, no accountable stop/recovery decision. |
| R9 **Conditional P0: resident launch** | Resident domain broken; F4 unsigned; observed acceptance ≠ delivery. `RENFLAIR_OWNER_DECISIONS.md` §3, provider construction, live Vercel/domain check. | Either explicitly exclude/disable resident pilot exposure, or close F4/required provider semantics and obtain separate live-verification/activation authorization; fix routing and test real-host auth. | Signed transport-risk decision and safeguards; documented acceptance/delivery limits; controlled owner-held destination test evidence; secure real-origin session lifecycle; no unintended send/retry/fallback. | R1–R8, owner/provider decisions. | Credential/OTP exposure, resident lockout, misleading delivery claims and uncontrolled spend. |
| R10 **Conditional P0: deposits in pilot** | Deposit API is present; no staff deposit UI/journey found by source search. Backend-only 51 tests do not prove staff operation. | Agree day-one deposit operating model. If in-app use is required, complete/review the user workflow in a separate implementation task; otherwise document explicit external handling/exclusion and reconciliation responsibilities. | OWNER/manager collection/deduction/refund boundaries and receipt/history/replay usable end-to-end; or signed limited scope with practical external process. | R1–R8, owner business scope. | Incorrect/omitted deposits, excessive permissions, undocumented manual financial dependency. |
| V1 **P1; P0 for enabled risky flow** | Twenty A6/performance skips remain; current candidate lacks a full executed DB/browser acceptance artifact. `integration-skips.txt`, corrections test gates, CI constructed environment. | Run the relevant opt-in cases with recorded seeds/iterations on an authorized disposable DB; include current full-stack browser flows and reproducible hashes. | Explicit zero failures/deadlocks/invariant violations and bounded timing; skips disposition signed; actual target-scale assumptions recorded. | Candidate, disk/compute and disposable authorization; keep restricted workflows off meantime. | Latent concurrency failures under broader financial use. |
| V2 **P1** | Repeatable off-platform recovery/backup monitoring and deployment rollback are not exercised operationally. Lab restore is not ongoing recovery capability. | Automate/observe repeated backup cycles; rehearse recovery, forward repair and application rollback, rotation and operator absence. | Retention expiration verified, backup-failure alert, independent restore/deputy drill and measured recovery within accepted objectives. | R6/R8. | First successful backup gives false confidence; later drift or operator loss causes unrecoverable outage. |
| V3 **P1** | Candidate release build/dependency/security posture not refreshed in this audit; broad independent review and log retention not demonstrated. | Require clean-candidate builds/dependency audit, focused independent security review and defined log retention/privacy policy. | Reviewed findings closed or accepted with owners/expiry; no exploitable high-risk dependency left unaddressed; artifacts trace to candidate. | R1, service configuration. | Shipping vulnerable/unreproducible code or retaining/exposing personal data without operational control. |
| V4 **P1** | General staff/account administration and notification automation remain partial; OTP support semantics/balance alerts incomplete. `AdminShell.tsx`, adapter/runbooks. | Before paid reliance, define supported service scope, minimum account-recovery/support and notification guarantees; implement only agreed gaps. | Operator can onboard, revoke/reset and support users within agreed SLA; enabled deliveries have monitored failure/balance handling and clear acceptance semantics. | Scope/owner policy; R8/R9 if resident-facing. | Support bottleneck, oversold capabilities and silent communication failures. |
| O1 **P2** | Literal quoting of generated fault-object identifiers absent; digest/cleanup receipts not durably bound to each run. Deposit test/helper and §3. | In a future targeted maintenance change, consistently quote identifiers and emit a redacted run manifest with source/tree hashes, engine version and cleanup receipt. | Existing rollback/retry assertions retain behavior; manifest reproducible and no secrets. | Normal reviewed test change; no urgency based on current safe allowlist. | Audit ambiguity and brittle future identifier changes; no demonstrated present SQL injection. |
| O2 **P2** | Broader exports, rate cards, staff invitations, online payment gateway, complaints/KYC/self-edit and cosmetic stale health label are not minimal-pilot requirements by default. | Prioritize only after scope and demand; keep unsupported controls clearly labeled. | Separate approved contracts and end-to-end acceptance for each delivered feature. | Product decisions. | Scope expansion delays basic reliability; misleading UI if represented as built. |

Local scope-guard failure due to `.env` existence is an **environmental check outcome**, not permission to delete the file and not by itself a production blocker. A clean checkout must pass the same guard. Historical root-wide lint/format failures were not revalidated here and are not automatically P0 when release-scoped gates pass. Root-wide cleanliness and optional features must not obscure genuine release gates.

## 9. Exact next five actions, in execution order

These are future work orders; this audit performed none of their mutations.

1. **Approve one bounded pilot contract and release inventory.** Name hostel, users, maximum beds/data, support people, manual billing/reconciliation, transfer/correction restrictions, resident inclusion/exclusion and deposit operating model. Identify every required modified/untracked source file without touching unrelated work.
2. **Produce one reviewed, reproducible release candidate under separate publish authorization.** Obtain hosted CI on its exact SHA/tree, current full PG17 integration and real-backend browser evidence, preserve source hashes and disclose all skipped tests. Do not reuse PR #9's old green checks as proof.
3. **Close database and recovery prerequisites under an approved change plan.** Confirm `postgres-17/nook`, resolve backup/prechange policy and custody, demonstrate encrypted off-site isolated recovery, apply the 26 immutable migrations, then prove exact ledger/schema/grants and authenticated TLS from runtime/migration/backup paths. No destructive restore onto production.
4. **Deploy and route the exact API and staff frontend candidate, then rehearse acceptance with approved test data.** Use explicit build identity, private DB access, correct Vercel/Railway domain assignments, secure HTTPS/cookies/CORS/proxy handling, two-tenant/role boundaries and complete manual financial journeys. Resident launch remains excluded unless R9 closes; deposit operation must match R10.
5. **Exercise monitoring/support and hold the final evidence review.** Confirm alert receipt and backup freshness, rehearse incident/restore ownership and manual reconciliation, record owner sign-off, initial limits and immediate stop criteria. Admit real pilot users only after all applicable P0 criteria pass and a separate deployment/pilot authorization is recorded.

This sequence avoids building optional SaaS features before proving an operable, recoverable core. It is not a calendar estimate: external ownership, provider decisions and recovery evidence currently dominate elapsed time.

## 10. GO / NO-GO and evidence that would change it

**Current decision: NO-GO for a real-data controlled pilot.** A local demo with synthetic data on an explicitly disposable environment is a different activity and is not production readiness.

A future **GO** requires a single release packet containing:

- Agreed narrow scope and complete candidate SHA/tree inventory, including the repaired deposit test if included.
- Green hosted results for that candidate, current full workflow evidence and an explicit disposition for all 20 opt-in cases; restricted workflows remain unavailable unless their gates close.
- Exact production migration ledger/schema/ownership/grants and independently verified authenticated application-to-DB TLS.
- Real API JSON health/readiness at `api.trynook.in`, actual staff app at its approved host, and successful scoped operational/auth/tenant acceptance.
- Demonstrated encrypted/off-site backup and isolated restore with current schema/financial consistency, named key recovery, retention and measured/accepted RPO/RTO.
- Working alert delivery, named owner/operator/deputy/support coverage, manual reconciliation and incident stop/recovery procedures.
- If resident access is included: correct resident project/domain, closed F4 and separately authorized delivery/session evidence. If deposits are included: a verified usable staff workflow and role boundaries.
- Final owner authorization referencing those artifacts, time window, bounds and stop criteria.

Another passing deposit run alone would not change this decision. Nor would a Vercel Ready badge, reachable database, generic HTTP 200, signed risk template without controls, or a green CI badge on a different revision.

## Evidence index and durability

Repository sources are linked above or named by exact relative path. Historical evidence read includes `docs/resident-portal/evidence/closure-2026-11-26/{checks.json,integration-skips.txt}`, `RESIDENT_PORTAL_COMPLETION_REPORT.md`, `RESIDENT_PORTAL_PRODUCTION_READINESS.md`, current Renflair owner/adapter documents, `PILOT_TEST_EVIDENCE.md`, `API_DEPLOYMENT_PREP_2026-11-18.md`, backup/deploy-kit documents and CI workflow/runner source. Historical assertions are never silently promoted to current target verification.

Current sanitized audit scratch receipts are `/private/tmp/nook-readiness-{live,checks,unit}-20261201.json`, `/private/tmp/nook-readiness-db-metadata-20261201.log`, the individual check logs named in §4 and the preservation inventory. They are local, mutable and not guaranteed durable; essential outcomes, exact revisions and limitations are embedded in this report. They are not cryptographically signed evidence. No secrets, raw OTP captures or resident records were copied into the report. Public platform/GitHub observations are point-in-time, not promises about future state.

Final preservation check: HEAD unchanged; **0 staged, 8 modified tracked, 1,377 untracked files**. The sole added status path is this report; **zero baseline files changed or disappeared** among the inspected/fingerprinted inventory. Secret-sensitive paths were not content-inspected. All relative report links resolve. `git diff --check` passes. Final free space: **6.676 GiB**. No integration suite was rerun during this audit, and no remaining gate was fixed or activated.
