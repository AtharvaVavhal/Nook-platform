# Resident portal production readiness

Reviewed 2026-11-26 for `resident.trynook.in`, branch `feat/resident-portal-preview`, HEAD `49d3fabaa4bc384eafe0c1ede3a640f6690e1cdc` plus preserved uncommitted work. **Deployment verdict: BLOCKED. Do not release or activate the provider from this report.** Local engineering verification and production verification are separate below.

| Area                | Required verdict | Evidence and boundary                                                                                                                                                                                                     |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resident frontend   | BLOCKED          | Release-candidate code/build and 45 unit/18 browser tests pass. Real-host headers, cookies, API origin and smoke verification absent; live sign-in unavailable.                                                           |
| Resident backend    | BLOCKED          | 626 API unit tests and 438 PG17 integration cases pass locally. Hosted CI, production schema/grants and runtime configuration are unverified.                                                                             |
| Authentication      | BLOCKED          | Local lifecycle, concurrency, revocation, replay, throttling and cookie/origin/CSRF tests pass. Real OTP delivery and end-to-end production sign-in are unavailable.                                                      |
| OTP delivery        | BLOCKED          | Disabled default; unverified Renflair adapter makes no request. No handset evidence or activation authorization.                                                                                                          |
| Renflair contract   | UNVERIFIED       | Null response contract; genuine separate success/error evidence absent.                                                                                                                                                   |
| Tenant isolation    | VERIFIED         | Local real-DB tests verify same-org other-resident and cross-org records, ID manipulation, role separation and scoped DTOs. Not a production penetration-test or production ACL claim.                                    |
| Database migrations | BLOCKED          | All 25 immutable checksums/order and local fresh application verified, including resident migration. Production ledger, reviewed grants, recovery/backup prerequisites and migration authorization remain outstanding.    |
| PostgreSQL 17       | VERIFIED         | Actually executed locally using the cached `postgres:17.11-alpine` image in fresh disposable containers, with migrations and the full integration suite. Hosted pinned 17.10 image was not run by hosted CI in this task. |
| Security            | BLOCKED          | Repairs and local security tests pass, but scope failures, production controls, independent review and recovery evidence remain.                                                                                          |
| CI                  | NOT VERIFIED     | Static contract and 764 CI-tool tests pass locally. No commit/push/hosted run; current scope gate still fails. New capture/browser steps have not run on the hosted platform.                                             |
| Deployment          | BLOCKED          | No deployment performed. Provider/governance, scope, hosted CI, production DB/config and smoke gates remain open.                                                                                                         |
| Monitoring          | BLOCKED          | Sanitised application logging/error-reporting hooks exist. Real delivery failure/balance alerts, platform log protection, alert routing and alert exercise have no new evidence.                                          |

## Evidence that is complete locally

See [completion](RESIDENT_PORTAL_COMPLETION_REPORT.md), [Renflair closure](RENFLAIR_CLOSURE_REPORT.md) and [machine-readable checks](evidence/closure-2026-11-26/checks.json). The final integration run reports 458 tests: 438 pass, 20 explicitly skipped, zero failures, exit 0, with cleanup verified. The full API unit suite reports 626 pass, zero skips/failures, exit 0. All three workspace typechecks/builds pass. Scoped API/frontend/CI/capture lint and formatting pass. The UI uses existing Nook tokens/assets with no fabricated resident, booking or financial data in production code.

## Gates that must stay closed

1. **F1:** genuine owner success/error evidence and documented response semantics, strict contract implementation/tests, and owner-authorized external verification. HTTP success/acceptance is not delivery.
2. **F2 and 5.3:** authorized written narrow scope decision; no global vocabulary exception. Current scope: 16/18, exit 1. Scope self-tests: 64/65, exit 1. Existing `.env` is privately preserved and not deleted or printed.
3. **F4:** owner chooses documented safer credential transport or explicitly accepts query-string risk with every required control. No choice or acknowledgement variable was set. No independent delivery-acknowledgement approval was found or invented.
4. **Quality/review:** repository-wide ESLint still fails with 39 errors; repository-wide formatting also fails on 178 pre-existing/generated files. Do not hide these as passes. Scope exclusions/format policy and unrelated cleanup need review without altering original evidence. Independent security/release review has not been obtained.
5. **Hosted CI:** an authorized future commit/push must obtain real quality, PostgreSQL integration and resident browser results on the actual revision. Local 17.11 verification is not a hosted 17.10 CI result.
6. **Operations:** verify production schema ledger, least-privilege grants, trusted proxy/origin/cookie settings, recoverable backup/restore, monitoring and delivery/balance alerts under separate production authorization.
7. **Release:** deploy and migrate only through approved runbooks; then verify real HTTPS/DNS, CSP, CORS, cookie persistence, tenant-scoped read flows, expiry/logout and owner-controlled delivery. No such actions were authorized or executed here.

## Product scope boundaries

Resident registration is owner-provisioned. Online payment collection, resident profile edits, all-device session management, announcements/notifications, complaints and maintenance have no approved resident backend contract in this repository. They were not presented as working features. If required for launch, the owner must approve and specify separate architecture/scope before implementation; they are not silently counted as complete.

No percentage-complete figure is used. Backup files preserving this working tree are not a database backup or restore-readiness demonstration.

Prisma validation exits 0 with an existing composite SetNull/required-field warning on `StayAssignment.transfer`. Retain the no-transfer-delete policy; any schema correction requires a reviewed additive migration, not an edit to historical SQL.
