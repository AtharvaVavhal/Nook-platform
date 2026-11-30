# Owner decision pack — staging location, runtime permissions, Path A, off-platform backup

Prepared 2026-11-13 from the working tree and the tested commit `15b8f91`. **Nothing was executed**: no production access, no infrastructure, no SQL, no containers, no secrets read. This file is untracked and not part of PR #2. Labels used throughout: **VERIFIED** = read from repository source, migrations, tests or CI definitions; **ASSUMPTION** = not established by the repository; **DECISION** = yours.

## 0. Provisional owner decisions recorded 2026-11-13 (initial pilot; none authorizes an operation)

| ID | Decision | Status |
|---|---|---|
| D1 | Dedicated hosted PostgreSQL 17 staging service in a separate project/account; **not created** until the platform is provided and creation is explicitly authorized | Provisional; blocked on D9 |
| D2 | **Option 1 selected:** preserve the exact CI-tested runtime matrix (§2.1); production grants unchanged; restored runtime permissions compared **against the documented CI matrix**, not only the source | Provisional |
| D3 | Owner creates the read-only dump role manually on the restored copy if the platform restore does not preserve it (checklist §12.7, untested SQL) | Provisional; no SQL executed |
| D4 | `BACKUP_RESTORE.md` §6.3 corrected, documentation only — **creates a new release candidate when committed; full relevant CI revalidation required** (checklist §15a) | Edit made in the working tree; **uncommitted, unpushed** |
| D5 | Option A (manual encrypted off-platform dump) intended | Not implemented |
| D6 | Passphrase custody via an owner-controlled encrypted password manager; **not independent custody**; single-operator limitation documented (checklist §16) | Provisional |
| D7 | Proposed maximum lifetime **24 h after successful evidence review**; ask before deleting; two open points (checklist §17) | Proposed |
| D8 | All drill data in the approved production data region; **region not yet recorded** | Open field |
| D9 | Hosting platform and plan **unconfirmed**; no provider assumed | Open field |

Backup/restore gate: **NOT PASSED.** PR #2: not Ready, not merged. All production operations and infrastructure authorizations: **NOT GIVEN**. Phase 4 restricted functionality: disabled.

## 1. Isolated hosted staging — recommendation and requirements

**Recommendation (DECISION D1):** a **new, dedicated PostgreSQL 17 service in a separate, newly created project/environment** (ideally a separate account or workspace) used only for the drill, on the same hosting platform as production **if** the platform can give it separate access control and billing; otherwise a different reputable provider. Not recommended: a database on the Path A restored service (it already carries production roles, which would hide missing-role problems and weaken the isolation), or a container on this laptop (the runbook, `BACKUP_RESTORE.md` §5, forbids copies on laptops without your explicit approval; free disk here is under 10 GB and the database size is unknown).

Requirements the staging cluster must meet (the Path A restored copy needs the same controls, because it is a full copy of production data):

| # | Requirement | Why / basis |
|---|---|---|
| R1 | PostgreSQL **17.x**, major version ≥ the source's | VERIFIED: hosted CI requires server version 17.x; a restore into an older major fails; tools are 17.11 |
| R2 | **Dedicated cluster**, nothing else on it | Roles are cluster-global (§12 of the checklist creates roles there) |
| R3 | **Not connected to any application, deployment or environment variable**; no auto-deploy | A drill database must never receive traffic |
| R4 | TLS required (`sslmode=require`); reachable from your machine/container only — IP allow-list or private network | ASSUMPTION: platform features unknown |
| R5 | **One administrator (you)**, platform MFA on, no shared members; credentials only in your secret store | Sole-operator model; data is personal and financial |
| R6 | Region and handling acceptable for residents' personal data | DECISION D8 (yours / your accountant's; not legal advice here) |
| R7 | Encryption at rest and in transit provided by the platform — evidence captured | ASSUMPTION |
| R8 | **Automated backups of staging disabled** (no extra copies of production data) | Fewer copies to delete |
| R9 | Disk ≥ about 2× the source database size; enough CPU/RAM for the restore | `BACKUP_RESTORE.md` §11 |
| R10 | A **maximum lifetime** you set (days, not weeks) and recorded deletion evidence for the staging cluster, the restored copy and the encrypted dump | DECISION D7 |
| R11 | A cost ceiling | DECISION |

