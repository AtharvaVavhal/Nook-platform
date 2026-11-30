# api.trynook.in: preparation for Stages P1 to P6 (2026-11-18)

INTERNAL. Local file, not committed. Contains no secret values. **Nothing in this document has been executed against production.** Every
production step below sits behind its own approval gate; approving one gate does not approve the next.

Evidence for the local rehearsals is in the session report. The tools used are listed at the end.

## Findings that change the plan

| #   | Finding                                                                                                                                                                                                                                                                                                                                                                | Status                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| F1  | `nook_cred.py run-sql` ran `grants.sql` and `verify_privileges.sql` in database `postgres`, not `nook` (hard-coded `-d postgres`). Against production `grants.sql` would have failed safe (relation missing, nothing granted); `verify_privileges.sql` would have produced misleading output.                                                                          | **Fixed** in the local file `~/.nook-secrets/tools/nook_cred.py` (`db='nook'`). |
| F2  | `provision.sql` revokes PUBLIC access only on `nook`. `nook_app` (and `nook_backup`) can still connect to `postgres` (and `railway`). Confirmed on a PostgreSQL 17.11 rehearsal. The integration guard in this repo refuses such a runtime role.                                                                                                                       | **Open.** Proposed: `REVOKE CONNECT ON DATABASE postgres, railway FROM PUBLIC` in P1. Touches `postgres-17` default access only; needs explicit approval. |
| F3  | `grants.sql` is explicit and there are no default privileges (`pg_default_acl` is empty). Every future migration that adds a table leaves `nook_app` without access until `grants.sql` is re-run and `verify_privileges.sql` returns 0 rows.                                                                                                                          | By design. Keep; do **not** add `ALTER DEFAULT PRIVILEGES` (it would grant UPDATE on append-only tables). |
| F4  | `nook_cred.py` does not use the Keychain. Secrets are 0600 files in `~/.nook-secrets/<dir>`. `keychain_helper.swift` is only used by `scripts/seed_milestone_3c_fixtures.sh`, which is hard-wired to `/Users/atharva/Downloads/nook`, `nook-postgres-1`, `nook_test`, and expects a compiled `scripts/keychain_helper` that is not in the repo. | The helper itself is correct (below). The seed script was not run. |
| F5  | `~/.nook-secrets/production/` now exists (created 08:01 IST today, six 0600 files: three passwords, three verifiers). **It was not created by this session** and `nook_cred.py` was rewritten at the same minute (adds session logging guards). The contents were not read. Production has no Nook role or database, so nothing was provisioned from them. | **Needs your confirmation** that this was your own or an intended session. |
| F6  | `prisma.config.ts` and `main.ts` import `dotenv/config`; the root and `apps/api` `.env` point at `nook_dev`. Any local Prisma or API run must set `DATABASE_URL` explicitly and `DOTENV_CONFIG_PATH=/dev/null`.                                                                                                                                                     | Followed throughout. |
| F7  | `scripts/qa/transfer-race.test.ts` (committed) has 6 ESLint errors, so root `npm run lint` fails. CI lints only `apps/api`, `apps/web`, `scripts/ci`, which pass.                                                                                                                                                                                                      | Not changed (committed file). |
| F8  | `GET /api/v1/health` returns `scope: "milestone-0"` (stale label).                                                                                                                                                                                                                                                                                                      | Cosmetic. Not changed. |
| F9  | The opt-in test `performance evidence: ...` hard-codes the CI role `nook_ci_full_runtime`; it fails anywhere else when `NOOK_PERFORMANCE_EVIDENCE=1`. `auth` and `inventory` integration tests need the fixture user from `scripts/ci/seed-fixtures.js` (13 failures until seeded). `corrections` has a non-idempotent test: a second run on the same database fails. | Environmental; documented in the run instructions below. |

## Stage P1: roles and database (not executed)

Preconditions: this document reviewed; F2 decision made; F5 confirmed; credentials generated into a directory outside the repository.

