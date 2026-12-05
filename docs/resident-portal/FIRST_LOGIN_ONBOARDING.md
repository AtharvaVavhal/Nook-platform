# Resident first-login introduction

Implemented locally for the existing resident portal. No production records were changed, no real resident was imported, no notifications were sent and nothing was deployed. The completed bulk-import work is preserved.

## Resident flow

The existing mobile OTP verification and server session remain authoritative. After OTP verification, `GET /me` reports `onboardingRequired` for an admitted resident who has not completed the introduction. Every signed-in route is gated by that value, so a dashboard deep link cannot skip the wizard. An applicant still uses the existing registration flow. Accounts continue to be explicitly provisioned by the owner after admission and financial review; this feature provisions nothing.

The introduction has six screens: personalized welcome, profile review, accommodation, financial records, the published hostel rules and privacy notice, and successful completion with a dashboard button and optional home-screen installation. The original Nook logo, existing Indigo/Violet tokens, typography, buttons, feedback and formatting are reused. Screens support keyboard focus, small phones, tablets, desktops, landscape, enlarged text and reduced motion.

Progress is stored in `resident_onboardings`, keyed by the resident and organization, independently of account re-provisioning. Reads never initialize or change a progress row. Versioned writes are serialized on the session's resident row. Forward steps cannot skip profile review; stale updates conflict and cause a fresh read. Going back for review does not erase the furthest saved step. Completion and notice acknowledgement are one transaction, using a server timestamp. An identical completion retry preserves the original timestamp. Subsequent logins go to the dashboard. Interrupted onboarding resumes from its saved step.

The existing published hostel rules and privacy notice are displayed unchanged from `features/registration/content.ts`, version `2026-12-03`. Both notice versions and the acknowledgement timestamp are stored. No separate portal contract, digital hostel agreement or KYC consent was invented. Completing the introduction does not change KYC/document/admission verification statuses.

## API and data sources

- `GET /me` gains `onboardingRequired`.
- `GET /me/onboarding` reads a minimal own-resident snapshot and current progress. Requires an active resident session and an existing admitted admission.
- `PUT /me/onboarding` accepts only `advance`, `review-profile`, or `complete` commands, with the current version. Requires `resident.onboarding.write`, the exact resident portal Origin and resident CSRF cookie/header. Resident and organization IDs, client timestamps, resident edits, admission fields and financial fields are refused.
- A suspended hostel retains the existing read-only dashboard. Progress writes remain forbidden, and incomplete onboarding resumes when service is restored.
- Profile data comes from the existing resident and portal account; mobile numbers remain masked. No documents are exposed.
- Accommodation and agreed rent come from `StaySummaryService` and its effective physical bed, then the tenant-scoped bed/floor/property. Original joining date is the recorded booking start date, displayed in Asia/Kolkata. Multiple/inconsistent active stays are shown as unavailable for review.
- Required deposit and previously collected deposit reuse `DepositService.residentRead`. A configured requirement alone does not establish a collected opening balance. Collection is shown only when a transaction exists and ledger totals reconcile; otherwise it is unknown. An inconsistent deposit ledger is explicitly marked for hostel review.
- Outstanding rent reuses the existing resident/owner outstanding calculation. With no visible issued invoices, the value is unknown. With invoices, the amount is explicitly scoped to issued Nook invoices; historical dues outside Nook are not claimed as verified. Due date comes from the earliest open issued invoice, including an overdue one. No inferred monthly due day is invented.

Accommodation and money remain read-only. The wizard calls no resident, booking, admission, check-in, invoice or payment creation endpoint. Unknown or unrecorded amounts are never converted to zero.

## Incorrect details

On the profile screen, a resident either confirms the details or reports what needs correcting. The report and server review timestamp are stored with onboarding progress; the resident can continue without claiming the details are correct. No resident record is edited. The existing owner/manager resident profile's **Portal access** panel displays the report through the tenant-scoped resident-account list. Staff use the existing review/correction procedures and contact the resident. This is an introduction feedback mechanism, not a new messaging or ticketing system.

## Changed files

