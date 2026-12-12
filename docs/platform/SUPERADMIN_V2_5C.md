# Super Admin V2.5c — platform controls and system health

Status: built and tested locally. Not deployed. No production migration has been run. Awaiting release approval.

V2.5c adds the controls a platform administrator needs before subscriptions (V2.6): which modules a hostel has, which
features it can see, and how much it may grow, plus honest health and backup views.

## What it does

| Area            | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Module access   | Per hostel. Core modules (Resident management, Room and bed management, Rent management) cannot be switched off. Digital agreements and Resident portal can. Complaints and maintenance, Nook Gate, Connect, Payments and Insights show "Coming soon" and cannot be switched on.                                                                                                                                   |
| Feature flags   | A typed registry in code (`apps/api/src/controls/registry.ts`). Global state Off / Pilot / Beta / On, plus a per-hostel override. Precedence: hostel override, then global state, then the registry default. Pilot and Beta reach only hostels given an explicit "on". A flag has no effect until the feature it names reads it, and code asks only after authentication, tenant and financial checks have passed. |
| Capacity limits | Contracted beds (the existing `bed_capacity` column), maximum properties, maximum staff accounts. Empty means unlimited. Usage is shown next to each limit.                                                                                                                                                                                                                                                        |
| System health   | Real checks with a 3 s timeout and a 30 s cache: API, PostgreSQL, staff, resident and admin sites, object storage, notification provider. Status, response time, last checked, last success. No uptime percentage is ever shown.                                                                                                                                                                                   |
| Backups         | Read-only. Schedules, next run, retention, recorded restore drills. See "What the console cannot see".                                                                                                                                                                                                                                                                                                             |

## Enforcement (backend)

- **Modules.** `AccessGuard` checks the hostel's entitlement for the route's permission (`PERMISSION_MODULE`) after
  authentication and the role check. Resident portal eligibility (`PORTAL_ELIGIBLE`) includes the module, so sign-in codes,
  new sessions and live sessions all stop together. Agreement acceptance by a resident also needs the agreements module.
- **Limits.** `LimitsService.assertCanAdd` runs inside the transaction that creates the bed, property or staff account. A
  per-hostel advisory lock serializes those creations from every route (staff app and platform), so two requests cannot
  both take the last slot. Only new records are refused. Lowering a limit below current use deletes nothing and blocks no
  operation on existing records. A bulk room request and its dry run both check the total number of beds.
- **Staff count.** Active memberships of active users. Disabling an account frees a slot; re-enabling takes one.

## Security

Every change is a platform route with the `sensitive` stage: platform session, exact origin, CSRF token, a second factor
confirmed in the last five minutes, server-side validation and a written reason (5–300 characters). All routes sit behind
`PLATFORM_MANAGEMENT_ENABLED`. Each change writes one audit row in the same transaction: administrator, hostel (or none for
a global flag), what it was, what it became, the reason, and the time. A change that alters nothing writes nothing.

## Database (additive)

Migration `20261215090000_platform_controls`:

- `organizations`: `disabled_modules text[] NOT NULL DEFAULT '{}'`, `feature_overrides jsonb NOT NULL DEFAULT '{}'`,
  `property_limit integer`, `staff_limit integer`, with check constraints. Every existing hostel keeps every module and has
  no limit.
- `platform_feature_flags (key, state, updated_at, updated_by_admin_id)`: global state, one row per changed flag.
- Configuration history uses the existing `audit_events`; there is no history table.
- No existing row is rewritten. The runtime role gets `SELECT, INSERT, UPDATE` on the new table like any application table;
  no `DELETE`. Backup role: `SELECT` only. Backup guard: the migration ledger hash changes (40 migrations).

## What the console cannot see

The backup jobs run in their own Railway services. The database backup is on that service's volume; photo backups go to a
separate bucket. The API holds no credential for either, by design. So the console cannot show the last successful backup,
its age or its size, and says "Not reported" instead of guessing. It shows what is known: the schedules (database 20:30 UTC =
02:00 IST; photos and agreements 21:00 UTC = 02:30 IST, both read from Railway on 2026-12-12), the retention each job is set
to, and restore drills that people ran and recorded in `backups.service.ts`.

**Follow-up for V2.5d:** have each backup job report its result (time, size, checksum status) to the API with a signed
request, store it in `audit_events`, and show it here. That needs a change to the backup jobs and is not part of this slice.

