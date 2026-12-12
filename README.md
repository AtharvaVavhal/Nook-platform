<div align="center">

<picture>
  <source srcset="docs/assets/readme-hero.svg" type="image/svg+xml">
  <img src="docs/assets/readme-hero.png" alt="nook — bed-level inventory across a building's floors. A product of Forge." width="100%">
</picture>

<br>

![Status](https://img.shields.io/badge/status-controlled%20pilot-B54708?style=flat-square&labelColor=171338)
[![CI](https://github.com/AtharvaVavhal/Nook-platform/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AtharvaVavhal/Nook-platform/actions/workflows/ci.yml)
![Milestone 0](https://img.shields.io/badge/Milestone%200-not%20accepted-B42318?style=flat-square&labelColor=171338)
![Phase 3](https://img.shields.io/badge/Phase%203-merged-7657F6?style=flat-square&labelColor=171338)
![Phase 4](https://img.shields.io/badge/Phase%204-merged%2C%20restricted%20features%20off-B54708?style=flat-square&labelColor=171338)
![Production](https://img.shields.io/badge/production-deployed%20for%20pilot-157B55?style=flat-square&labelColor=171338)
![Migrations](https://img.shields.io/badge/migrations-40-7657F6?style=flat-square&labelColor=171338)
![Audit](https://img.shields.io/badge/npm%20audit-no%20high%20severity-157B55?style=flat-square&labelColor=171338)
![Node](https://img.shields.io/badge/Node-24.22.1-7657F6?style=flat-square&labelColor=171338)
![NestJS](https://img.shields.io/badge/NestJS-12.3.2-7657F6?style=flat-square&labelColor=171338)
![React](https://img.shields.io/badge/React-19.3.1-7657F6?style=flat-square&labelColor=171338)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-7657F6?style=flat-square&labelColor=171338)
![Prisma](https://img.shields.io/badge/Prisma-7.10.1-7657F6?style=flat-square&labelColor=171338)
[![Licence](https://img.shields.io/badge/licence-proprietary-625E78?style=flat-square&labelColor=171338)](LICENSE)

# nook

**The hostel and PG management platform.**
Bed-level inventory, immutable financial records, one tenant boundary.

[Overview](#overview) · [Status](#project-status) · [Getting started](#getting-started) · [Development](#development) · [Architecture](#architecture) · [Security](#security-and-data-integrity) · [Documentation](#documentation)

</div>

---

> ### Controlled pilot. Not a launched product.
>
> `main` contains the authentication and inventory foundation, the core operating workflows, the Phase 4
> lifecycle features, the resident portal, digital agreements, security deposits, rent revisions and a
> separate Super Admin console. **It is deployed to production for a controlled pilot** (staff app,
> resident portal, Super Admin console and API). The restricted Phase 4 operations are disabled by default
> in code, and so are billing automation and financial corrections.
>
> **Milestone 0 is not accepted** (as last recorded in the validation documents) and Nook is **not
> launch-ready**. Launch readiness has not been independently verified: see
> [`NOOK_LAUNCH_ROADMAP.md`](NOOK_LAUNCH_ROADMAP.md) and [`NOOK_BLOCKER_REGISTER.md`](NOOK_BLOCKER_REGISTER.md).
> Nothing in this README records an approval, a signature or a test result that has not occurred.

## Overview

A hostel or PG operator knows two things badly: **who is in which bed**, and **who owes what**. Nook is
being built to answer both without a spreadsheet: bed-level inventory on an interactive floor plan, and a
financial record that can be audited rather than argued over.

Three commitments shape the codebase:

| Principle                 | What it means                                                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **The bed is the unit**   | Availability, allocation and occupancy are computed per bed, never per room. Allocation is atomic: the bed is locked and re-checked inside the transaction, so two staff cannot double-book it.                                            |
| **Money is never edited** | Payments, reversals, adjustments and voids are append-only records, enforced by database triggers and by the application role's privileges (no `DELETE` anywhere). A correction is a new record. Amounts are exact decimals, never floats. |
| **No rule is guessed**    | Where a business rule or a restricted operation is not approved, it stays disabled in code and the operation is refused. Transfer execution, assignment adoption and financial correction apply are off until the owner approves them.     |

## Project status

| Area                                                  | State                                                                                                                                        |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Phase 1: property view                                | Accepted with documented limitations (2026-10-28); frontend-only demonstration                                                               |
| Phases 2 and 3                                        | Merged into `main` (pull request #1, 2026-11-07)                                                                                             |
| Phase 4                                               | Merged into `main` (pull request #2, 2026-11-13); transfer execution, assignment adoption and financial correction apply remain **disabled** |
| Resident portal, agreements, deposits, rent revisions | Merged and deployed (pilot)                                                                                                                  |
| Super Admin console                                   | Merged and deployed: read-only figures, customer management, module access, feature flags, capacity limits, system health, backups page      |
| Hosted CI                                             | `quality`, `full-integration` and `pilot-rehearsals` are required on `main` and pass                                                         |
| Milestone 0                                           | **Not accepted**; approval is not verification and the remaining evidence has not been produced                                              |
| Production                                            | **Deployed for a controlled pilot**; encrypted database and photo backups run on a schedule and restore drills have been rehearsed on copies |

Known gaps, as recorded in the roadmap, blocker register and release documents:

- Restoring a production backup has been rehearsed only on isolated copies; a full production recovery has not been exercised
- The invoice scheduler, automatic billing and financial corrections are implemented but switched off in production
- Browser tests for the resident portal run in hosted CI; the wider staff-app browser end-to-end suite runs locally
- Sign-in routes are rate limited per account and per address; there is no general API rate limit yet
- Safari, Firefox, real touch devices, screen readers and a measured contrast audit have not been done
- A digital acknowledgement is not an Aadhaar eSign or a digital signature certificate

## Features

| Area                      | What is built                                                                                                                                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth and account security | Login, sessions, CSRF protection, login throttling, password change, auth audit events; `OWNER` and `PROPERTY_MANAGER` roles behind a default-deny permission layer                                                         |
| Inventory                 | Properties, floors, rooms and beds; interactive floor plan                                                                                                                                                                  |
| Residents                 | Records with tenant isolation; resident profile and stay summary                                                                                                                                                            |
| Enquiries                 | Lead management, follow-ups, archive, conversion to a resident                                                                                                                                                              |
| Bookings                  | Reservations with bed availability and concurrency safety; extensions with a reason and an audit event                                                                                                                      |
| Admissions                | Bed allocation inside a re-checked transaction                                                                                                                                                                              |
| Check-in / check-out      | Lifecycle management with concurrency safety and overstay detection                                                                                                                                                         |
| Finance                   | Invoices, payments with idempotency keys, reversals, adjustments, voids, receipts, outstanding dues, monthly reports                                                                                                        |
| Corrections (Phase 4)     | Request, review and audit workflow; non-financial corrections apply; **financial application is gated off**                                                                                                                 |
| Transfers (Phase 4)       | Preview, history and finance-review records; **execution is disabled**                                                                                                                                                      |
| Security deposits         | Append-only deposit ledger, vacating notices, checkout settlement                                                                                                                                                           |
| Rent revisions            | Per-booking price history that never rewrites past invoices                                                                                                                                                                 |
| Resident portal           | Separate app on its own origin; phone-number OTP sign-in; first-login onboarding with a profile photograph; read access to the resident's own stay, dues and agreements                                                     |
| Digital agreements        | Owner-approved wording, frozen PDF per booking, resident acknowledgement and a tracker                                                                                                                                      |
| Web application           | Owner and property-manager shell: operations, finance, resident profile, agreements, settings                                                                                                                               |
| Super Admin console       | Separate app and principal for the platform team: password plus authenticator-app MFA, recovery codes, fresh MFA for every change; hostels, accounts, module access, feature flags, capacity limits, system health, backups |
| Operations tooling        | CLIs to provision users and platform administrators and reset passwords; release packaging; restore-drill and photo-backup scripts; runbooks                                                                                |
| Backups                   | Encrypted logical database backups and encrypted photo and agreement snapshots on a schedule, with retention and a restore procedure                                                                                        |
| Invoice scheduler         | Implemented and tested; **switched off in production**                                                                                                                                                                      |
| Observability             | Structured JSON logs and request ids; Sentry reporter implemented, off until configured                                                                                                                                     |

The schema has 56 models across 40 migrations. **Out of scope until the owner approves it:** an online
payment gateway, KYC and general document upload, and e-signature (Aadhaar eSign or a digital signature
certificate). SMS and WhatsApp sign-in codes use a configured provider and are refused outside production
in automated runs.

## Architecture

```
 Staff browser ────▶ Staff app (React + Vite)    ─┐
 Resident browser ──▶ Resident portal (React)    ─┼─▶ API (NestJS, /api/v1) ──▶ PostgreSQL 17
 Platform team ─────▶ Super Admin console (React) ─┘   sessions, CSRF, RBAC      tenant-scoped tables,
                       three static builds              modular monolith          triggers, privileges
```

One deployable API, a modular monolith, and three small static front ends (staff, resident, Super Admin), each
on its own origin with its own session cookie and its own principal. Modules own their data and talk through
service interfaces: the core workflows need atomic transactions across related records, which matters far more
than independent deployability for a small team.

| Layer           | Choice              | Version            |
| --------------- | ------------------- | ------------------ |
| Runtime         | Node.js             | `24.22.1`          |
| Package manager | npm (workspaces)    | `11.6.2`           |
| API             | NestJS + TypeScript | `12.3.2` / `5.9.3` |
| Front ends      | React + Vite        | `19.3.1` / `8.3.5` |
| Database        | PostgreSQL          | `17`               |
| ORM             | Prisma              | `7.10.1`           |

**Hosting:** the three front ends on Vercel, and the API, PostgreSQL, the migration job and the two backup
jobs on Railway, on custom domains under one registrable domain so the host-only `SameSite=Strict` session
cookies work. Resident photographs and agreement documents live in a private S3-compatible bucket. Releases
are packaged by `scripts/ops/release.mjs` and recorded in the release runbook. See
[`docs/ops/WEB_API_TOPOLOGY.md`](docs/ops/WEB_API_TOPOLOGY.md) and [`docs/production/`](docs/production/).

## Getting started

### Prerequisites

Node.js `24.22.1` (see `.nvmrc`), npm `11.6.2`, native Homebrew PostgreSQL `17.12`
(`postgresql@17`) and Python 3 (for the repository guard scripts).

**Native PostgreSQL is the primary local development database; Docker is not mandatory.** Use a
dedicated Nook instance bound to loopback port `5433`, with the local database and roles provisioned
before the steps below. See [`scripts/db/README.md`](scripts/db/README.md) for database guidance.
Docker Compose is retained as an **unused fallback**, not part of the standard local startup.

### Run locally

```bash
# 1. toolchain
node --version        # must be 24.22.1
npm  --version        # must be 11.6.2

# 2. locked dependencies
npm ci

# 3. configuration: copy the template, then set values locally (never commit .env)
cp .env.example .env
#    set DATABASE_URL for the dedicated native PostgreSQL 17.12 instance at 127.0.0.1:5433
#    POSTGRES_PASSWORD is used only if the Compose fallback is explicitly selected

# 4. migrations against the already-provisioned native local database (loopback only, port 5433)
npx prisma migrate deploy

# 5. two terminals
npm run dev:api       # http://localhost:3000   (API prefix /api/v1)
npm run dev:web       # http://localhost:5173   (staff app)

# optional, other front ends
npm run dev --workspace @nook/resident   # http://localhost:5174  (resident portal)
npm run dev --workspace @nook/platform   # http://localhost:5175  (Super Admin console)
```

The resident portal and the Super Admin console need extra API settings (their origins, an OTP secret, a
platform MFA key); see `.env.example` and the notes in [`docs/resident-portal/`](docs/resident-portal/) and
[`docs/platform/`](docs/platform/). The console is switched on only when `PLATFORM_WEB_ORIGIN` is set, and
customer management only when `PLATFORM_MANAGEMENT_ENABLED=true`.

Health endpoints: `GET /api/v1/health` and `GET /api/v1/health/database`. The database check reports a
generic status and never returns connection details.

> **Port 5433 is deliberate for local development.** `5432` may belong to an unrelated PostgreSQL on your machine. Never point
> this project at it. Before a migration or a seed, check the URL with
> `python3 scripts/db_guard.py [URL]` (it defaults to `$DATABASE_URL`). It only parses the URL, never
> connects, and accepts only the loopback `nook_dev` or `nook_test` database on port 5433.

**Unused Compose fallback:** if explicitly selected instead of the native instance, the retained
configuration uses `postgres:17.11-alpine` and `127.0.0.1:5433:5432`. Set `POSTGRES_PASSWORD` and a
matching `DATABASE_URL` locally before using `docker compose up -d postgres`. The native instance and
fallback cannot both listen on host port `5433`; do not start the fallback alongside the native instance.

### Create a first local user

There is no public sign-up. Users are provisioned by an operator script that prints a temporary password
once. Point it at your **local** database:

```bash
export MIGRATOR_DATABASE_URL='postgresql://nook:<password>@127.0.0.1:5433/nook_dev'
node --import tsx scripts/ops/provision-user.ts \
  --confirm-target 127.0.0.1:5433/nook_dev \
  --email owner@example.com --name "Local Owner" --role OWNER --create-org "Local Hostel"
```

`--confirm-target` must repeat the database as `host:port/database`; it guards against running the
script against the wrong database.

## Development

| Command                                 | What it does                                         |
| --------------------------------------- | ---------------------------------------------------- |
| `npm run dev:api` / `dev:web`           | Start the API or staff app in watch mode             |
| `npm run build`                         | Production build, every workspace                    |
| `npm test`                              | Unit tests, every workspace (no database needed)     |
| `npm run typecheck`                     | TypeScript across the workspace                      |
| `npm run lint` / `format:check`         | ESLint / Prettier                                    |
| `npm run prisma:validate`               | Validate the schema, no connection needed            |
| `npm run test:integration -w @nook/api` | Database-backed API suites (needs an isolated DB)    |
| `npm run job:invoices -w @nook/api`     | Run the monthly invoice scheduler once (after build) |
| `npm run verify:migration`              | Verify the initial migration                         |
| `npm run verify:secrets`                | Baseline secret scan across the repository           |
| `npm run verify:scope` / `test:scope`   | Phase scope verifier and its own tests               |

### Testing

- **Unit tests** need no database: `npm test`. They also need **OpenSSL 3.x first on `PATH`**:
  `pg-tls-proxy.test.ts` mints an already-expired certificate with `openssl x509 -req -days 0`, which OpenSSL 4.x and
  macOS's LibreSSL reject. The test checks this up front and says so. CI uses `ubuntu-latest` (OpenSSL 3.x). On macOS
  with Homebrew, use the keg without changing the system or default OpenSSL:

  ```bash
  PATH=/opt/homebrew/opt/openssl@3/bin:$PATH npm test
  ```

- **Integration tests** run against a disposable PostgreSQL provisioned by the CI scripts; point them only
  at an isolated database, never at one that holds data you care about. Without Docker, provision one natively
  by following the addendum in `apps/api/test/integration/PHASE_2B_PROVISIONING_PLAN.md` (server timezone must
  be UTC; port must not be 5432 or 5433).
- **Resident portal browser tests** run in CI against a synthetic local API: `npm run test:browser --workspace @nook/resident`.
- **Browser end-to-end** for the staff app (real Chrome, Vite, Nest and a disposable tmpfs PostgreSQL in Docker):

  ```bash
  NOOK_ALLOW_DISPOSABLE_INTEGRATION_DB=1 node --import tsx scripts/qa/ui-readiness-disposable.mjs full regression
  ```

  Screenshots go to `docs/ui-readiness/evidence/<phase>`; set `NOOK_UI_AUDIT_PHASE` to a scratch path to
  keep them out of the repository.

- **CI** (`.github/workflows/ci.yml`) runs the required jobs: `quality` (scope guard, typecheck, lint,
  Prettier, unit tests for every app, resident browser tests, build, schema validation, secret scan,
  dependency audit), `full-integration` (the database integration suites on PostgreSQL 17) and
  `pilot-rehearsals` (restore and permission checks, migration failure rehearsal).

## Project structure

```
apps/api            NestJS API: auth, inventory, resident, enquiry, booking, admission, checkin,
                    finance, corrections, transfer, agreement, resident-auth, resident-self,
                    registration, platform (Super Admin), controls (modules and limits), jobs,
                    observability, database
apps/web            React + Vite staff app: login, operations shell, finance shell, floor plan, agreements
apps/resident       React + Vite resident portal: OTP sign-in, onboarding, stay, dues, agreements
apps/platform       React + Vite Super Admin console: overview, hostels, controls, health, backups
prisma/             schema.prisma and migrations
scripts/            CI scripts, QA and end-to-end harnesses, ops CLIs and release packaging, secret
                    scan, scope verifiers, database guard
docs/               milestone and phase documents, ops runbooks, release documents, UI readiness,
                    project handbook
marketing/          brand assets and campaign artwork
.github/workflows/  CI definition
```

## Security and data integrity

- **Tenant isolation.** Every table is tenant-scoped with composite keys, and the integration suites
  assert cross-tenant isolation.
- **Authentication.** Server-side sessions with opaque tokens, scrypt password hashing, CSRF double-submit,
  persistent login throttling per account and per source address, and host-only
  `HttpOnly; Secure; SameSite=Strict` cookies in production. Residents sign in with a phone-number code; the
  Super Admin console is a separate principal with mandatory authenticator-app MFA, short sessions and a
  fresh second factor for every change.
- **Authorization.** A default-deny permission layer; `OWNER` and `PROPERTY_MANAGER` for staff, a separate
  resident principal, and a separate platform principal. Any other role is refused everything. Optional modules
  and capacity limits are enforced in the API, not only in the interface.
- **Immutable records.** Payments, reversals, adjustments, voids and audit events are append-only. The
  application role has no `DELETE` privilege on any table and no `UPDATE` on audit and void records.
- **Gated financial logic.** Rent calculation, automated billing, payment allocation order, deposit
  deduction, refunds and final settlement are not applied beyond what the owner has signed off.
  Unapproved rules are tracked in [`NOOK_BLOCKER_REGISTER.md`](NOOK_BLOCKER_REGISTER.md) and the owner
  decision documents under [`docs/phase-4/`](docs/phase-4/).
- **Secrets never enter the repository.** `.env` is never committed; `.env.example` holds local-only
  placeholders; `VITE_*` values are public by definition and must never carry a secret. A committed secret
  is revoked and rotated; deleting it in a later commit is not sufficient.

## Documentation

| Document                                                                             | What it covers                                                                                               |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| [`docs/nook-complete-project-handbook-v1/`](docs/nook-complete-project-handbook-v1/) | The complete product and engineering handbook: 121 pages, 25 chapters, plus 42 pages of technical appendices |
| [`docs/MILESTONE_0_SCOPE.md`](docs/MILESTONE_0_SCOPE.md)                             | What Milestone 0 includes and excludes                                                                       |
| [`docs/MILESTONE_0_VALIDATION.md`](docs/MILESTONE_0_VALIDATION.md)                   | Executed checks, exit codes and the remaining acceptance blockers                                            |
| [`docs/nook-phase-3/`](docs/nook-phase-3/)                                           | Phase 3 scope register, check-in/check-out and finance plans                                                 |
| [`docs/phase-4/`](docs/phase-4/)                                                     | Phase 4 specifications, owner decisions required, and evidence                                               |
| [`docs/ops/`](docs/ops/)                                                             | Runbooks: web and API topology, observability, backup and restore, invoice scheduler                         |
| [`docs/platform/`](docs/platform/)                                                   | The Super Admin console: design, security model, controls and release plans                                  |
| [`docs/resident-portal/`](docs/resident-portal/)                                     | The resident portal: sign-in, onboarding, registration and launch runbook                                    |
| [`docs/production/`](docs/production/)                                               | Production deployment kit, role and privilege matrix, deployment runbook                                     |
| [`docs/release/`](docs/release/)                                                     | Pilot release readiness and the backup/restore verification procedure                                        |
| [`docs/ui-readiness/`](docs/ui-readiness/)                                           | UI implementation and readiness record                                                                       |
| [`NOOK_LAUNCH_ROADMAP.md`](NOOK_LAUNCH_ROADMAP.md)                                   | Planning-only launch roadmap; nothing in it has been executed                                                |
| [`NOOK_BLOCKER_REGISTER.md`](NOOK_BLOCKER_REGISTER.md)                               | Launch blockers (`BLK-nn`)                                                                                   |

Current results always live in the validation and release documents, not in this README. The scope
verifier is a local static guardrail; it is not a substitute for runtime, security or financial tests.

## Brand

Nook is **wordmark-led**. The primary logo is the lowercase wordmark; the standalone symbol is the
lowercase `n` monogram, drawn from the identical vector path, not a redrawn lookalike. The letterforms are
closed vector paths and reference no font, so the product's eventual typeface cannot break the logo.

|     | Midnight Indigo | Nook Violet | Soft Lavender | Pure White | Primary Text |
| --- | --------------- | ----------- | ------------- | ---------- | ------------ |
|     | `#171338`       | `#7657F6`   | `#F4F1FF`     | `#FFFFFF`  | `#26233D`    |

Masters, the manifest they are checksummed against, and the full guidelines live in
[`docs/nook-complete-project-handbook-v1/`](docs/nook-complete-project-handbook-v1/) and
[`marketing/brand/`](marketing/brand/). Do not retype the wordmark in a font, recolour it outside the
palette, or add a gradient, shadow or outline to it.

> **The name is not cleared.** Trademark clearance and domain ownership are unverified, and public brand
> launch is blocked pending review of the Nook / Nooks conflict. Treat `nook` as a working product name.

## Licence

This is proprietary software. Copyright (c) 2026 Forge. All rights reserved. No licence is granted to
use, copy, modify, distribute or host the code or the brand assets without a separate written agreement
with Forge. See [`LICENSE`](LICENSE).

<br>

---

<div align="center">

<sub>A product of</sub>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/forge-lockup-dark.png">
  <img src="docs/assets/forge-lockup-light.png" alt="Forge" width="150">
</picture>

</div>