## 2. Runtime-role permission matrix implied by the application

### 2.1 What is verified
- **VERIFIED — application code** (static scan of `apps/api/src` for every Prisma write and raw SQL write, and for row locks): the application **never issues DELETE or TRUNCATE** anywhere. It writes only the tables below. `SELECT … FOR UPDATE/SHARE` needs the UPDATE privilege in PostgreSQL, so row-locked tables need UPDATE even when rows are never updated.
- **VERIFIED — database triggers** (migrations): `payments`, `payment_reversals`, `invoice_adjustments`, `payment_idempotency_keys`, `invoice_voids` and all Phase 4 history tables **reject every UPDATE and DELETE** regardless of grants (`payments_immutable`: "payments are immutable; record an adjustment instead"); `invoices` cannot be deleted and issued invoices cannot change identity/amount; `stay_assignments`, `correction_proposals` and `transfers` have their own immutability triggers.
- **VERIFIED — what CI enforces** (`scripts/ci/g6b-preflight.js` `verifyPrivileges`): the runtime role **owns no objects**, has no CREATE on the schema, no CREATE and no TEMP on the database; **INSERT + SELECT only** on `audit_events` and eight append-only tables (`transfers`, `transfer_command_receipts`, `stay_assignment_replacements`, `transfer_finance_reviews`, `transfer_finance_resolutions`, `invoice_voids`, `correction_command_receipts`, `correction_finance_links`); **INSERT + SELECT + UPDATE** on every other application table; SELECT on the view `effective_stay_assignments`; nothing else. The migrator owns all tables. A separate verifier role has SELECT on `_prisma_migrations` only (CI only).
- **VERIFIED:** the schema has **no sequences** (UUID primary keys via `gen_random_uuid()`; no `SEQUENCE`, `nextval` or `serial` in schema or migrations), so there is no sequence privilege to grant or compare.
- **Limit of the scan:** it is a pattern-based static scan of source text; a query built dynamically or inside a library could be missed. The dynamic proof for any tighter matrix is running the full integration suite under exactly those grants on a disposable database (not done).
- **VERIFIED:** this matrix is what the tested code and the 342-test run executed against; **nothing tighter has been tested**.

### 2.2 The matrix (generated from the three sources above)
† = used only by gated Phase 4 features that are disabled in this release (corrections financial apply, transfers).