- Portal: `apps/resident/src/features/onboarding/{OnboardingWizard.tsx,onboarding.css,useInstall.ts}`, `App.tsx`, `auth/LoginPage.tsx`, `api/{types.ts,endpoints.ts}`.
- API: `apps/api/src/resident-self/onboarding.{controller,rules,service}.ts`, resident self-service module/profile, resident-account list projection, resident permissions, deposit ledger consistency projection.
- Staff portal: `apps/web/src/ops/{PortalAccessView.tsx,portalAccessRules.ts}`.
- Persistence: `prisma/schema.prisma`, additive migration `20261209090000_resident_first_login`, regenerated Prisma model/client bindings. Existing migrations are unchanged.
- Verification/CI: onboarding rule, integration and browser suites; updated profile/route/permission contract assertions; synthetic browser fixture; migration checksum/test manifests and isolated database expected-table inventory.

## Local verification

Passed: repository ESLint; formatting of affected handwritten files; all workspace type checks; API, resident and staff production builds; 54 resident unit/build/PWA checks; 197 staff unit checks; 47 targeted API rule/authentication/permission checks; 32 PostgreSQL integration checks including existing registration and resident self-service. The full resident browser regression run passed 69 checks; the onboarding suite additionally verifies long resident/hostel names on a 320 px screen. No production verification or handset delivery was attempted.

Synthetic data only; no external OTP delivery. The API integration suite uses the existing mock adapter and existing isolation guard with distinct migrator/runtime roles, loopback-only connections, a uniquely named marked database, and all 34 migrations applied. Docker Desktop was unavailable, so local PostgreSQL 17 was initialized as a fresh disposable UTF-8/UTC cluster and stopped afterward. No development database or production credential is used.

Checks cover first OTP login, returning login, interrupted progress, duplicate/unknown creation prevention, stale writes, exact notice versions and stable retry timestamps, missing data, read-only records, staff/resident principal separation, Origin/CSRF protection, tenant isolation, suspended service, and the untouched registration flow.

Browser checks cover all six screens at 320, 390, 768 and 1440 px, deep-link gating, keyboard heading focus, reduced motion, a failed save, correction reports, reload/resume, financial unknown states, landscape and 200% text. Screenshots use fictional test residents, not production residents.

Local screenshot directory: `/private/tmp/nook-onboarding-qa-20261205/screenshots`.
Representative files: `onboarding-1-1440.png`, `onboarding-2-390.png`, `onboarding-3-390.png`, `onboarding-4-390.png`, `onboarding-5-390.png`, `onboarding-6-390.png`.

## Scope approval

The repository owner explicitly approved this implementation and production deployment in the conversation on 2026-12-05, subject to successful release safety checks. The approved scope is one `ResidentOnboarding` model/table, `GET /api/v1/me/onboarding` and `PUT /api/v1/me/onboarding`, the tenant-scoped row lock in `resident-self/onboarding.service.ts`, and the resident/staff UI described above. This approval does not authorize resident imports, welcome messages, KYC, agreements or payment integration. A failed release gate stops deployment.

## Deployment requirements

1. Review the additive migration and application diff. Apply the new migration to the target database only through the approved deployment procedure. It creates one new table and index, adds no resident backfill and changes no existing record.
2. Run the existing `docs/production/deploy-kit/grants.sql` after migration. The new table needs runtime SELECT/INSERT/UPDATE and backup SELECT; no DELETE, schema or elevated function rights. The existing grant script already covers newly created application tables.
3. Deploy the API before the resident portal so `/me` and the onboarding endpoints exist. Deploy the staff portal change to make reports visible in the existing profile panel. Preserve the existing resident Origin, HttpOnly cookie, CSRF, OTP and provider gates.
4. Verify on an approved non-production account before permitting resident use. Do not send a live OTP, import residents, provision access or deploy as part of this local implementation.

KYC documents, digital hostel agreements, payment gateways and Hostel Designer changes remain deferred. Optional PWA installation uses the existing manifest and browser installation event; no service worker, financial-data cache or notification permission is added.