1. Read-only re-check (`q.py`): no `nook` database, no Nook role, `hostnossl ... reject` active, postmaster start time recorded.
2. `python3 ~/.nook-secrets/tools/nook_cred.py provision --dir ~/.nook-secrets/production --exec railway:postgres-17`.
   The tool sets session-only logging guards first (`log_min_error_statement = panic`, `pg_stat_statements.track = none`) and
   **refuses to continue if they are not effective**; only SCRAM verifiers travel to the server. Rehearsed on 17.11 with
   `pg_stat_statements` preloaded: exit 0.
3. Read-only verification: three roles `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`; database `nook` owned
   by `nook_migrator`; PUBLIC has no CONNECT on `nook`; `nook_app` and `nook_backup` hold CONNECT and USAGE on `public` only.
4. **Password-manager hold point.** Stop. The owner stores the three passwords (from the 0600 files) in the password manager and
   confirms. Do not set any Railway variable, run a migration or grant anything before that confirmation.
5. Not touched: `Postgres` (PostgreSQL 18), its volume, any Docker volume.

## Stage P2: migrations, grants, verification (not executed)

Needs a `nook-migrate` service (no public domain) with `MIGRATION_DB_*`, `DB_CA_PEM`, `DB_CERT_SHA256`; it runs
`scripts/ops/migrate-with-tls-proxy.ts` (pins CA and leaf, refuses plaintext). Rehearsed locally in this session without TLS:
24 migrations applied by `nook_migrator`; the 24-migration TLS-proxy path was rehearsed in earlier sessions.

1. Backup gate: a fresh database holds no data, so a backup is not a precondition for the first migration; it is for every later one.
2. `prisma migrate deploy` then `migrate status` ("up to date").
3. `nook_cred.py run-sql --exec railway:postgres-17 --file docs/production/deploy-kit/grants.sql` (twice: it converges).
4. `... --file docs/production/deploy-kit/verify_privileges.sql`: **0 rows**. Rehearsed: 0 rows after grants; an injected `DELETE`
   grant was reported as `UNEXPECTED DELETE`; re-running `grants.sql` restored 0 rows.

## Stage P3: first owner and organization (not executed)

`scripts/ops/provision-user.ts` run with `MIGRATOR_DATABASE_URL` (migrator role, TLS) and `--confirm-target host:port/nook`:
`--role OWNER --create-org "<name>" --email <owner e-mail> --name "<owner name>"`. Needs the real owner e-mail, name and
organization name from you. The temporary password prints once on the operator's terminal; capture it to a 0600 file, never to a log.
Rehearsed: wrong target refused, duplicate refused, one organization, one user with forced password change, one OWNER membership,
one `auth.user.provisioned` audit event. Because the database host is private, this must run where the private network is
reachable (the `nook-migrate` service), not from the laptop.

## Stage P4: API service (not executed)

| Item            | Value                                                                                                                                  |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Service         | `nook-api`, same region as `postgres-17` (`asia-southeast1-eqsg3a`), GitHub source, no volume                                          |
| Build           | `npm ci && npm run build --workspace @nook/api` (generated Prisma client is committed; Node `>=24.22.1 <25`)                            |
| Start           | `sh scripts/ops/start-api.sh` (writes the CA from `DB_CA_PEM`, then `exec node apps/api/dist/main.js`; refuses to start without it)     |
| Health check    | `/api/v1/health` (liveness). `/api/v1/health/database` is readiness and must not gate restarts.                                        |
| Networking      | private only to the database: host `postgres-17.railway.internal:5432` (SAN-covered; **never an IP**). Generated public hostname first. |

Variables (names only; values live in the platform; set with `railway variable set --stdin`, one key per call, `--skip-deploys` until
the last one):

