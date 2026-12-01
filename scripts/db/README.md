# Local database and role provisioning

## Local development

The primary local development database is **native Homebrew PostgreSQL 17.12**
(`postgresql@17`). Docker is not required. Use a dedicated Nook instance on
loopback port `5433`; do not target an unrelated server on `5432`.

Provision the local database and roles before applying migrations. Set
`DATABASE_URL` locally for that native instance; `POSTGRES_PASSWORD` is only a
Compose initialization setting and does not create or alter native roles.
Before any development migration or seed, validate the intended URL with
`python3 scripts/db_guard.py [URL]`. This parser does not connect and permits
only loopback `nook_dev` or `nook_test` on port `5433`.

Docker Compose remains an **unused fallback**, with image
`postgres:17.11-alpine` and mapping `127.0.0.1:5433:5432`. It is not a startup
requirement. Do not run the fallback alongside the native instance on the same
host port.

Integration databases are separate from the development cluster. Follow the
[native provisioning addendum](../../apps/api/test/integration/PHASE_2B_PROVISIONING_PLAN.md#addendum-native-macos-provisioning-without-docker-executed-2026-11-30)
for an isolated PostgreSQL 17.12 instance on port `5434`; the integration guard
refuses development ports `5432` and `5433`.

The legacy [`seed_milestone_3c_fixtures.sh`](../seed_milestone_3c_fixtures.sh)
is container-specific: it uses a hard-coded repository path and container name,
`docker exec`, and the container's internal PostgreSQL port `5432`. It is not a
native setup or seed procedure; its behavior is unchanged.

## Role provisioning

Role provisioning is deliberately separate from Prisma migrations because roles
are cluster-scoped and may not exist on a fresh database.

The provisioning operator must use an approved migrator role to own the nine
Phase 2 tables. The runtime application role must own no tables and receive only
the reviewed least-privilege grant matrix. Runtime access to `audit_events` is
limited to `INSERT` and `SELECT`; runtime `UPDATE` and `DELETE` are not granted.
Business-table deletion and session deletion are not granted by default.

No production role names, passwords or credentials are stored in this repository.
The exact non-audit grant matrix, role names and secret-delivery procedure must
be reviewed before execution. See [provision_roles.sql](./provision_roles.sql)
for the non-executable review template.
