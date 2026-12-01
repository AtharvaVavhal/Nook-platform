# First pilot — owner decisions required

Prepared 2026-11-13 from `main` at `caf57fcb54209a99674e4c362d00a6444506ba8f`. **Nothing below is decided.** "Recommendation" is the auditor's suggestion, not a selection, and is never recorded as an owner decision. No approval has been given or implied by this document. The unsigned `PILOT_RISK_ACCEPTANCE.md` is not edited or relied on.

## Evidence sources
`docs/release/POST_MERGE_PRODUCTION_READINESS_AUDIT.md`, `docs/release/PILOT_RELEASE_READINESS.md`, `docs/ops/{WEB_API_TOPOLOGY,BACKUP_RESTORE,OBSERVABILITY,INVOICE_SCHEDULER}.md`, `docs/release/FIRST_PILOT_WORKFLOW_ASSESSMENT.md`, and live read-only checks on 2026-11-13.

## Limitations
Some options depend on facts not yet verified (Vercel settings, Railway backup capability). Where so, the decision is marked **needs evidence first**.

## How to use
Answer each decision in your own words (Option letter or free text). Each blocks the tasks listed in `FIRST_PILOT_EXECUTION_PLAN.md`. Decisions marked **Gate** must be made before the named gate can complete.

---

## A. Pilot definition and scope (G0)
| ID | Decision | Options | Recommendation | Blocks |
|---|---|---|---|---|
| D-01 | **Sign the pilot risk acceptance** (§3 rows, §4 expiry date, §5 name/date/signature, personally) | Sign as written / change conditions and sign / do not accept | You complete it; I will not. The "merge/deployment does not trigger production deployment" row cannot honestly be "Confirmed" until D-11 and G5-1 are done | G0-1, G8 |
| D-02 | **Pilot operating model** | A. Staff-operated (current product: owner and manager sign in; residents are records). B. Tenant self-service with phone OTP and tenant accounts (not built; OTP and resident accounts are out of scope in `MILESTONE_0_SCOPE.md:19`, `PHASE_3_SCOPE_REGISTER.md:18`, `STAFF_ROLE_AND_MEMBERSHIP_CONTRACT.md:314`) | A for the first pilot; treat B as a separate, later scope decision with its own security review | G0-2, G7-3 |
| D-03 | **Pilot limits** | Name the hostel; maximum beds (about 100); number of staff users; start date; data you will enter on day one | Fix them in writing; it is also an input to the risk acceptance (§3 "limit pilot scope") | G0-3 |
| D-04 | **Payments** | A. Manual recording only (`CASH`, `UPI`, `BANK_TRANSFER`). B. Online payment gateway (new scope) | A; no gateway code or credentials exist | G0-4 |
| D-05 | **Overstay approval meaning** | A. Approving a booking extension is the overstay approval (current behavior; overstay days are not billed unless extended). B. A separate approval step is required | A, if it matches your meaning | G0-5, G7-1 |
| D-06 | **What "payment reconciliation" means for the pilot** | A. Reports and outstanding views, checked by hand against receipts/UPI/bank statements. B. A bank/UPI statement import tool (new scope) | A for the first pilot | G0-6, G7-1 |
| D-07 | **Monthly invoicing mode** | A. Manual: staff run "generate monthly invoices". B. Scheduled job (approve each step in `INVOICE_SCHEDULER.md` §5; needs a cron service) | A for the first pilot; B later | G0-7 |
| D-08 | **KYC / identity documents** | A. Handled on paper outside Nook (profile shows status read-only). B. Upload and verification (not built; storage and retention policy needed) | A | G0-8 |

## B. Hosting, domains and deployment shape (G4, G5)
| ID | Decision | Options | Recommendation | Blocks |
|---|---|---|---|---|
| D-09 | **Which hostname serves the Nook web app** | `trynook.in` (what `WEB_API_TOPOLOGY.md` assumes; it is currently a 308 redirect to `www`, the countdown site), `app.trynook.in` (routed today to a placeholder by the separate `trynook` repo), or another | Pick one; it fixes `WEB_ORIGIN` (exact origin) and `VITE_API_BASE`. Keep the countdown site undisturbed | G0-9, G5-2 |
| D-10 | **`api.trynook.in` cut-over** | Approve a plan to move the `api` record to Railway. Today it serves a static placeholder from the `trynook` repo through Vercel, and DNS is on Vercel nameservers (with a wildcard) | Approve only after a written, reviewed procedure exists (G1-8); change DNS in the same place the zone lives | G0-10, G5-3 |
| D-11 | **Vercel access and identity** | Authorize read access (or read Settings → Git and Domains yourself) to confirm which project serves each hostname and that no project is connected to `Nook-platform`. Tell me whether `nookcd` is private/renamed or is `trynook` | Do this before any deploy decision. Needs evidence first | G0-11, G5-1 |
| D-12 | **Railway deployment shape** | Connect `@nook/api` to the `Nook-platform` repo and branch? Auto-deploy off until authorized? Keep or remove the `@nook/web` service (a static Vite app, destined for Vercel)? | Auto-deploy off; remove or ignore `@nook/web`; deploy only on explicit authorization | G0-12, G4-2 |

