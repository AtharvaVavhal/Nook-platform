# Authoritative repository consolidation

## Scope approval

The owner authorized local consolidation on 2026-12-04 from `/Users/atharva/Downloads/nook-pilot`, retaining all merged functionality and V1.1 safeguards. `nook-phase4-1` supplies approved feature changes only. No commit, push, merge, deployment or production mutation is authorized by this document.

The integration adds owner deposit workflows and receipts using the V1.1 ledger, a deposit dashboard and pending refund list, resident deposit visibility, checkout/cancellation acknowledgement, and owner/resident vacating notices. Notice policy is exactly 30 calendar days from recording in India, without a minimum stay or automatic penalties. Offline receipt dates are audited without backdating the recorded notice clock.

All 32 authoritative historical migrations are immutable. The only new migration is `20261208100000_vacating_notices`.

## Rollback compatibility

Use application rollback only to the authoritative V1.1 foundation after verifying authentication, PostgreSQL grants, Prisma client compatibility and all ledger/reconciliation triggers. Keep the 33-migration database and every financial and notice row. The older application must tolerate the extra notice table; its checkout path must retain the notice completion trigger and required runtime UPDATE grant. Disable notice entry in the application while rolled back. Confirm backups include the extra table and the actual 33-migration fingerprint. A forward corrective migration is required if compatibility cannot be established. Never drop deposit/notice tables, database types, history or integrity triggers.

## Interrupted-session closure — 2026-12-05

The resumed work preserved both original repositories before changing implementation. The permanent private recovery directory is `/Users/atharva/Downloads/nook-preservation-20261205` (directory mode 0700). Both prior working-file archives passed their recorded SHA-256 and every archived file hash; the 126-ref bundle verified as complete history. Fresh snapshots of integration, authoritative and older working trees were also hashed and verified. Credentials, raw logs, encrypted synthetic database backup and its test identity are outside Git. No commit, push, reset, deployment or production migration was performed.

### Working-tree reconciliation

Both integration and authoritative HEADs remain `99b7464e95acbbf31e71c07b2f720493fa0ba7f9`, based on main `342e473aab37e003f4aa9fa7b4c3de207b6af079`. Before recovery, integration had 12 unique files, authoritative had 6, and 107 shared files differed (56 were generated Prisma files). Integration was the more complete implementation: V1.1 ledger-based reversal/opening reporting, separate resident authentication/CSRF routes, working dashboard endpoints, notice integration tests, schema/CI/grants/restore alignment and an executable, tenant-safe notice migration.

The three authoritative-only source files (`deposit-settlement.ts`, `ResidentDeposits.tsx`, `ResidentVacatingNotice.tsx`) were retained and included in compilation, lint and tests. The three unique security/superadmin documents remain unchanged and untracked in the authoritative tree, and are also preserved privately; they are excluded from the proposed commit manifest. Superseded draft bytes are recoverable from the verified archives. Consolidation uses selected files with saved before/after hashes and refuses changed target preconditions; dependencies, repository metadata and build directories are not copied.

### Failed checks and corrections

- The latest recovered full log was 643/644; the corrections performance fixture rejected an invalid check-out chronology. The prior session had already moved its check-out and proposal to explicit, ordered timestamps after check-in. That correction was retained, with lifecycle assertions unchanged.
- The later corrections log was 60/61: its sequence grant hard-coded `nook_ci_full_runtime`, while this isolated cluster uses a different verified runtime role. The grant now reads the actual role from the guarded runtime connection and quotes it in PostgreSQL. No application privilege or retry assertion was relaxed. The complete performance/corrections suite now passes 61/61.
- The browser's owner-tab timeout occurred at `#vacating-notices` with document visibility `hidden`, readiness `complete` and the exact text predicate already true. Chrome paused its animation-frame polling after the resident tab opened. The test now explicitly reactivates the owner tab and retains its wait; it additionally verifies the resident, booking, approved status, intended departure and India submission date. The timeout is unchanged.
- Checkout outstanding rent counted credits twice because `paidAmount` already includes them. The summary now uses the existing finance invariant `amount - paidAmount`. A real API regression failed before the fix and now confirms a 5000 invoice with a 1000 credit owes 4000, then 3000 after a 1000 payment.
- Owner notice timestamps were sliced as UTC dates, making a 30-day India-calendar notice appear one day longer near midnight. Timestamp display, offline receipt defaults and future-date validation now use India calendar dates; date-only values remain unchanged. A regression covers both sides of 18:30 UTC.
- Restore comparison exposed PostgreSQL flattening one redundant nested AND group in the historical deposit money CHECK. The read-only verifier now canonicalizes only that exact deparser spelling with its original bounds; no database constraint or migration was changed. All 1106 source/restored facts then match. A transaction on the disposable restored database deliberately weakened a bound, confirmed the fingerprint changed, and rolled back; every other fact remained identical.
- An attempted rerun against the previous populated test database produced four fixture setup failures: fixed phone numbers collided with earlier resident accounts. The unique-phone constraint correctly refused these writes. The final standard CI run used a newly created, marked disposable database with all 33 migrations and the original seed fixtures. The old database and evidence were retained. An orphan fault-injection sequence from the interrupted failed grant also remains only in that old forensic database; production privileges were not expanded to hide it.

