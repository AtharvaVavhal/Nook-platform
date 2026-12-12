# Super Admin V2.5d — automated backup reporting

Status: built and tested locally. Not deployed. No production migration has been run. Awaiting release approval.

The backup jobs now report how each run went to the Nook API, and the Backups page, System health and the Overview show what was
reported. Nothing about how backups are made, encrypted, verified, retained or restored has changed.

## Architecture

```
 nook-backup (cron 20:30 UTC)                       nook-photo-backup (cron 21:00 UTC)
 ┌───────────────────────────────┐                  ┌──────────────────────────────┐
 │ supervisor (Python, PID 1)    │                  │ photo-backup.ts backup       │
 │  ├─ START report ─────────────┼──┐               │  ├─ START report ────────────┼──┐
 │  ├─ runs the job (bash)       │  │               │  ├─ creates the snapshot     │  │
 │  │    leaves facts in its     │  │               │  └─ FINISH report ───────────┼──┤
 │  │    state dir (name, size,  │  │               └──────────────────────────────┘  │
 │  │    digest, checks)         │  │   HTTPS, per-job bearer token (best effort)     │
 │  └─ FINISH report ────────────┼──┤                                                 │
 └───────────────────────────────┘  ▼                                                 ▼
                         POST /api/v1/internal/backup-reports   (writes only, no read route)
                           authenticate → validate → idempotent upsert
                                      │
                               table backup_runs  ◄──── GET /platform/backups  (platform session, MFA)
                                      │                 System health, Overview (same freshness code)
                                      ▼
                          Super Admin console (shown in IST)
```

The jobs never wait on the API for anything that matters: reports are sent with short timeouts, at most two attempts, and
whatever happens the job's exit status, notifications, files and retention are exactly what they were.

## The report contract (schema version 1, at most 4 KB)