## Tests

| Check                                                                         | Result                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend unit tests                                                            | 962 run; the 6 that failed were tests pinning the old portal-eligibility shape (4, updated) and the release-packaging check, which passes once the change is committed                                                                                                                                                                                                                                                 |
| Integration (32 files, throwaway PostgreSQL, production grant script)         | 669 passed, 0 failed, 21 skipped (the same 21 as CI on main)                                                                                                                                                                                                                                                                                                                                                           |
| New integration tests                                                         | module enforcement per hostel; core and coming-soon refusal; flag precedence; limits for properties, beds (single, bulk, dry run) and staff accounts; limits lowered below use; 10 simultaneous bed requests fill exactly the 3 free slots; platform and staff app racing for the last property slots; step-up, CSRF, origin and session checks on every new route; health and backups content; resident portal switch |
| Platform app unit tests                                                       | 29 passed                                                                                                                                                                                                                                                                                                                                                                                                              |
| Browser rehearsal (real API, real browser, production CSP, synthetic hostels) | passes with management on and off; walks module off/on, flag, per-hostel override, limits, health, backups, overview; checks the database and audit rows after each change                                                                                                                                                                                                                                             |
| Static checks                                                                 | typecheck, lint, formatting, scope guard (18/18), secret scan, CI manifest checks                                                                                                                                                                                                                                                                                                                                      |

## Migration rehearsal

Run on 2026-12-12 against the 9 December production backup, decrypted into a throwaway local database and deleted
afterwards (nothing written to disk, no production contact): 39 migrations restored; `prisma migrate deploy` applied
`20261215090000_platform_controls` alone; 40 applied, 0 unfinished; every pre-existing table has identical row counts and
content hashes; the one hostel has empty defaults; `grants.sql` then `verify_privileges.sql` report no violation; the
application role holds `SELECT, INSERT, UPDATE` on the new table and the backup role `SELECT`; a second run finds nothing
pending. New ledger hash for `BACKUP_EXPECTED_MIGRATIONS_SHA256`:
`672bf701b0c4414170a54a75c8f0d077307565c854a30c15db1b8b2f00321e31`.

## Deployment plan (needs release approval)

1. Merge the pull request after CI passes. Avoid the 20:00–21:00 UTC backup window.
2. Confirm the latest database backup is under 24 hours old. Take a read-only data fingerprint.
3. Migrate with the official `nook-migrate` service (`release.mjs migrate <sha> --confirm`). Check 40 applied, 0 unfinished.
4. Apply `grants.sql` as the migrator and require `verify_privileges.sql` to return no rows.
5. In the same window set `BACKUP_EXPECTED_MIGRATIONS_SHA256` on `nook-backup` to the hash above. Until then the next backup
   run refuses to start.
6. Deploy the API (`release.mjs api <sha> --confirm`), then the admin site (`release.mjs platform <sha> --confirm`).
7. Verify: the 27 API checks, a signed-in look at the new pages, the data fingerprint unchanged, and the next scheduled backup
   succeeded.

**Rollback.** The migration only adds. The previous API image (`6a1fe7b`) runs correctly on the new schema, so a bad API
release is undone by redeploying it. The previous admin site is `dpl_9zfhbQtUeKttw6yPWCATJjunjxkM`. To turn the controls off
without a deploy, unset `PLATFORM_MANAGEMENT_ENABLED`. Nothing needs undoing in the database; leaving the new columns is
harmless. If the backup guard was changed, put the old hash back only together with an API rollback and a restored schema.

## Remaining risks

- The console cannot show backup results until the backup jobs report them (V2.5d).
- Switching Resident portal off ends residents' sessions for good; switching it on lets them sign in again.
- `bed_capacity` is now a hard limit. No existing hostel has one set (checked in production on 2026-12-12), so none is
  affected; the hostel form's field is relabelled "Contracted beds".
- Health "last success" is per API process and resets on restart.
- Notification delivery is not probed (probing would send a message).
- A feature flag does nothing until the feature it names reads it. Two reserved flags exist so the mechanism can be tried.

## Scope approval

Repository owner, 2026-12-12 (explicit approval in conversation): the module, feature-flag, capacity-limit, system-health
and backup-monitoring work described above; one additive migration; the Super Admin redesign; one front-end dependency
(`lucide-react` 0.545.0, already used by the staff app) in `apps/platform`.
