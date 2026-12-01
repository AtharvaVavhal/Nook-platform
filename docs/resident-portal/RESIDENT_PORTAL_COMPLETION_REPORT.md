# Resident portal completion report

Verified 2026-11-26. **The existing read-only resident product is implemented and locally tested; production release remains BLOCKED.** This execution repaired real authentication, logging, capture and display defects. It did not create unsupported product features or activate an external provider.

## Actual implementation inventory

The separate React/Vite workspace is `apps/resident`. `App.tsx` gates on the server profile, with `AuthContext`, `LoginPage`, `AppShell`, `ProfileMenu`, `ErrorBoundary`, the API/CSRF client, resource cancellation, route parsing, date/money formatting, reusable feedback/layout components and Nook token styles. It stores no session secret in browser storage; the API sets HttpOnly cookies. Frontend protection is UX only; server guards enforce access.

| Screen / route             | Implementation and genuine capability                                                                    |
| -------------------------- | -------------------------------------------------------------------------------------------------------- |
| Signed-out gate (any hash) | Phone input, request, code verification, resend cooldown, retry and sign-out/session-ended notices.      |
| `#/`                       | HomePage: resident identity, rent summary, stay, recent real invoice/payment records and links.          |
| `#/stay`                   | StayPage: current allocation, upcoming bookings, previous checkout, none and under-review states.        |
| `#/rent`                   | RentPage: read-only rent overview and paginated invoices.                                                |
| `#/rent/invoice/:uuid`     | InvoicePage: owned invoice and its recorded payments.                                                    |
| `#/payments`               | PaymentsPage: paginated recorded payments. No collection or checkout.                                    |
| `#/payments/receipt/:uuid` | ReceiptPage: JSON-backed receipt, recorded balance and reversal warning. No payment-success simulation.  |
| `#/profile`                | ProfilePage: approved masked profile, organisation and status; current-session logout. No self-edit API. |
| Unknown/malformed hash     | Explicit NotFoundPage; invalid resource IDs are not sent to the API.                                     |

`ResidentAuthCoreModule` provides authentication, sessions, persistent throttles, audit and SMS dispatch. `ResidentAuthModule` and `ResidentAccountModule` expose sign-in and staff account administration. `ResidentSelfModule` uses `ResidentSelfService`, its DTO selectors/mappers, `FinanceService` and `StaySummaryService`.

### Complete resident API inventory