| Field                      | Meaning                                                                                                                      |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`            | `1`                                                                                                                          |
| `runId`                    | 8–64 characters `A-Za-z0-9_-`, unique per run, chosen by the job                                                             |
| `type`                     | `DATABASE` or `OBJECT_STORAGE`; must match the job's token                                                                   |
| `phase`                    | `START` or `FINISH`                                                                                                          |
| `startedAt`                | UTC time the run began. Not in the future, not older than 3 days                                                             |
| `trigger`                  | `SCHEDULED` or `MANUAL`, only when the job is told which (`BACKUP_RUN_TRIGGER`); otherwise left out and shown as Unknown     |
| `completedAt`, `status`    | FINISH only: `SUCCESS` or `FAILED`. Duration is worked out by the API                                                        |
| `sizeBytes`, `objectCount` | Encrypted size; objects in a snapshot (0 is 0, left out is Unknown)                                                          |
| `artifactReference`        | The artifact's name, letters, digits and `._-` only: no path, no address                                                     |
| `artifactSha256`           | SHA-256 of the **encrypted artifact** (the job's own digest). Not the migration-history hash                                 |
| `encryption`               | `ENCRYPTED`, `FAILED`, `NOT_CHECKED`                                                                                         |
| `integrity`                | `VERIFIED`, `FAILED`, `NOT_CHECKED`                                                                                          |
| `failureCategory`          | One of a fixed list (guard refused, dump or encryption failed, publication failed, timeout, …). Raw error text is never sent |

Unknown fields are refused. A `SUCCESS` report needs `encryption: ENCRYPTED` and no failed check. The photo job has no integrity
check of its own, so it reports `NOT_CHECKED` and the console says "Integrity not checked by the job" rather than "verified".

## Authentication and abuse protection

- Two tokens, one per job: `BACKUP_REPORT_TOKEN_DATABASE` and `BACKUP_REPORT_TOKEN_OBJECT_STORAGE` on the API; the matching
  `BACKUP_REPORT_TOKEN` (and `BACKUP_REPORT_URL`) on each job. Each is a random 32+ character value.
- A token is valid only for its own `type`: the database job's token on a photo report is refused (403), so one job cannot write
  or replace the other's history, even with the same run id.
- They are not platform credentials, database passwords or backup keys, and open one route that only writes. They are separate
  from the age recipients and can be rotated independently (set the new value on the API and the job, redeploy both).
- Compared in constant time, against both tokens. If either is missing, short, or the two are equal, no token is accepted.
- Route-level limits: 20 refused attempts per minute per address (then 429), 60 reports per minute per job, bodies over 4 KB
  refused (413) and over the server's body limit refused before parsing.
- The supervisor never passes the token to the backup job; it is read from standard input by a short-lived child.
- Logs carry the type, run outcome and refusal code only; never a token or a body.
- Reading history needs a platform administrator session with MFA, like every platform page. There is no read route for the jobs.

## Idempotency and ordering

One row per `(backup_type, run_id)`. START inserts once; a repeat does nothing. FINISH completes a running row, or creates the
finished row if START never arrived. A finished row is never overwritten: the same FINISH again is accepted as a duplicate, a
different one is refused (409). A START after FINISH changes nothing. Old requests (start over 3 days ago) cannot be replayed.

## What counts as successful, current, overdue

Separate facts are kept and shown: latest execution, last successful backup, encryption result, integrity result, restoration
evidence, and reporting freshness. A successful upload is not a successful restore.

| State                       | When                                                                                   |
| --------------------------- | -------------------------------------------------------------------------------------- |
| Successful and current      | the latest run succeeded and the slot that is due has a run marked `SCHEDULED`         |
| Successful, trigger unknown | as above, but the only successful run in the window has no trigger marker              |
| Running                     | latest run started under 2 hours ago and has not finished                              |
| Latest backup failed        | latest run failed (an older success is shown beside it, never instead)                 |
| Backup overdue              | the due slot (60 minutes after its scheduled time) has no successful run in its window |
| No completion report        | a run started more than 2 hours ago and never finished                                 |
| Not reported                | nothing has ever been reported                                                         |

Only a run marked `SCHEDULED` covers a scheduled slot. A successful run with no marker that began inside the slot's window
(15 minutes before to 60 minutes after) is shown as **Successful, trigger unknown**: the backup exists, but nothing confirms the
scheduler started it. A `MANUAL` run never counts towards a slot. The trigger cannot be known reliably today, so both jobs
normally show the unknown-trigger state.
The same functions (`backup-freshness.ts`) feed the Backups page, System health and the Overview.
A job that dies before it can report shows as Overdue or No completion report; a reporting outage does not mark a good backup failed.

## Database change

Migration `20261216090000_backup_runs`: one new table `backup_runs` (run id, type, status, trigger, start and completion times,
duration, encrypted size, object count, artifact reference and digest, integrity and encryption results, failure category,
reported-at, schema version), with check constraints, a unique `(backup_type, run_id)`, and indexes for recent runs and last
success. Additive: no existing row, column or migration changes (41 migrations; earlier checksums untouched).

Permissions: `nook_app` `SELECT, INSERT, UPDATE` (no `DELETE`); `nook_backup` `SELECT` only. `grants.sql` needed no edit; it derives
from the table list. Backup guard: the migration-ledger hash changes (41 migrations).

Retention: about two rows a day. The console shows 90 days. Rows older than 400 days may be removed by an operator as the
migrator: `DELETE FROM backup_runs WHERE started_at < now() - interval '400 days';`. Nothing runs this automatically.

## Files changed (main ones)

- Schema and migration: `prisma/schema.prisma`, `prisma/migrations/20261216090000_backup_runs/`, generated client.
- API: `apps/api/src/backup-reporting/` (input validation, freshness, service, controller, TypeScript client); `apps/api/src/platform/backups.service.ts`, `system-health.service.ts`, `insights.controller.ts`.
- Jobs: `docs/production/deploy-kit/backup/backup.sh` (supervisor reports, job leaves facts), `scripts/ops/photo-backup.ts`.
- Console: `apps/platform/src/operations.tsx`, `insights.tsx`, `admin.css`.
- Contracts: migration manifest, ledger counts, schema catalog, scope file, restore-verify and ACL scripts, test lists.

## Tests

| Check                                                                 | Result                                                                                                                                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend unit tests                                                    | 996 passed, 0 failed                                                                                                                                                                                                                                                                                                                                                      |
| Integration (32 files, throwaway PostgreSQL, production grant script) | 678 passed, 0 failed, 21 skipped (the same 21 as main)                                                                                                                                                                                                                                                                                                                    |
| Reporting security (integration)                                      | valid report; missing, wrong and prefix tokens; cross-job attempt; platform session is not a credential; malformed, oversized, stale, impossible reports; duplicate, conflicting, out-of-order and missing-start reports; database constraints; one job cannot touch the other's history; rate limiting; no token or body in logs                                         |
| Reporting reliability (the real backup script, local receiver)        | success reports the real artifact name, size, digest and checks; API down, hanging, refusing, wrong address: the backup is still published, exit 0, one warning; failed backup reported FAILED with a fixed category and the failure alert still sent; heartbeat failure after publication reported FAILED with the published artifact; the token never appears in output |
| Existing backup suites (89 tests)                                     | pass unchanged against the changed script                                                                                                                                                                                                                                                                                                                                 |
| Console                                                               | platform app 36 tests; browser rehearsal with seeded synthetic runs passes (empty, current, failed with older success, filters, paging, mobile)                                                                                                                                                                                                                           |
| Static                                                                | type-check, lint, formatting, scope guard 18/18, secret scan, CI manifest checks                                                                                                                                                                                                                                                                                          |

## Migration rehearsal

On 2026-12-12 the 9 December production backup was decrypted into a throwaway local database and deleted afterwards. Both pending
migrations (`…platform_controls`, `…backup_runs`) applied: 41 finished, 0 unfinished; every existing table identical; the new
tables empty; `nook_app` can insert and update `backup_runs` but not delete; `nook_backup` is read-only; `verify_privileges`
clean; a second run finds nothing pending. Ledger hash for 41 migrations (new `BACKUP_EXPECTED_MIGRATIONS_SHA256`):
`f6a125400ed6abbf79f73eefb5da8a7014de09a606645b94c225f27d9985ba75`.

## Deployment plan (needs release approval)

Production is at 40 migrations (V2.5c). Stay out of 20:00–21:00 UTC. Do not change schedules, encryption recipients or retention.

1. **Fresh backup**: `railway cron run` for `nook-backup`; confirm it published and the job's own checks passed. Take a read-only data fingerprint.
2. **Migrate** with `release.mjs migrate <sha> --confirm`. Check 41 finished, 0 unfinished.
3. **Grants**: run `grants.sql` as the migrator, require `verify_privileges.sql` to return nothing and the ACL check `violations 0`.
4. **Guard**: set `BACKUP_EXPECTED_MIGRATIONS_SHA256` on `nook-backup` to the hash above, in the same window. Until then its next run refuses to start.
5. **Credentials**: generate two random 32+ character tokens on the owner's machine (never printed or committed). Set
   `BACKUP_REPORT_TOKEN_DATABASE` and `BACKUP_REPORT_TOKEN_OBJECT_STORAGE` on `nook-api`.
6. **Deploy the API** (`release.mjs api <sha> --confirm`). Without the job settings nothing changes. Check the 27 API checks and that the new route answers 401 to an unauthenticated call.
7. **Deploy the admin site** (`release.mjs platform <sha> --confirm`). The Backups page shows "Not reported" until jobs report.
8. **Update the jobs, one at a time.** Set `BACKUP_REPORT_URL=https://api.trynook.in/api/v1/internal/backup-reports` and the job's own
   `BACKUP_REPORT_TOKEN` on the service, then redeploy it: photo job with `release.mjs photo-backup <sha> --confirm`; the database
   job from `docs/production/deploy-kit` at the same commit (the service builds `backup/Dockerfile`; package it with `git archive`
   and `railway up --path-as-root`, as in earlier releases, and re-check the 13 existing variables are unchanged).
   The public HTTPS address is the verified default. Railway private networking is not used: the API listens on IPv4 only
   (`0.0.0.0`) and private reachability from the job services has not been verified.