| Table | App writes (code) | Row-locked `FOR UPDATE/SHARE` | DB trigger on UPDATE/DELETE | CI-enforced runtime grant | Code-derived minimum | Differs |
|---|---|---|---|---|---|---|
| `admissions` | INSERT, UPDATE | yes | — | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `audit_events` | INSERT | — | — | SELECT, INSERT | SELECT, INSERT |  |
| `beds` | INSERT, UPDATE | yes | — | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `bookings` | INSERT, UPDATE | yes | — | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `check_ins` | INSERT, UPDATE | yes | — | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `check_outs` | INSERT, UPDATE | — | — | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `correction_command_receipts` † | INSERT | — | UPDATE / DELETE | SELECT, INSERT | SELECT, INSERT |  |
| `correction_finance_links` † | INSERT | — | UPDATE / DELETE | SELECT, INSERT | SELECT, INSERT |  |
| `correction_proposals` † | INSERT, UPDATE | yes | DELETE; UPDATE | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `enquiries` | INSERT, UPDATE | yes | — | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `enquiry_follow_ups` | INSERT | — | — | SELECT, INSERT, UPDATE | SELECT, INSERT | **yes** |
| `floors` | INSERT, UPDATE | — | — | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `invoice_adjustments` | INSERT | — | UPDATE / DELETE | SELECT, INSERT, UPDATE | SELECT, INSERT | **yes** |
| `invoice_voids` | INSERT | — | UPDATE / DELETE | SELECT, INSERT | SELECT, INSERT |  |
| `invoices` | INSERT, UPDATE | yes | UPDATE / DELETE | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `login_throttles` | INSERT, UPDATE | — | — | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `memberships` | none (read only) | — | — | SELECT, INSERT, UPDATE | SELECT | **yes** |
| `organizations` | none (read only) | — | — | SELECT, INSERT, UPDATE | SELECT | **yes** |
| `payment_idempotency_keys` | INSERT | — | UPDATE / DELETE | SELECT, INSERT, UPDATE | SELECT, INSERT | **yes** |
| `payment_reversals` | INSERT | — | UPDATE / DELETE | SELECT, INSERT, UPDATE | SELECT, INSERT | **yes** |
| `payments` | INSERT | — | UPDATE / DELETE | SELECT, INSERT, UPDATE | SELECT, INSERT | **yes** |
| `properties` | INSERT, UPDATE | — | — | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `residents` | INSERT, UPDATE | yes | — | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `rooms` | INSERT, UPDATE | — | — | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `sessions` | INSERT, UPDATE | — | — | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `stay_assignments` † | INSERT, UPDATE | yes | DELETE; UPDATE | SELECT, INSERT, UPDATE | SELECT, INSERT, UPDATE |  |
| `stay_assignment_replacements` † | INSERT | — | UPDATE / DELETE | SELECT, INSERT | SELECT, INSERT |  |
| `transfer_command_receipts` † | INSERT | — | UPDATE / DELETE | SELECT, INSERT | SELECT, INSERT |  |
| `transfer_finance_reviews` † | INSERT | — | UPDATE / DELETE | SELECT, INSERT | SELECT, INSERT |  |
| `transfer_finance_resolutions` † | INSERT | — | UPDATE / DELETE | SELECT, INSERT | SELECT, INSERT |  |
| `transfers` † | INSERT | — | UPDATE / DELETE | SELECT, INSERT | SELECT, INSERT |  |
| `users` | UPDATE | — | — | SELECT, INSERT, UPDATE | SELECT, UPDATE | **yes** |
| `effective_stay_assignments` (view) | n/a | — | — | SELECT | SELECT | |

**"Differs" rows — CI grants more than the code needs (all VERIFIED by the scan):**

| Table | Extra grant in CI matrix | Is it usable today? |
|---|---|---|
| `payments` | UPDATE | **No** — trigger rejects every UPDATE; the code never updates payments |
| `payment_reversals` | UPDATE | **No** — trigger rejects it |
| `invoice_adjustments` | UPDATE | **No** — trigger rejects it |
| `payment_idempotency_keys` | UPDATE | **No** — trigger rejects it |
| `enquiry_follow_ups` | UPDATE | Yes, but unused by code |
| `memberships`, `organizations` | INSERT, UPDATE | Yes, but unused: the application only reads them (provisioning uses the operator CLI with the migrator role) |
| `users` | INSERT | Yes, but unused (code only updates; provisioning is by CLI) |

### 2.3 The `UPDATE payments` discrepancy
- `BACKUP_RESTORE.md` §6.3 step 4 says the runtime role must **not** be able to update or delete `audit_events`, `invoice_voids` or `payments`. CI's matrix grants UPDATE on `payments`. **Both statements are true of different things**: the *privilege* is granted in CI's matrix, but the *row-level trigger* makes any payment UPDATE fail, and no code path updates payments.
- **ASSUMPTION:** production grants equal CI's matrix. **Unknown until the owner reads them** from the restored copy; the drill proves restored == source only.