## C. Database, backups and keys (G2, G3)
| ID | Decision | Options | Recommendation | Blocks |
|---|---|---|---|---|
| D-13 | **Production roles and grants** | Approve writing and reviewing a roles-and-grants procedure (migrator, runtime, read-only backup roles); decide who holds each credential | Approve; use separate roles, runtime role has no DELETE and no UPDATE on `audit_events` and `invoice_voids` (`BACKUP_RESTORE.md` §6.3 step 4) | G0-13, G2-1 |
| D-14 | **Migration runbook (G-16)** | Approve writing the migration command, verification queries and abort criteria; confirm a verified pre-migration backup is mandatory (you already decided it is) | Approve | G0-14, G1-6, G2-3 |
| D-15 | **Backup path** | Capture Railway Volume/Backups evidence (dashboard); confirm AWS account owner, region and S3 as destination; confirm GitHub Actions scheduling and where the workflow lives | Capture dashboard evidence first. Needs evidence first | G0-15, G3-1, G3-5 |
| D-16 | **Encryption-key custody** | Name R1 (owner), R2 (offline recovery holder, with a second person) and optionally R3 (deputy); choose physical locations; hardware token or not; rotation interval | Approve the design in `Nook-Backup-Audit/…/KEY_CUSTODY_DESIGN.md` or amend it. Without a second custodian the "no single operator" requirement is not met | G0-16, G3-2 |
| D-17 | **Retention coupling and legal retention** | Confirm 14/8/12 backup retention, pre-migration retention (180 days proposed), key retention ≥ longest backup retention, and the accountant's period for finance records | Accountant to confirm | G0-17 |

## D. Security, monitoring and incidents (G6)
| ID | Decision | Options | Recommendation | Blocks |
|---|---|---|---|---|
| D-18 | **Error alerting** | Approve Sentry setup (region — EU if offered; recipients; backup person) and decide whether an uptime monitor is required (`OBSERVABILITY.md` §6–7) | Approve both; today no alert would fire | G0-18, G6-1 |
| D-19 | **Incident roles** | Name the person for each role in `BACKUP_RESTORE.md` §7: owner, operator, second operator, developer on call, communicator | Fill the table before any pilot | G0-19, G6-6 |
| D-20 | **Independent validation** | Decide who validates tenant isolation and authorization independently (the exit criterion says "independently validated") and to what depth | Name a reviewer; scope it | G0-20, G6-3 |
| D-21 | **Log retention** | Record what the Railway plan keeps; decide whether a log drain is needed (cost, vendor, personal data) | Record first | G6-5 |

## E. Process
| ID | Decision | Options | Recommendation | Blocks |
|---|---|---|---|---|
| D-22 | **Commit policy for planning and release documents** | Approve a pull request that adds the untracked release documents and these planning files to the repo (they exist only on this laptop today) | Approve a PR with an explicit file list; no bulk `git add` | G1-4 |
| D-23 | **Final deployment authorization** | Define the form of the separate, explicit deployment authorization and who gives it | Written, after G8 evidence | G8-1 |

## Decisions already made by you (recorded, not re-asked)
- Railway PostgreSQL is the primary database; AWS RDS is not used.
- AWS S3 is the planned off-site backup destination; nothing is provisioned until you approve.
- Backups: scheduling through GitHub Actions, script outside the repo, RPO 24 h, RTO 4 h (provisional), retention 14 daily / 8 weekly / 12 monthly, quarterly restore drills, mandatory pre-migration backup.
- Deployment is deferred; no deployment has been authorized.

## Not decided here
Whether the pilot may start; whether any risk is acceptable; whether any environment may be changed.