9. **Controlled runs**: `railway cron run` for both jobs. Confirm in the job logs and in `backup_runs` that each reported a START
   and a FINISH with the real size, and that the console matches the job log exactly. Run a deliberate reporting failure
   rehearsal only in the isolated test environment, never against production.
10. **Verify**: 27 API checks, existing data fingerprint unchanged (only `backup_runs` rows added), next scheduled runs report.

## Rollback

Everything is additive and the jobs work without reporting.

- **Stop reporting**: unset `BACKUP_REPORT_URL` and `BACKUP_REPORT_TOKEN` on a job and redeploy; the job behaves as before.
- **Jobs**: redeploy the previous commit's `deploy-kit` (database job) or `release.mjs photo-backup <previous sha>`; both run without any reporting setting.
- **API**: `release.mjs api <previous sha>`; the old API ignores the new table and has no reporting route (jobs' reports then fail quietly).
- **Admin site**: redeploy the previous Vercel deployment. The old Backups page shows "Not reported".
- **Database**: nothing to undo; leave the table. Do not roll back the backup guard hash unless the schema is also restored.
- Rotate a reporting token independently of any encryption key: set the new value on the API and the job, redeploy both.

## Remaining risks

- The trigger (scheduled or manual) is Unknown unless the job is told; so a run in the scheduled window is labelled as such and never counted as a confirmed scheduled run.
- A job that cannot start at all (bad settings) sends no report; the console shows Overdue.
- Reporting depends on the public API address; if the API is down the jobs still back up and the console shows Overdue then No report.
- The photo job has no integrity check of its own.
- Restore drills are still written by hand; the page labels them so and names the backup each one tested.
- Signed-in verification of the new pages in production needs an administrator and was not done by the assistant.

## Scope approval

Repository owner, 2026-12-12 (explicit approval in conversation): the backup-reporting endpoint, the `backup_runs` table and
migration, the reporting additions to both backup jobs, and the Backups page, System health and Overview changes described above.