### 2.4 DECISION D2 — **Option 1 selected provisionally (2026-11-13)**; options kept for the record
| Option | Content | Tested? | Effect on the discrepancy |
|---|---|---|---|
| **1 — selected** | Exactly CI's matrix (§2.1) | **Yes** — what all verified runs used | UPDATE on `payments` remains but is unusable; the runbook §6.3 wording has been corrected accordingly (uncommitted, D4) |
| 2 | Code-derived minimum (§2.2 last column) | **No** | Resolved: no UPDATE on payments |
| 3 *(my recommendation)* | CI's matrix **minus** the four trigger-blocked UPDATE grants (`payments`, `payment_reversals`, `invoice_adjustments`, `payment_idempotency_keys`) | Not as-is; zero functional risk because the triggers already forbid those updates | Resolved: runbook §6.3 becomes true for `payments` |

Whichever you choose, the drill must additionally check the restored **runtime-role privileges against the chosen matrix**, not only against the source (checklist §12.5 item 3). Adopting Option 2 or 3 in production is a **separate infrastructure change** (not authorized) and should be preceded by running the full integration suite on a disposable database with those exact grants (an engineering change to the test harness, i.e. a new candidate, not done here). Correcting the wording in `BACKUP_RESTORE.md` would also change PR #2's tree; I have **not** edited it.

Not asked of the application, VERIFIED by CI: owning objects, CREATE, TEMP, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN — none.

## 3. Path A — requirements and evidence still missing

Requirements: (1) a platform backup restorable into a **new** service, never in place; (2) the latest backup's timestamp inside the accepted window (RPO 24 h is a planning target; RTO 4 h stays provisional); (3) restored service isolated per §1 R2–R5; (4) PostgreSQL 17 tools via the `docker-exec` runner (VERIFIED: image 17.11, `plan` accepted); (5) staging cluster per §1; (6) `--with-acl` mandatory with the §12 role procedure.

**Evidence still missing (none is in the repository; all need you):**
| # | Missing | Collected from |
|---|---|---|
| M1 | Hosting platform and plan actually used (runbook says Railway; elsewhere "partly open") | your account |
| M2 | Backups enabled; schedule and retention; latest backup time and age | Backups screen |
| M3 | Restore creates a **new** service (not only in place) | platform docs / support |
| M4 | Production server major version and the restored service's (must match, 17.x) | read-only query |
| M5 | Whether the platform restore carries database **roles**, incl. the read-only dump role | restored copy |
| M6 | Network reachability of the restored service from your machine/container; SSL mode; how to restrict to you only | platform |
| M7 | Names of the runtime, migrator and read-only roles | production |
| M8 | **Production's actual grants for the runtime role** (to compare with the chosen matrix, §2.4) | restored copy; use the tested negative-check query form of checklist §12.5 extended to all 32 tables × SELECT/INSERT/UPDATE/DELETE, or the repository's own `readPrivileges` query in `scripts/ci/g6b-preflight.js` |
| M9 | Database size, for disk and recovery-time estimates | restored copy |
| M10 | Platform support for separate projects/accounts and IP allow-listing (decides §1 feasibility) | platform |

## 4. Off-platform encrypted backup — options

| Option | What it is | RPO | Needs | Main risk |
|---|---|---|---|---|
| A | **Manual** encrypted dump by you (before each release and on a schedule you commit to), stored in owner-controlled storage separate from the hosting account | the interval you keep | storage account; the drill script's encryption; passphrase file | Depends on you remembering; sole operator |
| B | **Scheduled job** (cron service) dumping with the read-only role, encrypting before upload, write-only credentials to a versioned private bucket; alert if nothing new for 36 h (runbook §3.2 proposal) | about 24 h | provider, credentials, cost, job runner, alerting recipient | Secrets stored in the job; more moving parts |
| C | Third-party managed backup service | vendor-defined | vendor trust, contract, data location | Another holder of personal data |
| D | None for the pilot, accepted in writing | platform backups only | your written acceptance (checklist §10 statement 3) | Single failure domain: account loss, accidental service deletion, provider incident |