### Verification results

| Check                                                         | Result                                                                                       |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Final standard full regression, 26 integration files          | 644 passed, 0 failed; 1 optional performance probe skipped by the standard CI profile        |
| Independent complete corrections/performance run              | 61 passed, 0 failed, 0 skipped                                                               |
| Final API/web/resident/platform unit suites                   | 873 / 197 / 54 / 13 passed, 0 failed                                                         |
| Offline CI/ledger tests retained from recovered run           | 803 passed, 0 failed; CI implementation and migration SQL remained unchanged during recovery |
| Scope guard                                                   | 18/18 checks; 76 guard self-tests passed                                                     |
| Real local browser acceptance                                 | PASS; 10 screenshots, no page errors                                                         |
| Resident browser regression evidence retained                 | 62 passed, 0 failed, 0 skipped                                                               |
| TypeScript, ESLint, required Prettier checks, diff whitespace | PASS                                                                                         |
| All workspace builds, final owner-web rebuild                 | PASS                                                                                         |
| Prisma validation and baseline secret scan                    | PASS                                                                                         |
| Fresh installation / applied ledger                           | 33 successful migrations, every checksum matches, no unfinished migrations                   |
| Historical SQL                                                | All 32 authoritative historical files unchanged; all 26 shared historical files identical    |
| Existing 32-to-33 upgrade and DDL rollback evidence           | PASS; 46 historical tables and deposit ledger preserved                                      |
| Production privilege matrix on disposable database            | Zero violations; runtime restrictions and read-only backup role verified                     |
| Encrypted backup/decryption and actual PostgreSQL restore     | PASS; every source/restored fingerprint fact identical                                       |
| Deposit reconciliation and notice policy/tenant checks        | Zero violations before and after restore                                                     |

Approved functionality is covered by the retained unit/browser evidence and the final authoritative regression manifest: Studio/layout persistence, resident registration, permanent hostel QR generation, Superadmin Phases 0–2, deposit Parts 1–3, opening balances, reversals, receipts, pending refunds, owner/resident visibility, 30-day notices with no minimum stay, checkout/cancellation safeguards, tenant isolation and authorization. Live acceptance uses the real local API and PostgreSQL with synthetic data and mock SMS; it includes owner collection, print receipt, resident deposit and notice entry, owner approval display, Studio and superadmin MFA.

### Migration inventory and readiness

See `CONSOLIDATION_MIGRATIONS.md` for the exact 33 names and SQL SHA-256 values. Integration and final authoritative working trees contain 33 directories (32 committed historical plus the new unapplied notice migration); the older source contains 27 (26 historical plus its original draft). The only added migration is `20261208100000_vacating_notices`, SQL SHA-256 `e1c1c715cc64b56f3ae865a81a4efea58d2e8c4401146b295b7e462680eb6fa1`. The 33-name backup fingerprint is `0e1fdca60741f2e12730459c9c268894f139db6d9a89bed86956a8f4670cec50`; the actual disposable database ledger was verified against it. Do not apply this fingerprint to an unverified production ledger.

The final authoritative location is `/Users/atharva/Downloads/nook-pilot`, branch `feat/deposit-notice-integration`. A private final manifest and verified source archive accompany the original snapshots. Full source equality between the tested integration tree and the permanent repository is required after the selected-file consolidation. Unique original documents are preserved separately from the implementation manifest.

PR content is ready for owner approval after local consolidation verification. Commit/push remain unapproved. Hosted CI and any deployment/production migration remain future steps. The full-suite synthetic database intentionally contains 37 paid-amount fixture drifts, 2 adjustment-total fixture drifts and 2 legacy cancelled invoices without void records; their fingerprints were preserved exactly across restore. All six deposit and notice invariant counts are zero. These test-fixture counts are not evidence about production. Build output retains existing bundle-size and Vite configuration warnings; local acceptance deliberately uses same-origin API proxies and does not prove external hosting or real SMS delivery. No additional features were added.
