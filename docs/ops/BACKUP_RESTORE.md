# PostgreSQL backup and restore (Railway) — P0 #3

> **Status: restore readiness is NOT established.**
> No restore drill has been executed. Railway's backup settings have not been inspected (this repository has no Railway
> configuration and no access to the Railway account was used). Nothing in this document may be read as "backups are
> enabled" or "restore works" until section 10 is filled in with real evidence.

> **Architecture decision (2026-12-01): Nook uses Railway for database hosting AND backups. AWS S3 is not part of the
> approved architecture.** The backup tooling uses no object-storage client.

## 1. What is known and what is not

| Question                                                        | Answer today                                                                                                                                                                                   |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Are Railway volume backups enabled for the production database? | **Unknown.** Do not assume. Check the PostgreSQL service's _Backups_ tab (section 3.1).                                                                                                        |
| Which Railway plan, region, PostgreSQL major version?           | **Unknown** plan and region. Required target: PostgreSQL **17.11**, database `nook`, intended service `postgres-17`; not observed in this task. Legacy PostgreSQL 18 is out of scope.          |
| Does Railway offer point-in-time recovery for this service?     | **Documented for Postgres, but not shown to apply to this service**: Railway documents that PITR needs a major-version tag such as `:17`; the required target pin is `:17.11` (not inspected). |
| Is there an independent copy of the data outside Railway?       | **NOT VERIFIED.** No account was inspected. This design provisions no off-Railway copy (section 2.1).                                                                                          |
| Has a backup ever been restored?                                | No production or encrypted-artifact restore verified. Historical raw synthetic stream only (section 12).                                                                                       |

### 1.1 What Railway documents about backups

Checked public documentation on 2026-12-01; no account access. **Documentation-verified does not mean enabled or tested for Nook.**