| Variable                    | Value / rule                                                                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_ENV`                   | `production`                                                                                                                                   |
| `WEB_ORIGIN`                | `https://app.trynook.in` (exactly one origin)                                                                                                  |
| `TRUST_PROXY_HOPS`          | measured, not guessed (runbook section 7). Railway edge = 1; add 1 if the Cloudflare record is proxied                                         |
| `LOG_LEVEL`                 | `info`                                                                                                                                         |
| `DATABASE_URL` (secret)     | `postgresql://nook_app:<pw>@postgres-17.railway.internal:5432/nook?sslmode=verify-full&sslrootcert=/tmp/db-ca.pem` (or `verify-ca` + `uselibpqcompat=true`) |
| `DB_CA_PEM`                 | root CA certificate, SHA-256 `56:D9:CD:3B:...:26:04:FB` (public)                                                                               |
| `CORRECTION_RECEIPT_SECRET` | secret, at least 32 random characters, generated once                                                                                          |
| Unset on purpose            | `CORRECTIONS_FINANCIAL_APPLY_ENABLED`, `BILLING_SCHEDULER_ENABLED`, `SENTRY_DSN`                                                               |
| Never on the API            | superuser URL, migrator URL                                                                                                                    |

Production-mode start rehearsed locally: refuses a non-TLS remote `DATABASE_URL`, refuses a missing `TRUST_PROXY_HOPS`, starts and serves
as `nook_app`. **Not yet exercised: a Node connection to Railway with `verify-full` and the pinned CA through the real service.**

## Stage P5: api.trynook.in (not executed)

1. Add the custom domain `api.trynook.in` to `nook-api`. Railway displays the exact CNAME target and any verification record; use only those.
2. Create that record at the DNS provider (Cloudflare is expected; **not inspected**). Start DNS-only (grey cloud) so Railway can issue the certificate; decide on proxying afterwards and re-measure `TRUST_PROXY_HOPS`.
3. Wait for Railway to report the certificate issued; verify with `scripts/ops/verify-api.mjs` (certificate trust, hostname, expiry, TLS 1.2+, HTTP not served).

## Stage P6: final verification

| Area                       | Where it is proven                                                                                                                                          |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API health, DB connectivity | `verify-api.mjs` (live); `/health` and `/health/database`                                                                                                   |
| Authentication             | `verify-api.mjs` with `VERIFY_EMAIL`/`VERIFY_PASSWORD` (sign-in, cookie flags, forced-password-change gate, logout, session death); `auth.integration`        |
| Authorization              | `verify-api.mjs` (401 matrix, CSRF, Origin, CORS); `permission-layer.test`, `corrections.security.test`                                                      |
| Tenant isolation           | `inventory.integration` ("Organisation A ... Organisation B cannot access it"), `cross-origin`, `uuid-params` (disposable database only)                      |
| Booking and bed allocation | `booking.integration`, `checkin.integration`, `lifecycle.integration`, `hostel-scale.integration` (disposable database only)                                  |
| Finance and invoices       | `finance.integration`, `invoice-scheduler.integration`, `corrections.integration` (disposable database only)                                                  |
| Error handling             | `verify-api.mjs` (404, malformed JSON, bad id, no internals); `observability.integration`                                                                    |
| Production logging         | one JSON line per request with request id, user and organization id; zero secrets, cookies or URLs in 141 log lines in the local production-mode run         |

The functional suites write rows, so they must never run against production. A live functional pass needs a separate, approved test organization.

## Tools and how the local evidence was produced

- Disposable PostgreSQL 17.11 (Debian) containers on tmpfs, no Docker volumes, removed afterwards; volume list identical before and after.
- Integration: `env -i` with `NOOK_ALLOW_DISPOSABLE_INTEGRATION_DB=1`, runtime and migrator roles, CI grant matrix, then `node scripts/ci/seed-fixtures.js`, then
  `node --import tsx --test --test-concurrency=1 test/integration/*.integration.test.ts` on a **freshly created** database.
- `scripts/ops/verify-api.mjs` (new, uncommitted): read-only; exit 0 only if every check passes.