**Minimum safe configuration (any of A–C):** custom-format dump (`pg_dump --format=custom --serializable-deferrable`, as the drill uses); a **read-only** database role; TLS; encryption **before** the data leaves the machine or job (no plaintext dump on disk); storage in an **account separate from the hosting platform**, private, versioned, access by you only; the encryption passphrase **stored separately from the storage credentials**; retention you set (runbook proposes 14 daily / 8 weekly / 12 monthly — a proposal, not a decision); a **successful restore** of an off-platform copy at least monthly (the runbook's integrity proof is a restore plus comparison, not a checksum); a recorded record of which passphrase protects which backup dates.

**Passphrase recovery implications (important with a sole operator):**
- The drill script's encryption (`openssl enc -aes-256-cbc -pbkdf2 -iter 600000`) is symmetric and **unauthenticated**: **a lost passphrase makes every backup unreadable, and there is no recovery**; a tampered file is detected only when the restore fails. The runbook prefers an authenticated tool such as `age` (needs installation approval, none is installed).
- The runbook's mitigation — a second sealed copy held by a second person — **cannot be met** until a second person exists (no deputy). Interim choices are yours (DECISION D6): a password manager with an emergency-access feature, a sealed paper copy stored in a physically separate place, and/or a trusted person holding a sealed envelope — I nominate no one. Test decryption of a real backup in every drill; rotate the passphrase when anyone with access leaves and keep old passphrases for old backups.
- With `age` (if approved later) a job needs only a **public** key; the private key stays offline — a compromised job cannot decrypt, but losing the private key is equally unrecoverable.
- **Recommendation (DECISION D5):** Option A for the pilot, graduating to B when operations justify it, with D (written acceptance) only as a conscious fallback.

## 5. What is still incomplete — exact owner fields and authorization rows

**Decisions made provisionally (§0):** D1–D9. **Still open:** (a) the **hosting platform and plan** (D9) and the **production data region** (D8) — blank fields, required before anything is provisioned; (b) **D7** — what starts the lifetime clock if the evidence review is delayed or fails, and whether deletion at 24 hours is pre-authorized or asked each time; (c) the **password manager and recovery arrangement** chosen for D6; (d) **when to commit and push** the §6.3 correction (D4), which creates the new candidate; (e) the storage account and schedule for the Option A dump (D5); (f) production's **actual grants** (M8), which D2 requires to be compared with the CI matrix; (g) the §6.2 wording about `audit_events` (found, not changed).

**Checklist `docs/release/BACKUP_RESTORE_OPERATOR_CHECKLIST.md` — incomplete (all blank):**
- §10: **7 checkboxes**; the interim passphrase-mitigation text (statement 2); statement 3's choice (☐ implement — target date, or ☐ accept none exists); **owner name**; **date**; "seven confirmations complete? yes/no and open items"; "authorization to begin" (currently NOT GIVEN).
- §2: **7 Done/date cells** (confirmations 1–7) with their evidence.
- §9: **11 authorization rows**, each needing *Authorized by*, *Date* and *Scope* (33 cells), currently all "not yet authorized": (1) take the pre-release backup · (2) restore the latest platform backup into a new separate service · (3) provision the isolated staging cluster · (4) start the local PostgreSQL 17 tools container · (5) run the read-only queries on the restored copy · (6) create the minimal staging roles · (7) run the restore drill with `--with-acl` · (8) enable the temporary runtime login and run the smoke test · (9) cleanup: drop the drill database and staging roles · (10) delete the restored copy, staging cluster and artifacts after review · (11) implement the off-platform backup.
- `docs/ops/BACKUP_RESTORE.md` §10 evidence log: **8 rows** (Layer 1 schedule/retention, Layer 2 decision, passphrase custody, roles named, drill 1, drill 2 — the exit criterion, measured RTO, Layer 1 restore tried).
- Evidence items M1–M10 above and checklist §13.

**Not requested and not given:** any production or infrastructure operation. Backup/restore readiness is **not established**; the merge decision remains **BLOCKED — owner confirmation required**.