[Railway volume backups](https://docs.railway.com/volumes/backups):

- All volume content is covered by incremental copy-on-write snapshots, including database files; not database-level exports.
- Configure schedules in the service Backups tab; automatic enablement is NOT VERIFIED.
- Daily: every 24 hours, kept 6 days; weekly: every 7 days, kept 27 days; monthly: every 30 days, kept 89 days.
- Restore stages a replacement volume at the original service mount. Deployment redeploys that service; the previous volume remains unmounted with newer backups. Recovery stays within the same project/environment.
- Manual backups have a 50%-of-volume-capacity limit; wiping a volume removes its backups.
- Downloadable snapshot archives, PostgreSQL consistency guarantees, plan eligibility and Nook settings: **NOT VERIFIED**.

[Railway PITR](https://docs.railway.com/volumes/point-in-time-recovery) separately documents PostgreSQL WAL/base backups,
roughly four weeks of history, and recovery into a sibling service. Enablement creates storage, changes variables and redeploys.
Minor pins are unsupported: **do not enable PITR or retag the required 17.11 service under this task**. Compatibility,
archive health and coverage for Nook: **NOT VERIFIED**. PITR uses a Railway bucket through an S3-compatible protocol;
it is outside this no-S3 implementation.

[Railway cron](https://docs.railway.com/cron-jobs) documents UTC scheduling, terminating jobs and skipped overlapping runs.
[Volumes](https://docs.railway.com/volumes) document persistent mounts and file downloads. Their combination for this job,
mount permissions and retrieval are **NOT VERIFIED**. [Railway Buckets](https://docs.railway.com/storage-buckets) expose an
S3-compatible API and lack lifecycle configuration, versioning and object locks; they are not selected here.

## 2. Strategy: two Railway layers, and what they do not cover

A backup held by the same provider, in the same project, as the database cannot protect against losing that project or
that provider. The architecture is therefore explicit about what each layer covers:

1. **Layer 1: Railway-native.** Volume backups on a schedule (daily at least, weekly and monthly as the plan allows) and
   a manual backup before each release and migration, subject to capacity. PITR is deferred because of the required
   minor-version pin (section 1.1). These are future operator actions, not authorized execution steps for this task.
2. **Layer 2: proposed encrypted logical backups on a separately approved Railway volume.** A cron service (`deploy-kit/backup/`) runs
   `pg_dump` as the read-only role, encrypts the stream with `age` (public keys only), and writes the artifact and its
   manifest to a volume mounted on that service only, keeping 14 daily, 8 weekly and 12 monthly artifacts. A second
   volume is **not** automatically independent: it lives in the same project and the same provider (section 2.1).

**Native snapshots alone are insufficient** for the proposed retention and database-level recovery. Retain the logical
backup and age restore tools for these needs, but keep the job disabled: no destination has been approved or tested.
`BACKUP_STORAGE_APPROVAL` records the exact reviewed project/environment/service/volume/mount decision; it is an operator
attestation, not API validation. `BACKUP_DIR` must equal Railway's provided `RAILWAY_VOLUME_MOUNT_PATH` and be a mount.
The unmounted test override accepts only loopback database hosts.

Logical restores go to a **new, separate database**. Native snapshot restore redeploys its original service; it does not
provide that isolation. Rehearse it only on a synthetic throwaway service in a separately authorized task. Do not present
native snapshots as a way to restore into another service. No production recovery is authorized here.

### 2.1 Which failure each layer protects against

| Failure                                    | L1 volume backups                                  | L1 PITR (if eligible)   | L2 dumps on a separate volume                  | Operator copy downloaded off Railway |
| ------------------------------------------ | -------------------------------------------------- | ----------------------- | ---------------------------------------------- | ------------------------------------ |
| Bad query, application bug, bad migration  | within snapshot history                            | if eligible and healthy | if a good dump exists                          | outside this design                  |
| Logical corruption noticed days later      | within retention                                   | within ~4 weeks         | within retention                               | within its own retention             |
| Need one table or one database back        | no (whole volume)                                  | no (whole service)      | **yes**                                        | yes                                  |
| Database volume wiped / storage corruption | wipe loses snapshots; corruption recovery untested | not shown               | conditional on separate volume surviving       | outside this design                  |
| Database service deleted by mistake        | NOT VERIFIED                                       | NOT VERIFIED            | conditional on backup service/volume surviving | outside this design                  |
| Backup volume lost or wiped                | n/a                                                | n/a                     | no (but the live DB remains)                   | yes                                  |
| Railway project or account lost            | no                                                 | no                      | **no**                                         | **yes**                              |
| Railway platform incident                  | NOT VERIFIED                                       | NOT VERIFIED            | shared provider risk                           | outside this design                  |

The off-Railway column illustrates a failure-domain gap, not a storage recommendation or approved location. No off-Railway
artifact store is selected. A separate Railway volume may survive loss of the database volume, but does not establish
independent disaster recovery. Project/account loss, provider outage and a compromised Railway operator remain risks.

## 3. Configuration to apply and record (production; done by an operator, not by this repository)

### 3.1 Layer 1 checklist

- [ ] Backups tab of the PostgreSQL service: schedule **daily** enabled; weekly and monthly enabled if the plan allows.
- [ ] Retention **read from the dashboard and recorded** (compare the reference in section 1.1): daily **_ / weekly _** / monthly \_\_\_.
- [ ] Manual backup taken (name support NOT VERIFIED) before each release and each migration (`pre-release-YYYY-MM-DD`).
- [ ] Who can restore or delete backups in the Railway project: \_\_\_ (least privilege; at least two owners).
- [ ] A restore of a Layer 1 backup into a new volume has been tried once on a **throwaway** service (section 10), and
      the recorded behaviour of newer backups after a restore matches reality.
- [ ] PITR remains deferred under the 17.11 constraint; do not change the image to enable it.
- [ ] All future Railway operations require a separate authorization; none were performed for this patch.

### 3.2 Layer 2 design (prepared, disabled, not verified on Railway)

- Approved source: PostgreSQL 17.11, `nook` on intended `postgres-17`; leave legacy PostgreSQL 18 untouched.
- One proposed Railway cron service with a separately approved volume. No destination is selected and no schedule is
  activated. `BACKUP_STORAGE_APPROVAL` remains an operator attestation; mount detection is not independence proof.
- PostgreSQL 17 custom-format `pg_dump --serializable-deferrable --no-owner --no-acl`, streamed directly into age with
  public recipients only. The source connection uses verified TLS and a cleared environment, as `nook_backup`.
- Preflight rejects missing schema, unfinished/empty migration ledgers, release-fingerprint mismatch, violations from
  the unchanged `verify_privileges.sql`, and unexpected ownership, memberships, write or administrative capabilities.
  The additional capability check is universal for the read-only identity; there is no second application grant matrix.
- Build context is `docs/production/deploy-kit`, Dockerfile `backup/Dockerfile`. The image copies the approved verifier
  unchanged beside the backup script. Python 3 supports hashing, atomic publication and retention.
- A kernel file lock (`flock` on `.nook-backup.flock`) serializes writers on one host (6.8). IDs combine UTC time with 128 random bits. Each tier holds
  `nook-<stamp>-<id>/nook-<stamp>-<id>.dump.age` and its `.manifest.json`. A complete pair is flushed and renamed from a
  private `.pending.*` directory on the same filesystem. Existing destinations are rejected; no successful pair is replaced.
- UTC schedule proposal: daily, with a weekly copy on Sunday and monthly copy on the 1st. Cron/mount behavior remains
  NOT VERIFIED. Each tier publishes independently; a later tier failure leaves earlier complete pairs intact and sends
  no heartbeat. This is not an all-tiers transaction.
- Capacity: 34 retained pairs at default counts, plus incoming copies, manifests and growth headroom. A full volume fails
  closed. Completed pairs are immutable to normal publication, but the writer can still prune its own backups.
- Time limits and signals: see 6.8.
- Crash handling: ordinary failures remove only this invocation's pending data. A hard kill can leave pending
  ciphertext; the kernel releases its lock. The next run reports the unfinished run and proceeds. Never treat pending
  directories as backups.
- A heartbeat is sent only after publication and retention succeed, and a failure notice after any handled failure. Both
  addresses are required outside the rehearsal. The service behind them is not provisioned (6.8).

## 4. Recovery objectives and retention (proposed — the owner must ratify)

| Objective                           | Proposal                                                                                      | Basis                                                                                                     |
| ----------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **RPO** (data you may lose)         | **24 hours** for a full loss; shorter if you restore a Railway backup taken that day          | Daily backups, no PITR                                                                                    |
| **RTO** (time to a working service) | **4 hours** for the pilot                                                                     | Estimate. **Replace with the measured time from a drill**; the drill report records each step's duration. |
| Retention, Layer 2                  | 14 daily, 8 weekly, 12 monthly (local logic present; operational retention NOT VERIFIED, 4.1) | Cost versus the need to notice slow corruption                                                            |
| Retention, finance records          | Per Indian statutory requirements; **the owner's accountant confirms the period**             | Not decided here. GST treatment is itself still pending.                                                  |

RPO 24 hours means up to a day of payments, bookings and check-ins can be lost. The owner needs a way to reconstruct a
lost day (paper receipts, UPI statements, WhatsApp messages). Section 6.4 covers the reconciliation.

### 4.1 Retention: what Railway supports, what this repository implements, and what is verified

**Railway-native retention cannot meet the proposed 14 daily / 8 weekly / 12 monthly policy.** Railway's volume backups
have the fixed windows in section 1.1; the documented schedules do not provide 14 / 8 / 12. Layer 1 retention is
whatever the dashboard shows on the day it is configured, and that is what section 10 must record.

**Layer 2 contains local count-based 14 / 8 / 12 logic; operational retention is NOT VERIFIED** (`backup.sh`, `BACKUP_KEEP_DAILY`, `_WEEKLY`, `_MONTHLY`):

- Every run writes a daily artifact. A run on a Sunday (UTC) also writes a weekly copy; a run on the 1st (UTC) also writes
  a monthly copy. A missed Sunday means no weekly copy that week: the schedule must run daily and the heartbeat must alert.
- After the new artifact is verified, each tier written in that run keeps the new complete pair plus the newest N-1 other valid pairs and deletes older ones
  with their manifests. Only complete, recognized backup directories with matching artifact hashes and sizes are pruned; unrelated or incomplete entries are retained, and never the one
  just written (even if the clock went backwards). A tier that was not written in a run is not pruned.
- **Status: implemented and unit-tested with real temporary files** (`apps/api/test/backup-tooling.test.ts`), **not
  verified on Railway** (volume mount, permissions, cron behaviour) and not observed over time. This is count retention, not
  a guarantee of calendar coverage: missed schedules leave gaps and multiple daily runs shorten the daily window.

Consequences to accept or change (**REQUIRES OWNER DECISION**):

- The job holds write **and delete** access to its own backup volume. A compromised job could delete the Layer 2 copies.
  Mitigations: the job holds no credentials other than the read-only database role and public keys; Railway volume backups
  of the backup volume itself (a Layer 1 schedule on that volume); and restricting project membership. An off-Railway copy is outside this design.
- The volume must hold up to 34 artifacts plus headroom (section 3.2); a full volume makes the job fail, which the missing
  heartbeat must surface. Pruning runs only after a successful write, so a full volume is not self-healing.
- If the dedicated volume is not approved, leave the job disabled. Do not substitute Railway Buckets or an arbitrary directory.
- Deployment gate: approve the exact destination; rehearse cron + mount + artifact retrieval on synthetic Railway data;
  verify real age backup/restore; verify recovery after simulated database-volume loss. No such verification occurred here.
- Retention runs under the writer's filesystem permissions; there is no immutable or independent retention principal.
  Only the tests' newly created synthetic files may be pruned during this task.

Release migration fingerprint: generate SHA-256 from the reviewed release's migration directory names, sorted in byte order,
one per line with a trailing newline. Set `BACKUP_EXPECTED_MIGRATIONS_SHA256` to that value independently of the database.
The job compares finished, non-rolled-back ledger names against it and rejects missing, extra or duplicate names.
Migrations and backups must not overlap; a preflight cannot prevent a migration starting afterwards.

Principals (all inside Railway; none is shared with another service):

| Principal               | Holds                                                                                      | Must not hold                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| `nook-backup` service   | `nook_backup` password, `DB_CA_PEM`, `AGE_RECIPIENTS` (public keys), its own volume        | The app `DATABASE_URL`, migrator or superuser credentials, any `age` private key |
| Railway project members | Dashboard access to the services and volumes (least privilege; at least two owners)        | Shared credentials; the `age` private keys                                       |
| Restore operator        | Railway CLI access to download artifacts, an isolated PostgreSQL 17, the `age` private key | Write access to the production database                                          |

## 5. Encryption and credential handling

Backups contain residents' personal data and the full financial ledger. They are as sensitive as the database itself.

- **Encrypted before they touch a disk or leave the machine.** The drill script pipes `pg_dump` straight into
  `openssl enc -aes-256-cbc -pbkdf2 -iter 600000` with a passphrase read from a **file** (mode `600`, at least 24
  characters). No plaintext dump is ever written. The passphrase is never on a command line, in the environment of a
  long-lived process, or in the repository.
- **Integrity.** `openssl enc` does not authenticate. The script records a SHA-256 of the encrypted file and re-checks it
  before decrypting; the real integrity proof is a successful restore plus the comparison in section 8. For Layer 2,
  prefer an authenticated tool such as `age` (needs installation approval; not present on this machine).
- **Passphrase custody.** Held in the owner's password manager **and** a second sealed copy held by a second person. If
  every copy is lost, every backup is unreadable: this is a single point of failure to manage deliberately. Rotate it
  when someone with access leaves; old backups need the old passphrase, so keep a record of which passphrase protects
  which date range.
- **Database credentials.** Passed to the tools through libpq environment variables (`PGPASSWORD` and friends), taken
  from environment variables you name; never as arguments (visible in `ps`), never printed, never committed. The drill
  script prints only `host:port/database`. Use a **read-only role** for backups and the migrator/admin role only to
  create a drill database.
- **In transit.** `sslmode=require` (or stricter) on every connection that leaves a private network.
- **Where restores run.** Treat any restored database as production data: scratch or cloud, access limited to named
  people, no copies on laptops without the owner's say-so, and **delete drill databases and dumps when the drill is
  reviewed** (section 8.5).

### 5.1 Layer 2 artifact integrity: exactly what is and is not checked

`backup.sh` publishes each artifact/manifest pair inside a unique directory under `daily/` (and `weekly/`, `monthly/` when due). Publication uses a same-filesystem directory rename; pending directories are not recovery points.

| Question                                                               | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Which checksum is calculated?                                          | The hex SHA-256 of the **encrypted** artifact, computed over `age`'s output stream before the bytes reach the volume. It is printed once to stdout (`NOOK-ARTIFACT-DIGEST v1 ...`, section 5.2) and copied into the manifest, which also records the byte count, object path, `server_version`, `migrations` and UTC stamp.                                                                                                                                                                              |
| Which checksum is verified, and where?                                 | **At write time:** the staged file on the volume is re-hashed and must equal the stream digest before the directory is renamed into place (section 15 has the interruption table). This does not prove the dump is restorable, and a read right after a write can come from cache. **At restore time:** `scripts/ops/restore-age-artifact.sh` requires the artifact to match both the manifest and the operator's `--expected-sha256` before decrypting. Nothing re-verifies stored artifacts over time. |
| Is the manifest signed or authenticated?                               | **No.** It is a plain JSON file next to the artifact.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Does `age` authenticate who wrote the artifact?                        | **No.** `age` encryption to a public key is authenticated against corruption, but anyone who knows a public key (they are not secret) can create a valid artifact that the matching private key will decrypt.                                                                                                                                                                                                                                                                                            |
| What can an attacker with **write** access to the backup volume do?    | Replace or add artifacts with self-consistent manifests, or delete them. A replacement is refused at restore **only if** the operator supplies a digest recorded outside the volume (section 5.2). A restore of a malicious `pg_dump` archive can run attacker-chosen SQL as the restoring role.                                                                                                                                                                                                         |
| What can an attacker with only the `nook_backup` database password do? | Read the database (that is the role's purpose). They cannot write to it or to the backup volume.                                                                                                                                                                                                                                                                                                                                                                                                         |
| What does the restore check give us?                                   | With a properly recorded digest: refusal of corrupted, truncated, mismatched or substituted artifacts. With a digest taken from the volume or manifest: corruption detection only, no defence against a malicious writer.                                                                                                                                                                                                                                                                                |

Other mitigations remain **recommendations only** (not implemented, not tested): restore only into an isolated cluster
whose credentials cannot reach production; keep the private keys offline with two custodians; and, if the owner wants
authenticity, design signing separately. No signing scheme is introduced here.

### 5.2 The trusted artifact digest

**Status: NOT CONFIGURED. This is an open gate: until the record below exists and has been rehearsed, no artifact has a
trusted digest.**

After a recovery point is published in `daily/`, the job prints one line to stdout:

```
NOOK-ARTIFACT-DIGEST v1 name=<artifact file name> bytes=<size> sha256=<64 hex digits>
```

The same bytes are used for the weekly and monthly copies. Printing the line does **not** by itself create a trust anchor.

Required operator workflow (manual; to be set up before production use):

1. In the deployment platform, stdout of the `nook-backup` run is expected to appear in that service's logs. Do not
   redirect or copy it to the backup volume. Whether Railway keeps these logs, for how long, and who can alter or remove
   them is **NOT VERIFIED**.
2. After each run, and well within the log retention period, a named record keeper copies the whole line, with the run
   time, into a record **outside Railway and outside the backup volume**: a store that keeps history and that neither the
   backup job nor volume writers can change. The owner must choose it. A file in the backup store is not such a record.
3. A second person can read the record. Entries are added, never edited.
4. At restore time, look up the line by artifact file name **in that record** and pass its `sha256` to
   `--expected-sha256`.
5. A missing digest line, a missing record entry or two different entries for one name means that artifact is
   **untrusted**. Choose another recovery point and treat the gap as an incident.

**Never take the digest from the manifest**, and never compute it from the stored artifact: both let whoever replaced the
artifact choose the "trusted" value.

What this does and does not protect against:

| Actor                                                              | Effect                                                                                                                                                 |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Writes the volume after the record was made                        | Substitution is refused at restore                                                                                                                     |
| Writes the volume before the record was made                       | Cannot change the printed digest; substitution is still refused                                                                                        |
| Controls the backup job, its image or its environment              | Can print a digest for malicious bytes. **Not protected**                                                                                              |
| Railway project member who can deploy the service or add log lines | May be able to present a false line before it is recorded. **Not protected** unless the record keeper checks that the line came from the scheduled run |
| Can edit the external record                                       | Can approve any artifact. **Not protected**                                                                                                            |

## 6. Restore procedures

Golden rules: restore into a **new** database; never overwrite production in place; keep the broken database until the
restored one is verified; write down what you did.

### 6.1 Rehearsal / verification restore (no incident)

Use the drill (section 8). It never touches the source except to read it.

### 6.2 A few rows or one table were damaged or deleted

1. Restore a logical artifact into a new isolated PostgreSQL 17 database. Native volume recovery follows section 1.1 and is not a fork.
2. Find the rows in the restored copy (read-only queries).
3. Apply the correction to production with a **reviewed SQL script** run in a transaction, after a fresh manual backup.
   Invoices, payments, voids and the correction/transfer history tables are immutable by trigger (audit events are append-only by privilege: the runtime role has INSERT and SELECT only): do not try to bypass them; correct
   through the application's own correction paths (reversal, credit, void) wherever one exists.
4. Record the change (what, why, who approved) in the incident log.

### 6.3 The database or the Railway service is lost or unusable

1. Declare the incident (section 7). Put the API in maintenance (stop the service or return 503) so nothing writes to
   a half-restored database. **Keep the invoice scheduler disabled.**
2. For a logical restore, prepare a **new isolated PostgreSQL 17** environment. Do not delete the old one yet.
3. A Layer 2 artifact may only be decrypted by `scripts/ops/restore-age-artifact.sh` (section 6.5), with the digest from
   the external record (section 5.2). Do not run `age` and `pg_restore` on the artifact by hand: that skips the digest and
   identity checks. The script loads only into an isolated, disposable local cluster. To reach a replacement production
   service, follow section 6.6 after the script reports PASS. Section 6.6 was rehearsed locally with synthetic data only
   and **needs the owner's approval before it is used**.
4. Roles: `pg_dump` does not carry roles or passwords, and Layer 2 dumps are taken with `--no-owner --no-acl`. Recreate the
   three roles with `deploy-kit/provision.sql`, restore as `nook_migrator`, re-apply `deploy-kit/grants.sql` and require
   `deploy-kit/verify_privileges.sql` to return zero rows (section 6.5 does this for a drill). Use the approved SQL files as the only privilege authority; do not maintain a second matrix in this runbook.
5. Check the migration state is what the application expects (`_prisma_migrations` lists every migration as finished)
   **without running any migration** during recovery.
6. Run the verification (section 9) against the restored database. Stop if anything differs from the backup's source,
   with the single documented exception below.

   **Known difference after a logical restore.** One line of `restore-verify.sql` output is expected to differ:

   ```
   source    constraint|resident_deposits.resident_deposits_money_valid|9d1018a52518849ae945a9481ab709ba
   restored  constraint|resident_deposits.resident_deposits_money_valid|535bb146c5781161df512a37755c4004
   ```

   PostgreSQL 17 flattens one nested pair of `AND`s when it re-reads the printed definition. Evidence (2 December 2026,
   PostgreSQL 17 on macOS): both expressions gave the same TRUE/FALSE/NULL result for all 6,561 combinations of NULL,
   NaN and boundary values; a deliberately weakened copy differed in 230; the restored form was unchanged by a second
   dump and restore; the constraint stayed validated. Accept it only if the constraint name and **both** hashes match
   exactly. Any other value, any other line, or a changed migration for this table means stop. The comparison is not
   altered to hide it, so `restore-drill.sh` still reports it.

7. Point `DATABASE_URL` (runtime role) at the new database, deploy/restart the API, run the smoke test (sign in, read an
   invoice, record nothing).
8. Revoke every session (`sessions.revoked_at`), because the restored `sessions` table may contain sessions that were
   valid at backup time.
9. Re-enable the invoice scheduler only after the owner confirms the data and after a `--dry-run`.
10. Keep the old database read-only until the incident is closed.

### 6.4 After any restore to an earlier point: reconcile the gap

Everything recorded between the backup and the incident is gone. For each hostel: list payments received, bookings made,
residents added and check-ins/outs since the backup time (UPI/bank statements, receipt books, messages), re-enter them
through the application, and have the owner sign off the reconciliation. Never fabricate historical receipt snapshots or
void records; re-enter payments as new payments with their real received date.

### 6.5 Restoring a Layer 2 (`.dump.age`) artifact into an isolated drill database

Use `scripts/ops/restore-age-artifact.sh` for age artifacts. The separate legacy live-source OpenSSL drill below is not an
artifact reader. **The complete age-encrypted path remains NOT VERIFIED with real tools.**

Disposable target preparation is a future synthetic-only operation under separate authorization, not production setup:

1. Prepare a fresh PostgreSQL 17 worker with no production data or credentials and no sensitive host resources. Disable
   TCP (`listen_addresses` empty) and use a private, owned mode-700 Unix socket directory named
   `nook-disposable-<UUID>`. Start it with an operator-chosen `nook.disposable_cluster_id=<UUID>` setting. These settings
   belong only to that disposable worker. Provision the approved roles using unchanged `provision.sql`.
2. Record its `pg_control_system()` system identifier independently at preparation time. Supply `--cluster-id` and
   `--disposable-id`; the tool does not auto-trust a server's returned identifiers. Run the client under the socket
   server's dedicated OS account (`PGREQUIREPEER`). Protect the worker's filesystem and network; a database name alone
   is never a sandbox. Real worker isolation remains a deployment/rehearsal gate.
3. Supply separate variables `DRILL_ADMIN_URL` (disposable provisioner) and `DRILL_RESTORE_URL` (direct `nook_migrator`).
   URL shape: `postgresql://<user>:<password>@/postgres?host=<encoded-private-socket>&port=<port>`.
   No TCP hostname, arbitrary connection options or remote override is accepted. Never use production credentials.
4. Supply an artifact, mandatory manifest and mode-600 private identity. The identity path must be absolute, without `.` or
   `..`, outside this checkout of the repository (other checkouts and worktrees are not detected; keep keys out of all of
   them), with no symlinked parent other than a root-owned one, and on macOS without ACL allow entries. The tool parses manifest
   JSON once, rejects duplicate/missing/extra fields and wrong types, validates size/hash/version/timestamp/object and
   positive migration count, then hashes the ciphertext. **`--expected-sha256` is mandatory for `plan` and `run`** (exactly 64
   hex digits, upper or lower case, given once): take it from the external record of the job's `NOOK-ARTIFACT-DIGEST v1`
   line (section 5.2). **Never take the digest from the manifest** or from the stored artifact. The snapshot digest must equal it _and_ the manifest; there is no fallback to the manifest digest. Old valid
   six-field manifests remain readable.
5. Run `plan` with `--target-db nook_restore_drill_<name>`, `--confirm-target <canonical-socket>:<port>/<target>`, and a new
   `--out-dir`. Plan is offline. For `run`, additionally supply `--yes-create-database`.

Every database child receives a cleared environment and explicit endpoint, database and login parameters. Target probes
verify the disposable UUID, private socket, disabled TCP and server process identity; provisioning/cleanup additionally
check the recorded system identifier. Restricted-owner probes reject elevated attributes or memberships. Provisioning
uses the separate local administrator; archive restoration authenticates directly as `nook_migrator` with no `--role`
escalation path. The approved grants and verification SQL also run in separate processes as that owner, not as administrator.
No additional application roles or privilege matrix are introduced.

Database/schema access follows `provision.sql`; the owner applies `grants.sql` and requires `verify_privileges.sql` to
return zero rows. The restored finished migration count must match the manifest and no unfinished migrations may remain.
No migration is run. Row-level correctness, financial invariants and application behavior need separate verification.

The ciphertext is consumed from an **unlinked private snapshot**, not from the artifact pathname: the artifact is opened once
with `O_NOFOLLOW`, copied into a nameless file in a validated private directory (`NOOK_RESTORE_TMPDIR`, else `TMPDIR`, else
`/tmp`; it needs room for one extra copy of the artifact), hashed _from that snapshot_, compared with the digest fixed during
validation and the mandatory external `--expected-sha256`, and only then given to `age` as its standard input. The identity
file is opened relative to its verified parent descriptor and read through that descriptor (own file, mode 0600, one link,
at most 8 KiB). Validation and decryption are separate processes: each opens and checks it this way, and a content hash
binds the second read to the first. `age` receives the bytes as `-i /dev/fd/N` on an inherited pipe that is filled while
`age` runs. The snapshot is hashed
again after `age` exits. A source that changes size/time while being copied, or whose pathname stops naming the opened file,
fails closed. The output directory is created with `mkdirat` below validated ancestors (no `..`, no relative path, no symlinked or
group/world-writable ancestor), is re-verified by device:inode on every write, and its two files are created exclusively
(`O_EXCL|O_NOFOLLOW`). Credentials leave the URL parser as NUL-delimited records (never `eval`); control characters and malformed
percent-encoding in a URL are rejected with one fixed message, while valid percent-encoded characters are preserved exactly.
Decryption is streamed through a clean child that receives no database credentials. No plaintext dump is written. Raw
psql/pg_restore/age stderr is discarded, never echoed or stored. Safe diagnostics are fixed stage summaries, ciphertext
hash/size, migration count and pass/fail. `report.txt` and a cleanup receipt are mode 600 in a mode-700 output directory.
This intentionally sacrifices raw error detail to prevent personal/financial values reaching logs.

Cleanup requires the matching external receipt plus the original target confirmation and cluster identifiers. It checks
the actual database OID, owner, unique marker and server process identity before a named drop. A changed/restarted cluster,
missing receipt, copied comment or different database is refused; there is no override. Receipt and reports are retained.
A failed restore leaves the disposable database for review. No cleanup of existing databases or backups is authorized by
this patch task.

### 6.6 From a verified local restore into a replacement database (proposed)

Use only after section 6.5 reports `PASS`. The operator machine then holds **plaintext personal and financial data**: use an
encrypted disk, a private directory (`umask 077`), no synced folders, and delete the dump and the disposable cluster
afterwards.

1. `pg_dump --format=custom --no-owner --no-acl` of the verified disposable database, as `nook_migrator`, over its local socket.
2. Provision the replacement PostgreSQL 17 server with `deploy-kit/provision.sql` and new passwords. Create an empty database
   owned by `nook_migrator`, revoke `PUBLIC`, grant `CONNECT` to `nook_app` and `nook_backup`.
3. Over verified TLS (`sslmode=verify-ca` with the server's pinned root): as `nook_migrator`, revoke `CREATE` on `public`
   from `PUBLIC`, grant `USAGE` to the two roles, then `pg_restore --no-owner --no-acl --exit-on-error --single-transaction`.
4. Apply `deploy-kit/grants.sql`; require `deploy-kit/verify_privileges.sql` to return no rows.
5. Compare row counts, the migration ledger and invoice/payment totals with the verified disposable database.
6. Delete the intermediate dump. Continue with steps 5 to 10 of section 6.3.

Provisioning and access to a Railway database for this have **not** been rehearsed.

### 6.7 The digest spreadsheet

Keep one spreadsheet outside Railway, with version history on and editing limited to the record keeper and one deputy.
Columns are in `docs/ops/backup-digest-record-template.csv`. Copy `backup_filename`, `size_bytes` and `sha256` from the job's
`NOOK-ARTIFACT-DIGEST` line only; the execution ID is the 32 hex digits in the file name. Never edit a row: add a new one.
`verification_status` is `RECORDED`, then `DOWNLOAD_MATCHED` once the downloaded copy hashes to the recorded value, then
`RESTORE_PASSED` for a rehearsal. If a recorded backup proves bad (digest mismatch, failed restore), add a row for the
same file with `FAILED`. Put explanations in `notes`: no other status values are accepted. Times are UTC, written as
`2026-12-02T02:00:00Z`.

### 6.8 Alerts, missed runs, the writer lock and recovery from an interrupted run

**Settings (both required on the platform; treat them as secrets)**

| Variable             | Called when                                                                  | Receiving service must                     |
| -------------------- | ---------------------------------------------------------------------------- | ------------------------------------------ |
| `HEARTBEAT_URL`      | A run publishes, applies retention and finishes                              | Alert when no call arrives within 26 hours |
| `BACKUP_FAILURE_URL` | A handled failure or termination; or a run finds the previous one unfinished | Alert at once                              |

Each is called with an HTTPS POST whose body is a fixed message with no data or credentials. Choosing the service is an
owner decision. Verify it with a deliberate failure and a deliberately skipped run before real data is loaded.

**What counts as delivered.** Both of these must be set whenever an address is set, or the job refuses to run:

| Variable                       | Meaning                                                                |
| ------------------------------ | ---------------------------------------------------------------------- |
| `BACKUP_NOTIFY_SUCCESS_STATUS` | The one 2xx status the provider documents for an accepted notification |
| `BACKUP_NOTIFY_SUCCESS_BODY`   | The exact response body it documents (surrounding whitespace ignored)  |

Anything else is a failed delivery, including 200 with another body and any redirect. No provider is assumed. A provider
that documents an empty success body cannot be used as it stands. Take the values from the provider's documentation,
not from one observed response.

| Optional                        | Default | Meaning                                           |
| ------------------------------- | ------- | ------------------------------------------------- |
| `BACKUP_NOTIFY_ATTEMPTS`        | 4       | Attempts for failures, timeouts and the heartbeat |
| `BACKUP_NOTIFY_TIMEOUT_SECONDS` | 10      | Limit for each attempt                            |
| `BACKUP_NOTIFY_RETRY_SECONDS`   | 2       | Pause between attempts                            |

With defaults an unreachable service takes up to about 46 seconds. A termination signal gets one 3-second attempt; a
signal during retries ends them and makes that one attempt; a second signal abandons it.

**Limits of delivery.** A notice can be lost: the service or network is down, or the platform kills the container first.
A retry can deliver a notice twice. Success means the service answered as configured, not that anyone was told. A
failed delivery is written to the platform log and, for the failure notice, to the failure record; a failure never
becomes success because of it.

**Time limits (optional variables, whole seconds)**

| Variable                    | Default | Effect                                                                                    |
| --------------------------- | ------- | ----------------------------------------------------------------------------------------- |
| `BACKUP_MAX_SECONDS`        | 3600    | The whole job is stopped and reported. Set it well above the longest observed run         |
| `BACKUP_STOP_GRACE_SECONDS` | 5       | Time between SIGTERM and SIGKILL for the job                                              |
| `BACKUP_LOCK_WAIT_SECONDS`  | 60      | Longest wait for a table lock (dump and checks)                                           |
| `BACKUP_STATEMENT_SECONDS`  | 300     | Longest preflight statement. `pg_dump` turns this off for itself; the job limit bounds it |

On SIGTERM, SIGINT or SIGHUP the job is told to stop and the notice is sent at once (one attempt, 3-second limit). The platform's own
grace period must allow for this; check the deployment draining setting on the platform before relying on it.

Each handled failure appends time, stage and a fixed reason to `$BACKUP_DIR/.nook-backup.last-failure`. It holds no data,
credentials or database messages. It is a diagnostic, not a trust record.

**What cannot notify:** a container or supervisor killed with SIGKILL, a stopped host, or a schedule that never fires.
Only the missing heartbeat reveals these. As a second, platform-independent check, run daily on a machine away from
Railway, against the external digest record:

```
sh scripts/ops/check-backup-freshness.sh <record.csv> 26   # 0 recent, 1 stale, 2 could not check
```

The input is a CSV export with the template's exact header. Any malformed row makes the result "could not check", and a
backup with a `FAILED` row never counts. Treat exit 2 as an alert too. It shows what was recorded, not that the file
exists or restores.

**Lock.** The lock is held by the kernel while any process of the writing job is alive, then released. A supervisor stops
every process of the job when it ends, times out or is itself killed. There is nothing stale to delete. **Never delete
`.nook-backup.flock`**: a new file would let a second writer start beside an active one. The guarantee covers one host;
do not mount the volume in a second writer or run more than one replica.

**When a run reports "another writer holds the backup lock"**

1. Check whether a backup job is running. If it is, wait.
2. A job is stopped automatically after `BACKUP_MAX_SECONDS`. To stop it sooner, stop the platform job; the lock is
   released when its processes exit. A process stuck in uninterruptible disk I/O may keep it until the host restarts.
3. Run the backup again and confirm the digest line and heartbeat.

**When a run reports the previous one did not finish, or unfinished staging directories**

1. Find the cause in the platform logs (memory, deploy during a run, volume full).
2. Confirm the new run published and record its digest.
3. Staging directories (`.pending.*`) are never recovery points and are not removed automatically. Remove them only
   while no backup is running, after confirming a newer verified backup exists. Check free space.

**When a run reports "a lock from an earlier version exists"** (`.nook-backup.lock` directory): confirm that no job using
the earlier script is running or scheduled, then remove that directory.

**After any failed or missed run:** run a backup by hand, record the digest, download and compare it, and note the
incident. A restore drill follows 6.3 and 6.5; do one monthly and after any change to the backup script.

## 7. Incident responsibilities

Fill in names before launch; a role with no name is a gap.

| Role                             | Responsibility                                                                                                | Person |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------ |
| **Owner / decision maker**       | Declares a data incident, approves restoring and any data loss, tells hostel owners, signs the reconciliation | \_\_\_ |
| **Operator (Railway/DB access)** | Takes and restores backups, runs the drill, holds the backup credentials                                      | \_\_\_ |
| **Second operator (backup)**     | Same access, holds the second passphrase copy, reviews destructive steps                                      | \_\_\_ |
| **Developer on call**            | Diagnoses the application, runs verification, prepares correction SQL for review                              | \_\_\_ |
| **Communicator**                 | Informs affected hostel owners; records the timeline                                                          | \_\_\_ |

Escalation: operator → owner within 15 minutes of confirming data loss or corruption. No restore over production, no
deletion of backups and no manual edit of ledger tables without the owner's explicit approval, recorded in the log.

## 8. The restore drill

`scripts/ops/restore-drill.sh` (with `scripts/ops/restore-verify.sql`). It dumps a **source** database, encrypts the
dump, creates a **new** drill database, decrypts and restores into it in a single transaction, fingerprints both
databases and compares them. It has four commands: `plan` (contacts nothing), `fingerprint` (read-only, one database),
`run`, and `cleanup` (drops only a drill database it created, by exact name).

### 8.1 Safety built into the script

- The source is only read: read-only sessions (`default_transaction_read_only=on`).
- The target must be a **new** database named `nook_restore_drill_*` on the admin connection's cluster. The names
  `postgres`, `template0/1`, `nook_dev`, `nook_test` and anything not matching the pattern are refused, as is a database
  that already exists, a target equal to the source, an existing output directory, and a missing confirmation.
- Source and target must each be confirmed by typing `host:port/database`.
- `run` additionally requires `--yes-create-database`: creating a database needs prior approval.
- Passwords never appear in arguments or output. The dump is never on disk unencrypted. The passphrase file must be
  mode `600`.
- `cleanup` refuses any database whose comment does not start with `nook-restore-drill:` (set only by `run`).
- The script's refusal paths are unit-tested with failing stand-ins for the PostgreSQL tools
  (`apps/api/test/restore-drill.test.ts`).

### 8.2 Running it

```sh
# environment variables hold the URLs; the values are never typed on a command line
export SOURCE_DATABASE_URL='postgresql://<read-only-user>:<password>@<host>:<port>/<database>?sslmode=require'
export DRILL_ADMIN_URL='postgresql://<admin-user>:<password>@<target-host>:<port>/postgres'

scripts/ops/restore-drill.sh plan \
  --confirm-source <host>:<port>/<database> \
  --target-db nook_restore_drill_20261105 --confirm-target <target-host>:<port>/nook_restore_drill_20261105 \
  --out-dir ~/nook-drills/2026-11-05 --passphrase-file ~/nook-drills/passphrase --source-kind production-backup

# same arguments, then:  run ... --with-acl --runtime-role <runtime role> --yes-create-database
```

- **Tool versions.** Use a `pg_dump`/`pg_restore`/`psql` of the same major as the _source_ server (or newer). On a
  machine whose client is older, run the tools inside a matching container: `--runner docker-exec:<container>` (the
  hosts and ports are then as the container sees them: `--tool-host`, `--tool-port`).
- **`--with-acl`** restores owners and privileges and compares them; the roles must already exist in the target cluster.
  Without it, ownership and privileges are _not restored and not verified_, and the report says so.
- **`--source-kind production-backup`** marks a drill that restored a real production backup. A drill from a scratch
  source is reported as a rehearsal only.

### 8.3 What is compared (source == restored, line by line)

| Section                                                                        | Proves                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ext`, `table`, `column`, `index`, `constraint`, `trigger`, `function`, `enum` | The schema survived: every table, column (type, nullability, default), index definition, constraint definition, trigger definition (the immutability/guard triggers), function body and enum                          |
| `rows`                                                                         | Exact row count per table                                                                                                                                                                                             |
| `hash`                                                                         | A content hash of every row of every table with an `id` (rows rendered as text in UTC, ordered by id): the data is identical, not just the same size                                                                  |
| `owner`, `acl`, `runtime_priv`                                                 | (`--with-acl`) table owners, privileges, and what the runtime role may do on `audit_events`, `payments`, `payment_reversals`, `invoice_adjustments`, `invoice_voids`, `invoices`, `residents`, `bookings`, `sessions` |
| `ledger`                                                                       | Finance invariants hold identically (section 9)                                                                                                                                                                       |
| `total`                                                                        | Money totals, a per-organisation digest, audit-event count and the migration state match                                                                                                                              |

It does **not** prove business correctness of the source data (a backup of corrupted data restores as corrupted data),
that the application works against the restored database, or that the Railway backup mechanism itself ran.

### 8.4 Evidence and RTO

Each run writes `report.md` (durations of dump+encrypt, decrypt+restore, fingerprint; sizes; hashes; the comparison;
the ledger counts) into the output directory. Copy the figures into section 10. The measured restore time of the largest
realistic dataset, plus the time to provision a service, repoint and smoke-test, is the real RTO.

### 8.5 After the drill

The reviewer inspects the report. Then, with the owner's approval, `cleanup --target-db <name> --confirm-target ...`
drops the drill database, and the encrypted dump is deleted from every location (or kept under the retention rule if the
drill used a real production backup and the owner wants to keep it). Nothing is dropped automatically.

### 8.6 Cadence

Before launch (a production-backup drill is the exit criterion), then monthly for the first quarter, quarterly after,
and after any migration that changes the finance tables or the grants.

## 9. Verifying that restored financial records are consistent

Two checks, both automatic in the drill and both usable by hand on any restored database:

**Equality with the source** (`hash`, `rows`, `total`, `ledger` identical). This catches missing, altered or truncated
data.

**Internal consistency** (the `ledger` lines are counts of violating rows). On a healthy production database every
one is `0`, except `cancelled_without_void`, which counts legacy cancelled invoices created before void records existed
(never invent void records for them):

| Line                                                     | Rule                                                                                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `paid_amount_drift`                                      | `paid_amount` equals live payments minus `adjustment_total` for every invoice                                             |
| `adjustment_total_drift`                                 | `adjustment_total` equals the sum of the invoice's credits                                                                |
| `status_contradicts_amounts`                             | The stored status matches the amounts (PAID / PARTIALLY_PAID / ISSUED rule)                                               |
| `negative_cash`, `paid_exceeds_amount`                   | Cash never negative; paid never above the invoice amount                                                                  |
| `partially_paid_without_live_payment`                    | A part-paid invoice has real cash behind it                                                                               |
| `payments_on_draft_or_cancelled`                         | No LIVE (unreversed) payment sits on a draft or cancelled invoice (reversed payments stay on a voided invoice as history) |
| `draft_with_money`, `cancelled_with_money`               | Drafts and voided invoices hold no money                                                                                  |
| `duplicate_invoice_numbers`, `reversals_without_payment` | Numbering unique per organisation; every reversal points at a payment                                                     |
| `cancelled_without_void`                                 | Informational (legacy)                                                                                                    |

If a count is non-zero **in the source too**, the restore is faithful but the data already had a problem: do not call the
restore "consistent"; open a finance issue. A non-zero count only in the restored copy means the restore is unfaithful:
stop.

Then reconcile with people: pick five recent invoices per hostel and compare invoice, payments and receipt with the
owner's own records; confirm the month's `total|invoices_paid_amount` against their collection sheet.

## 10. Evidence log (fill in; unfilled means not done)

| Item                                                                   | Evidence / date / who                                                                                                        |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Railway Layer 1 schedule and retention recorded (3.1)                  | **not done**                                                                                                                 |
| Layer 2 approved and implemented (3.2)                                 | **not done**                                                                                                                 |
| Passphrase custody agreed (5)                                          | **not done**                                                                                                                 |
| Roles named (7)                                                        | **not done**                                                                                                                 |
| Drill 1 — scratch rehearsal (procedure and tooling)                    | **partial**: local synthetic rehearsal on 2026-12-01 with a stand-in for `age` (section 14); the formal drill is **not run** |
| Drill 2 — production backup restored and verified (**exit criterion**) | **not run**                                                                                                                  |
| Measured RTO                                                           | **unknown**                                                                                                                  |
| Layer 1 restore rehearsed on a synthetic service                       | **not done**                                                                                                                 |

**Restore readiness may be claimed only when drill 2 has passed and the owner has ratified RPO/RTO.** (RPO 24 hours and the retention in section 4 are approved as planning targets; RTO 4 hours stays provisional until measured on a realistic dataset. Layer 2 is deferred until after the controlled pilot.)

## 11. Known limitations and risks

- `audit_events` is append-only **by privilege, not by trigger**: the runtime role cannot update or delete it (verified in
  the restored copy), but the owning/migrator role can. Keep the migrator credential out of the running application and
  consider an immutability trigger as a later hardening step.

- `pg_dump` does not include roles, role passwords or cluster settings: roles and grants must be recreated separately
  (`deploy-kit/provision.sql` and `grants.sql`; section 6.5).
- Documentation describes capabilities, not measured Nook recovery. Record behavior on a synthetic throwaway service before relying on it.
- No independent copy is provided by this design; project/account loss is an accepted gap pending a separately approved solution.
- The Layer 2 job can delete its own backups (retention) and a volume is not an independent system (section 4.1).
- A logical dump is consistent as of its snapshot; it is not a point-in-time stream. Writes after the snapshot are not in it.
- The content hash renders rows as text; it assumes the same PostgreSQL major and `TimeZone=UTC` (the script sets it).
  A restore into a different major version can legitimately render a few types differently: investigate, do not ignore.
- The hash covers every row of every table with an `id`; for very large tables the fingerprint takes longer. Revisit when
  `audit_events` reaches tens of millions of rows.
- The local machine used for rehearsals has little free disk space; the drill needs roughly twice the database size
  (encrypted dump + restored copy).

## 12. Historical local correction evidence — 2026-12-01 (superseded by section 13)

This task changed only the existing isolated backup worktree, detached at
`0369eed312116e060a0b4ac834da171d9a5018ea`. The saved patch was not integrated. The actual worktree already contained a
partial Railway rewrite beyond that saved patch. Both were preserved under
`/private/tmp/nook-railway-prior-state-20261201` before editing; the saved patch remains untouched.

### Decision and implementation scope

Use native snapshots as primary recovery where supported, with a proposed encrypted logical layer for database-level
recovery and longer retention. Native snapshots do not satisfy the proposed policy. Keep the logical job disabled until
an exact Railway-managed volume is approved and the synthetic deployment/recovery gates in section 4.1 pass.
Retain `restore-age-artifact.sh`: native volume recovery does not replace logical artifact recovery. No script or existing
file was deleted. No storage or backup API integration was added.

Corrections touch backup guards, their tests, test-isolation documentation, this runbook, the deployment runbook and the
deploy-kit inventory. The pre-existing Dockerfile, age restore script and CI registration remain in the complete patch.
AWS client installation, upload/checksum calls, bucket variables and lifecycle/retention instructions from the saved patch
are absent from the current operational tooling. Synthetic AWS variable canaries remain only in tests to prove legacy
variables are unused and never printed; references in architecture text explain the exclusion or deferred PITR dependency.

### Exact local verification

- `bash -n docs/production/deploy-kit/backup/backup.sh scripts/ops/restore-age-artifact.sh`: PASS.
- `node --import tsx --test --test-reporter=tap apps/api/test/backup-tooling.test.ts apps/api/test/integration-connection-paths.test.ts`:
  **38 tests, 38 pass, 0 fail, 0 skipped**. Final log: `/private/tmp/nook-railway-correction-tests-final-20261201.log`.
  These cover argument/credential guards, checksum rejection, streamed decryption call order, grants invocation and retention
  using stand-in tools and newly created synthetic files. They do not prove encryption or PostgreSQL restoration.
- Native rehearsal: `python3 /private/tmp/nook-railway-native-rehearsal-20261201.py`, exit **0**.
  Source and target were **PostgreSQL 17.12 Homebrew**, not the required production 17.11 image. A new private cluster used
  Unix sockets with TCP disabled, no environment files, no migrations and only synthetic schema/data.
  `provision.sql`, `grants.sql` and `verify_privileges.sql` were used unchanged. Schema-less rejection exit **1**;
  empty-finished-ledger rejection **1**; mixed finished/unfinished rejection **1**; stale release rejection **1**.
  Valid preflight reached the deliberate unavailable-age sentinel, exit **81**. PostgreSQL tools were adapted to that
  cluster's Unix socket: this does not test TLS. A separate real custom-format `pg_dump | pg_restore` stream succeeded as
  `nook_migrator`; **four tables matched, zero privilege violations**. No plaintext dump was written to disk.
  Evidence and stopped cluster: `/private/tmp/nook-pg17-synthetic-qu2f18gu/results.json`. Nothing pre-existing was removed.
- **Full age encryption/decryption and `restore-age-artifact.sh` end-to-end: NOT VERIFIED.** `age` is not installed.
- **Containerized tests/current image: SKIPPED.** Docker daemon unavailable; about 4.2 GiB free (98% disk use). Nothing
  was deleted to free space. The initial sandboxed native attempt failed on shared-memory permissions; the authorized
  native retry ran outside that sandbox and shut down its own cluster normally.
- **Railway settings, mounts, cron, artifact retrieval, native/PITR restore and operational retention: NOT VERIFIED.**

Remaining gates: approved storage and access controls; synthetic Railway trial under separate authorization; real age
roundtrip and artifact restore; current image build; recovery measurements; monitoring ownership; filesystem retention
permissions; project/provider failure-domain acceptance. No production readiness claim follows from this evidence.

No Railway or AWS/S3 account was contacted, no services were changed, and no production SQL, migrations, backup or
restore ran. No commits, pushes, merges or deployments were performed. The original working tree is checked independently
against a 2,372-path baseline; environment files are compared by metadata only and are never opened.

## 13. Security remediation — 2026-12-01

This revision addresses review findings F1–F8 in the existing isolated worktree only. Section 12 records the earlier
prototype, not execution evidence for the remediated tools. Both exported original patches remain unchanged.

- F1: cleared client environments, explicit local socket parameters, independently supplied cluster/UUID identity,
  process checks and receipt/OID/marker-bound cleanup. All TCP and remote override routes are removed.
- F2: direct restricted owner authentication for archive/grants/verification; administrator used only for guarded
  provisioning and cleanup. Approved SQL and application roles remain unchanged.
- F3: fixed URL parse failures without exception text or supplied values.
- F4: fixed stage diagnostics; no raw database errors printed or persisted.
- F5: atomic writer lock, random IDs, complete directory publication and collision refusal.
- F6: strict single JSON parse, duplicate-key rejection, complete typed schema and mandatory migration count.
- F7: unchanged approved privilege verifier plus universal capability/read-only invariants, failing closed.
- F8: the newly created pair counts toward every tier's limit, including during clock rollback.

Unit stand-ins verify control flow and synthetic filesystem behavior only. They do not establish genuine age encryption,
actual PostgreSQL execution through this revised script, Railway mounts, scheduler behavior or operational retention.
Containerized PostgreSQL testing is skipped when free disk is below the task's 10 GiB threshold. No production access,
schedule activation, volume approval or deployment is part of remediation. Final local test evidence is reported separately.

## 14. Real PostgreSQL 17 rehearsal of the remediated tools — 2026-12-01 (synthetic, local)

Section 13 states that the remediated scripts had not been executed against a real PostgreSQL. This rehearsal ran the
**current** `backup.sh` and `restore-age-artifact.sh`, the unchanged `provision.sql`, `grants.sql` and `verify_privileges.sql`,
and the unchanged `migrate-with-tls-proxy.ts` against two throwaway local clusters. **Server: PostgreSQL 17.12 (Homebrew), not
the 17.11 production image.** Synthetic data only; no `.env` file, Railway account, AWS resource or production credential was
used. Passwords were random throwaway values and are not recorded.

| Step                                                                                                                                                                                                  | Result                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Source cluster: loopback TCP, TLS 1.2+ with a throwaway CA, SCRAM, `hostnossl all all all reject`                                                                                                     | A plaintext connection was refused (observed).                                                                                                                                                                                                                                 |
| `provision.sql` (verifiers from `scram_verifier.py`)                                                                                                                                                  | Three roles, none with superuser/createdb/createrole/replication/bypassrls; `nook` owned by `nook_migrator`.                                                                                                                                                                   |
| `backup.sh` against the **schema-less** database                                                                                                                                                      | Refused, exit 1 (`database schema is not initialized`); no file written.                                                                                                                                                                                                       |
| Migration job `migrate-with-tls-proxy.ts` (pinned certificate, as `nook_migrator`)                                                                                                                    | Exit 0; ledger 26 finished / 0 unfinished; `btree_gist` 1.7 created by the non-superuser owner; 39 tables.                                                                                                                                                                     |
| `grants.sql`, then `verify_privileges.sql`                                                                                                                                                            | Applied as the owner; **zero rows**.                                                                                                                                                                                                                                           |
| Synthetic rows                                                                                                                                                                                        | 2 organizations, 2 audit events.                                                                                                                                                                                                                                               |
| `backup.sh` against a copy whose last ledger row is **unfinished**                                                                                                                                    | Refused, exit 1; no file written.                                                                                                                                                                                                                                              |
| `backup.sh` with a **wrong approved-release hash**                                                                                                                                                    | Refused, exit 1; no file written.                                                                                                                                                                                                                                              |
| `backup.sh`, valid run (UTC date was the 1st)                                                                                                                                                         | Exit 0. Published a `daily/` and a `monthly/` directory, each an artifact plus manifest (`bytes`, `sha256`, `server_version` 17, `migrations` 26); no `.pending` directory or lock left behind. The artifact is a PostgreSQL custom-format archive (see the limitation below). |
| Restore target: second cluster, Unix socket only (TCP disabled), owner-only socket directory named for its UUID, `nook.disposable_cluster_id`, recorded system identifier, roles from `provision.sql` | Created.                                                                                                                                                                                                                                                                       |
| `restore-age-artifact.sh plan`, then `run`                                                                                                                                                            | Exit 0 and `PASS`: `migrations=26`, `privilege_violations=0`. Archive restore ran as `nook_migrator` by direct login.                                                                                                                                                          |
| `restore-age-artifact.sh cleanup` with a wrong cluster id; with a target that has no receipt                                                                                                          | Both refused, exit 2.                                                                                                                                                                                                                                                          |
| `restore-age-artifact.sh cleanup` with the matching receipt                                                                                                                                           | Exit 0; only the drill database was dropped.                                                                                                                                                                                                                                   |

Independent checks (real `pg_dump` and queries, not the script's own report):

- Schema dump, source versus restored: identical except pg_dump's random per-run `\restrict` tokens and one CHECK constraint
  (`resident_deposits_money_valid`) printed with different parenthesization; the two are identical once parentheses and whitespace
  are removed.
- Data dump: identical apart from the same tokens; the 2 synthetic organizations are present in the restore.
- Owner and ACL of all 40 public relations: identical. Non-internal triggers: 32 and 32. Extensions: `plpgsql`, `btree_gist`.
- Restored database: owner `nook_migrator`; `CONNECT` granted to `nook_app` and `nook_backup` only (no PUBLIC entry).
- Behaviour on the restored database: `nook_app` was denied `UPDATE` and `DELETE` on `audit_events`, `CREATE` in `public`, and any
  access to `_prisma_migrations`; `nook_backup` could read `audit_events` and `_prisma_migrations` and was denied `UPDATE` and `INSERT`.

**Not verified by this rehearsal:**

- **Real `age` encryption.** `age` is not installed; a pass-through stand-in took its place, so the "encrypted" artifact was
  actually a plaintext custom-format dump. Nothing here shows encryption, decryption, or that a wrong key is refused.
- PostgreSQL 17.11 as Railway runs it, and anything on Railway: volume mount detection (`BACKUP_ALLOW_UNMOUNTED=1` was used with a
  loopback host), cron, permissions, artifact retrieval, native backups or PITR.
- TLS on the restore path (it uses a Unix socket by design); the `linux/amd64` image; the current image build.
- Scale, timing and RTO (a few hundred kilobytes); retention over time on a real volume (covered only by unit tests).
- Row-level correctness beyond the dump comparison, and application behaviour on the restored copy.

The cluster data directories were stopped, not deleted, under the scratch area used for this work.

### Local validation results for this remediation

- Focused backup/restore, legacy restore-drill and connection-isolation tests: **45 pass, 0 fail, 0 skipped**.
  Command: `node --import tsx --test --test-reporter=tap apps/api/test/backup-tooling.test.ts apps/api/test/restore-drill.test.ts apps/api/test/integration-connection-paths.test.ts`.
  Log: `/private/tmp/nook-security-focused-verified-20261201.log`.
- Full backend CI unit routing: **738 pass, 0 fail, 0 skipped**, using the installed Node **24.22.1** and OpenSSL **3.6.5**.
  Command: `PATH=~/.nvm/versions/node/v24.22.1/bin:/opt/homebrew/opt/openssl@3/bin:$PATH node scripts/ci/run-unit.js`.
  Log: `/private/tmp/nook-security-ci-unit-node24-20261201.log`. Loopback listeners required the authorized sandbox escape.
  Earlier attempts were blocked by sandbox listeners, then the host-default OpenSSL 4 prerequisite mismatch; no assertions
  or security controls were relaxed to obtain the passing run.
- Database guard unit tests: **13 pass**. Static CI contract: PASS (48 routed backend unit files).
- Backend ESLint: PASS. Backend Prettier: PASS. Changed documentation/CI registration formatting: PASS.
- Bash syntax and all six embedded Python blocks: PASS. Diff whitespace: PASS.
- Secret guard: PASS for permitted repository files; `.env.example` excluded without opening it. Scope guard: **13 pass**,
  with S1 skipped because it reads that prohibited file. Scope self-tests were not run: they copy that file and create git
  commits in fixtures, outside this task's safety rules. Guards themselves were not edited or weakened.
- API typecheck was run with Node 24 and remains FAIL due to three existing errors in unchanged
  `apps/api/test/pg-tls-proxy.test.ts` at lines 156, 171 and 199 (`string | NonSharedBuffer` versus `Buffer`). That file is
  byte-identical to the baseline and remains outside remediation scope. No errors remain in the changed test file.
- PostgreSQL 17 integration and current Docker image build: **NOT PERFORMED**; free disk was about 3.4 GiB, below the
  required 10 GiB gate. No images, containers, volumes, existing files or existing backups were removed to free space.
- Actual age encryption/decryption and a real encrypted artifact through the remediated script: **NOT VERIFIED**.
  The retained older PostgreSQL 17.12 raw-stream rehearsal is historical only; it does not validate these new guards.

The result is prepared for another independent security review, not integration or deployment approval. Railway schedules,
mounts, retrieval, native recovery, storage approval, key custody, worker OS isolation and operational retention remain
unverified. Native snapshots remain primary; logical backup remains secondary and disabled. No external infrastructure,
production database, migrations, commits, pushes, merges or deployments were used during remediation.

## 15. Remediation of the rejected independent audit (AUD-01 to AUD-05) — 2026-12-02

Prepared for another independent review. **Not** a production-readiness or deployment claim: PostgreSQL 17.10 integration,
the Docker image build, genuine `age` encryption and a complete encrypted restore remain separate approval gates (NOT PERFORMED).

| Finding | Change                                                                                                                                                                                                                    | Residual                                                                                                                                    |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| AUD-01  | Artifact is copied through an `O_NOFOLLOW` descriptor into an unlinked private file; that file is hashed, verified against the digest fixed at validation, fed to `age` as stdin and re-hashed.                           | Same-uid/root attackers can always tamper with the process. The identity file is still passed to `age` by path (identity re-checked first). |
| AUD-02  | Ancestors validated; output directory created with `mkdirat`; files created `O_EXCL\|O_NOFOLLOW` relative to the verified directory; device:inode re-verified on every write; tool `HOME` no longer the report directory. | Disposable-socket directory checks (unchanged) remain path-based.                                                                           |
| AUD-03  | `backup.sh` publishes in the order: artifact flush, manifest flush, staging-directory flush, atomic rename, destination and tier-parent flush (plus `F_FULLFSYNC` on macOS). Retention renames before deleting.           | Tests prove ordering and visibility under simulated process kills; a real power loss was not simulated.                                     |
| AUD-04  | URL fields move as NUL-delimited records (no `eval`, no line parsing). Control/separator characters, malformed percent-encoding, invalid UTF-8 and empty passwords yield one fixed error.                                 | —                                                                                                                                           |
| AUD-05  | Reproduced only when `@types/node` 26.6.5 is hoisted (apps/api's pinned 24.10.0 absent); clean with the pinned types. Tests now convert chunks with a typed `asBuffer`; no compiler setting changed.                      | —                                                                                                                                           |

Interruption behavior of publication: before/after file sync, after staging-directory sync and during rename, nothing partial is
visible under a `nook-*` name (a `.pending.*` directory may remain); after rename but before the parent flush the complete pair may
or may not survive power loss, no success or heartbeat is emitted, and the lock stays. Atomic visibility is one `rename(2)`;
crash durability is the ordered flushes before it.

## 16. Phase 7: closing audit findings E-1 and E-2 — 2026-12-02

Scope: `scripts/ops/restore-age-artifact.sh` and its two test harnesses only. Code-level verification with synthetic stand-ins;
no real `age`, PostgreSQL 17.10, Docker or production system was used.

- **E-1 (optional external digest):** `--expected-sha256` is now required for `plan` and `run` (validated in the shell before
  anything is read, and again in the helper's `check` and `decrypt`). Case is normalised to lower case. The snapshot digest must
  equal the external digest and the manifest; the manifest digest is never a fallback. An attacker who replaces the artifact
  _and_ the manifest in the store is refused unless they also control the operator's separate record of the digest.
  `cleanup` reads no artifact and is exempt.
- **E-2 (identity by path):** `age` receives the identity through a pipe as `/dev/fd/N`, never a pathname. The independent
  audit found the ancestor validation of this phase incomplete (F-2); section 17 records the correction.
- **Residual risk:** the same Unix user or root can still tamper with the process. `-i /dev/fd/N` has only been exercised against a
  stand-in: **real `age` behaviour with a pipe identity is NOT VERIFIED** and is part of the genuine-age gate. The key briefly
  exists in the helper's memory and the pipe buffer. The external digest is only as trustworthy as the channel the operator uses.

## 17. Phase 7A: remediation of audit findings F-1 to F-6 — 2026-12-02

Code-level only, synthetic stand-ins. No real `age`, PostgreSQL, Docker build or production system.

- **F-1:** the job computes the digest from the ciphertext stream and prints it (section 5.2). The independent record is
  **not configured**; the finding stays open until it is.
- **F-2:** relative identity paths and `.`/`..` are refused; the leaf is opened with `dir_fd` on the verified parent.
- **F-3:** the manual `age`/`pg_restore` instruction is removed. Production recovery from Layer 2 has no approved path yet.
- **F-4:** the identity's ancestors are compared with this checkout's root by device and inode.
- **F-5:** on macOS, validated directories (identity, output, temporary, socket) may not ALLOW write-class ACL rights, and
  the identity may carry no ALLOW entry. **Linux:** POSIX ACL write grants show in the group mode bits and are refused by
  the mode check (not exercised here). NFSv4 and other ACL models, mount options and privileged capabilities are not
  inspected. The artifact and manifest parents are not validated; the external digest protects the artifact.
- **F-6:** behavioural tests added for ownership, post-read `fstat`, traversal, replacement, repeated digest and digest failure.