| Endpoint under `/api/v1`          | Authentication / authorization and data boundary                                                                                                                                 |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/resident-auth/csrf`         | Public, portal-enabled guard, no-store; distinct resident CSRF cookie.                                                                                                           |
| POST `/resident-auth/otp/request` | Public, exact resident origin, portal-enabled, phone/address throttles and atomic resend lock. Generic content for valid numbers, including absent accounts and failed delivery. |
| POST `/resident-auth/otp/verify`  | Public, exact resident origin, portal-enabled, challenge attempt bounds and phone/address failure throttles. Generic invalid-code response.                                      |
| GET `/resident-auth/me`           | Resident session only, portal enabled; minimal identity.                                                                                                                         |
| POST `/resident-auth/logout`      | Resident session only, portal enabled, exact resident origin plus resident CSRF; server revocation and cookie expiry.                                                            |
| GET `/me`                         | `resident.self.read`; account, resident and organisation from authenticated context; masked profile.                                                                             |
| GET `/me/stay`                    | Same permission; stay summary takes only the context's organisation/resident pair.                                                                                               |
| GET `/me/rent-summary`            | Same permission; aggregate restricted to resident/organisation and visible billable statuses.                                                                                    |
| GET `/me/invoices`                | Same filters; bounded pagination. Draft/cancelled invoices are excluded.                                                                                                         |
| GET `/me/invoices/:id`            | UUID validation plus resident/organisation/status filter; foreign records are indistinguishable 404s.                                                                            |
| GET `/me/payments`                | Resident/organisation filters and bounded pagination; masked references.                                                                                                         |
| GET `/me/receipts/:id`            | Ownership checked before calling the existing tenant-scoped finance receipt builder; foreign records are 404s.                                                                   |

All protected resident endpoints use the global default-deny AccessGuard and a revalidated resident session. Staff sessions cannot access the resident surface. Resident sessions have only `resident.self.read` and cannot call staff routes. CORS narrows browser origins but is not used as an authorization boundary. All resident responses, including failures, are no-store.

Staff onboarding is six `/resident-accounts` routes: POST and GET collection, and POST `/:id/suspend`, `/:id/revoke`, `/:id/reactivate`, `/:id/phone`. Permission decorators gate reads/management; provisioning and changes also require OWNER in the service. Writes use the owner's organisation and audit transactions. Phone or status changes invalidate sessions and unused challenges. ResidentController/ResidentHistoryController are staff surfaces, not additional resident capabilities.

### Data inventory

Resident authentication uses `resident_accounts`, `resident_otp_challenges`, `resident_sessions`, `resident_auth_throttles`; all business relations remain in the existing organisation/resident model. Provisioning references users and writes `audit_events`. Stay reads use residents, bookings, admissions/check-ins/check-outs, properties/floors/rooms/beds, audit history and the existing effective assignment/replacement logic. Finance reads use invoices, payments, receipt snapshots and the established reversal/adjustment/void rules. No announcement/notification table or resident notification endpoint exists. No model, migration, grant, dependency or public API was added by this execution.

## Feature matrix

“Automated” means executed locally, not merely that a test exists. “Visual” means agent inspection of synthetic screenshots; it does not mean a live-host manual test. Real owner/provider operations were not performed.

| #   | Feature                     | Implementation status                                                                                                                            | Automated verification                                                                 | Manual / visual verification                                                   |
| --- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| 1   | Registration/onboarding     | Implemented owner-provisioned access; no resident self-registration by approved design.                                                          | API onboarding, duplicate/race, role and tenant tests passed.                          | Not manually provisioned.                                                      |
| 2   | Indian phone validation     | Implemented normalisation; 10 national digits starting 6–9; supported +91 spellings.                                                             | API and frontend positive/negative tests passed.                                       | Sign-in field inspected.                                                       |
| 3   | OTP request                 | Implemented generic request, cooldown and fail-closed dispatch; external delivery BLOCKED.                                                       | Unit/provider/real-DB request and concurrent limit tests passed.                       | Neutral request copy exercised by browser test. No handset test.               |
| 4   | OTP verification            | Implemented hash-bound six-digit challenge, expiry, attempts, newest-only and single consumption.                                                | Real-DB wrong/expired/replayed/concurrent tests passed.                                | Browser tests use synthetic OTP only.                                          |
| 5   | Session creation            | Implemented atomically with code consumption and eligibility recheck.                                                                            | Real-DB and browser session tests passed.                                              | No production sign-in.                                                         |
| 6   | Renewal/expiration          | Implemented 30-minute idle, 8-hour absolute; conditional renewal.                                                                                | DB expiry tests; 9 focused session tests and four detected mutations.                  | Not timed manually.                                                            |
| 7   | Logout                      | Implemented server revoke, origin/CSRF and cookie expiration.                                                                                    | Unit, DB and repeated-login browser tests passed.                                      | Keyboard menu inspected/tested.                                                |
| 8   | Authentication throttling   | Implemented persistent HMAC keys, per-number/address limits, atomic resend; request burst race fixed.                                            | 40 simultaneous requests admit exactly 20; DB tests passed.                            | Not manually load-tested.                                                      |
| 9   | Resident profile            | Implemented approved masked field set, read-only.                                                                                                | DTO exposure and DB ownership tests passed; route rendered at four widths.             | Route automation only.                                                         |
| 10  | Hostel and bed              | Implemented actual current/upcoming allocation, none and under-review states.                                                                    | DTO and DB allocation tests passed; stay route rendered.                               | Dashboard no-stay screenshot inspected; occupied data not manually inspected.  |
| 11  | Booking information         | Implemented current/upcoming/previous stay presentation, read-only.                                                                              | Real-DB stay tests and DTO tests passed.                                               | No live booking inspected.                                                     |
| 12  | Invoices and rent           | Implemented read-only summary, lists and invoice detail.                                                                                         | Real finance/ownership/isolation tests; decimal and date tests passed.                 | Dashboard summary inspected; invoice route automated.                          |
| 13  | Payment history             | Implemented recorded history and receipts, reversal display. Online collection is outside approved scope.                                        | Real-DB payment/receipt tests and browser navigation passed.                           | Receipt at 320px inspected.                                                    |
| 14  | Announcements/notifications | MISSING; no approved backend model/API. Removed unsupported login marketing claim.                                                               | Absence confirmed in source inventory; no feature test can pass for an absent feature. | Not available.                                                                 |
| 15  | Account security/settings   | Partially implemented: current-session logout and staff-controlled access/phone changes; no resident profile edits or all-device session UI/API. | Eligibility, revocation, roles, CSRF and cookie tests passed.                          | Keyboard account controls tested.                                              |
| 16  | Error/empty states          | Implemented loading skeletons, generic auth, retry, no-session, not-found, no stay/invoice/payment and under-review states.                      | Browser recovery and DTO/DB tests passed.                                              | No-stay and sign-in screenshots inspected. Not every state manually inspected. |
| 17  | Mobile responsiveness       | Implemented mobile navigation, safe areas and responsive layouts.                                                                                | 28 route/viewport checks; browser 320px long-content and safe-area tests passed.       | Selected 320/390/1440px screenshots inspected.                                 |
| 18  | Accessibility               | Implemented labels, paste/autocomplete, focus, keyboard controls, reduced motion and contrast tokens.                                            | Contrast, focus, distinct accessible links and Escape/menu tests passed.               | Selected screenshots inspected; no screen-reader or independent WCAG audit.    |
| 19  | Security/tenant isolation   | Implemented server-derived identity and scoped queries; production security release gate remains BLOCKED.                                        | Full PG17 suite and role/ID-manipulation/ownership tests passed.                       | No live penetration test or production ACL review.                             |

## Repairs completed

1. Capture revision 3 fixes secret-bearing unknown flags, unsafe body truncation and fully Unicode-escaped keys; preserves the original owner package and safety gates.
2. OTP request throttling now admits at the atomic upsert instead of trusting an earlier unlocked read. The request service stops before account lookup when a competing request consumed the allowance.
3. Session renewal now conditionally updates only a nonrevoked, unexpired session with an eligible account. A revocation/status change observed at that write returns unauthenticated, rather than returning a previously loaded context.
4. Log scrubbing covers resident cookie names, named OTP/verification-code values and error names. Development mock diagnostics no longer pass the OTP into any log sink. The test-only in-memory outbox remains available to synthetic integration tests; production still refuses mock.
5. Login/resend no longer claim a code was sent or is on its way. Unsupported hostel-update marketing was removed. Profile organisation is no longer mislabeled as a physical hostel.
6. Invalid calendar dates and reversed billing periods display an em dash rather than a normalised/invented date.
7. New session tests are routed into the CI unit catalog; capture safety tests are wired into quality CI; resident CI now requires Chrome and runs browser regressions instead of silently skipping them. No hosted execution is claimed.
8. Corrected the stale Phase 2 pending approval description: the actual manifest records 5.2 approved on November 25. F2/5.3 and F4 remain untouched.

## Tests executed and exact results

See [machine-readable results](evidence/closure-2026-11-26/checks.json) and adjacent logs. Counts are per suite and overlap where one suite includes focused tests; they are not a percentage or a combined coverage score.

| Check                                                                             | Exact result                                                                           | Exit       |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ---------- |
| Full API unit/regression (`npm test --workspace @nook/api`)                       | 626 tests; 626 pass, 0 fail, 0 skipped                                                 | 0          |
| Resident unit/build/hosting tests                                                 | 45 tests; 45 pass, 0 fail, 0 skipped                                                   | 0          |
| Existing owner frontend unit suite                                                | 163 tests; 163 pass, 0 fail, 0 skipped                                                 | 0          |
| Resident browser regressions                                                      | 18 tests; 18 pass, 0 fail, 0 skipped (includes six safe-area subtests)                 | 0          |
| Full local PostgreSQL 17 integration with tightened grants                        | 458 tests; 438 pass, 0 fail, 20 skipped                                                | 0          |
| Capture safety                                                                    | Original 104/104; final revision 3 111/111                                             | 0 / 0      |
| CI-tool tests (`scripts/ci/*.test.js`)                                            | 764 tests; 764 pass, 0 fail, 0 skipped                                                 | 0          |
| Session mutation baseline / mutants                                               | 9 baseline tests pass; all 4 mutants detected                                          | 0 / each 1 |
| Capture mutation baseline / mutants                                               | 111 baseline checks pass; all 3 mutants detected                                       | 0 / each 1 |
| All workspace TypeScript                                                          | API, owner frontend, resident frontend pass                                            | 0          |
| Scoped ESLint and Prettier                                                        | API (format excludes generated), both frontends, CI scripts and capture files pass     | 0 / 0      |
| All workspace production builds                                                   | API and both frontends pass; resident no-source-map/hosting tests pass                 | 0          |
| Prisma validation / initial migration verifier / secret scan / static CI contract | Each passes locally; no DB used for validation                                         | each 0     |
| Scope guard self-tests                                                            | 65 tests; 64 pass, 1 expected real-tree governance failure                             | 1          |
| Actual scope guard                                                                | 16/18 checks pass: S1 existing `.env`, S6 unapproved WhatsApp file vocabulary fail     | 1          |
| Repository-wide ESLint                                                            | 39 errors in pre-existing marketing/operator/transfer-race files                       | 1          |
| Repository-wide Prettier                                                          | 178 files fail, including generated and pre-existing unrelated material | 1          |

The 20 integration skips are one opt-in performance probe and 19 opt-in A6 stress scenarios. Their [exact names](evidence/closure-2026-11-26/integration-skips.txt) are retained; they were not run and are not included in the 438 passing cases. They are not resident tests. No flaky failure was silently retried: the initial sandbox API/capture attempt failed because loopback listen was prohibited and was rerun with permission. The first full API run failed four tests (stale throttle doubles and previous preview-log expectations); implementation/test contract corrections produced the passing final run. The first screenshot harness missed a reload after creating its synthetic session; corrected harness produced 32 screenshots, 28 signed-in route checks, zero overflow and zero page errors. The first isolated mutation setup failed to load decorator config; corrected baseline passed before any mutant was credited.

Repository-wide failures were not hidden with ignores or by rewriting preserved unrelated evidence. Hosted CI, dependency audit against a remote registry, live-host accessibility/security checks, external OTP delivery and production smoke tests were not run. Existing locked dependencies were used; no install or external audit request was sent.

## Security and database assessment

OTP hashes bind challenge, account and code with a secret-keyed hash; codes remain six digits with five attempts and five-minute expiry. Resend supersedes earlier live challenges; consumption and session creation are transactional. Failed delivery invalidates the challenge. Request limits are five per number/hour and twenty per address/hour; failed verification limits are ten per number and thirty per address per fifteen minutes. Cooldown remains thirty seconds. Session secrets are random, hashed at rest and placed only in separate HttpOnly resident cookies; production cookies are Secure and SameSite Strict. Eligibility and organisation consistency are checked server-side on every protected request.

The local PG17 suite exercises real SQL/Prisma queries and guards, including other residents in the same organisation, another organisation/hostel, manipulated invoice/receipt IDs, drafts/cancellations, staff/resident cookie separation, suspended/revoked/inactive residents, logout and phone changes. No per-resident database role or new RLS claim is made: the approved architecture enforces resident boundaries in the service using authenticated context, with composite tenant FKs beneath it. Ordinary authenticated reads are not assigned a new resident API quota; OTP endpoints have the existing persistent limits. Production edge limits and trusted-proxy settings still require platform verification.

The final resident migration is `20261119100000_resident_otp_auth`, SHA-256 `ac87503d6b047c428a44dfbbdcb30f5f52048c21848a8a3aa26b1015a3531558`. All 25 ordered migration hashes match the CI manifest. Composite account/organisation FKs protect challenges/sessions; account/resident identity is immutable; partial indexes enforce one open phone/resident and one live challenge; session token hashes are unique; expiry/account lookup and throttle indexes exist. No migration was edited or added. Runtime grants were checked locally with no UPDATE/DELETE/TRUNCATE on four immutable finance tables and four enabled immutability triggers. No production ACL or role matrix was changed.

Docker was initially unavailable; starting Docker Desktop allowed two fresh tmpfs, loopback-only PG17 runs. The final run passed and verified exact-container removal; the existing development database was not queried or migrated. Local engine/image evidence does not verify the hosted CI image, production migration history, production grants, backup restoration or RDS. Recovery recommendation is to disable resident exposure/provider and use reviewed forward repair; any destructive rollback or production restore requires a separate approved procedure and a demonstrated backup. No actual backup/restore rehearsal was performed here.

Generic response content is tested. Statistical timing indistinguishability with a live provider is not claimed; that remains a preactivation validation item. Independent security review, real-host cookie/CORS/CSP verification, monitoring/alert exercise and operational recovery evidence are outstanding.

## Changed files and preservation

The [changed-file inventory](evidence/closure-2026-11-26/changed-files.json) is relative to the freshly preserved working tree, not HEAD; it distinguishes this execution from existing uncommitted work. Before/after manifests, full status and patches are in the private timestamped snapshot directory. Important public source hashes are in [SHA256SUMS](evidence/closure-2026-11-26/SHA256SUMS). The after snapshot is verified separately in `preservation.json`; neither archive nor credentials belong in a deployment.

No commit, push, deployment, production migration, production configuration change, RDS provisioning, Renflair request or WhatsApp message was performed. See [remaining owner actions](OWNER_ACTIONS.md).

## Additional gate results and retained warning

- All three TypeScript checks: exit 0; all workspace builds: exit 0.
- Scoped API/resident/web/CI/capture ESLint and Prettier: exit 0. Root ESLint: exit 1, 39 errors. Root Prettier: exit 1, 178 files reported.
- Scope guard: exit 1, 16/18 checks. Scope/database guard self-tests: exit 1, 64/65 tests. Failures are recorded, not waived.
- Secret scan, initial migration verifier, Prisma schema validation and static CI contract: each exit 0. Prisma emitted an existing warning for a SetNull relation containing a required field: `StayAssignment.transfer` includes required `organizationId`. The corresponding historical composite FK has ON DELETE SET NULL. Runtime transfer deletion is forbidden; no deletion path was enabled, no historical SQL was edited, and this warning is retained for reviewed forward-schema cleanup. Schema validation passing does not erase that warning.
- Remote dependency audit, hosted CI, actual database restore, production smoke and external provider verification: NOT RUN; no passing exit code is claimed.
