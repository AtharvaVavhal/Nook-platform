# Nook complete functionality audit

Audit time: 2026-11-13 ~16:35-17:30 UTC. Auditor: Claude Code, **read-only** (the only file written is this report).
Repository: `main` at `95d98e8` (in sync with `origin/main`); 0 tracked modifications; 1,014 untracked files untouched.

**Direct answer: Nook cannot be used by a hostel owner independently today. It is a working, well-tested staff-operated core that has never run outside a laptop and cannot be set up or recovered without a developer.**

## 1. Executive summary

| Question | Answer |
|---|---|
| How many functionalities exist? | **87** product features audited (checklist A-K), plus 12 testing items and 29 pilot-critical items scored separately |
| Complete | **44** |
| Partial | **20** |
| Not implemented | **15** |
| Blocked | **8** |
| Unverified | **0** |
| Overall functionality completion | **62.1%** (54 points / 87 features) |
| First-pilot readiness | **31.0%** (9 points / 29 pilot items), and **17 of 17 critical items are not complete**. Readiness is therefore **NO-GO regardless of the percentage**. |
| Can a hostel owner use Nook independently today? | **No.** |

The score is high on code that exists and low on everything around it. The staff workflows (bookings, check-in, invoicing, payments) are solid in tests. The product around them is missing or blocked: nothing is deployed, no database exists beyond an empty one, there are no notifications, no staff management, no exports, no occupancy dashboard, and every setup and recovery step needs a developer.

### Ten biggest remaining gaps
1. **Nothing is deployed.** No API, no web app on a real host; `api.trynook.in` serves a placeholder; the Railway database is empty with no roles or migrations.
2. **No self-service owner administration.** Creating the organization, users, and resetting passwords are CLI-only (`scripts/ops/`). There is no staff management of any kind.
3. **No backup or recovery capability in production.** No production backup, no restore drill, and encryption-key custody is undecided.
4. **No notifications of any channel.** No email, SMS, WhatsApp or payment reminders; overdue follow-up is manual.
5. **No occupancy dashboard.** The home page shows labeled demo data; occupancy numbers exist in the API but no screen shows them; no active-tenant count.
6. **No reports beyond one monthly financial table, and no export.** Everything else must be rebuilt in a spreadsheet.
7. **No bulk bed creation and no room capacity.** About 125 manual form submissions for 100 beds.
8. **Financial corrections and bed reassignment are blocked** by unapproved Phase 4 decisions; a wrong booking price or date cannot be corrected in the app except by extension.
9. **No independent validation of tenant isolation and authorization**, no live-stack testing, and browser E2E runs only on a developer machine, not in CI.
10. **Governance gates are open:** unsigned risk acceptance, no incident roles, no monitoring or alerting, undecided hostnames.

## 2. Method and scoring
- **Feature list:** exactly the items in the audit checklist (modules A-K, 87 items). A screen, endpoint or model is never counted by itself; a status requires implementation evidence **and** tests.
- **Statuses (one per feature):** COMPLETE = implemented and verified with relevant passing tests; PARTIAL = implemented but required behavior is missing or unverified; NOT IMPLEMENTED; BLOCKED = depends on an unresolved decision, infrastructure or external access; UNVERIFIED = code exists, evidence insufficient.
- **Points:** COMPLETE 1; PARTIAL 0.5; NOT IMPLEMENTED 0; BLOCKED 0; UNVERIFIED 0. **Completion % = earned points / total applicable features x 100.** No feature was excluded.
- **Category percentages (item 5 of the brief):** each is the same formula over a stated subset. *Frontend* = features with a user-facing component; *Backend* = features with an API/backend component (one status per feature, so a feature whose API is ahead of its UI appears in both; see B1). *Security* = modules A + J. *Testing* and *pilot readiness* use their own item lists below. *Overall* = all 87 product features (testing is reported separately, not averaged in).
- **Test legend:** `I:name(n)` = hosted-CI integration file and case count; `U:` = unit test; `E2E:id` = browser scenario that passed in a local run on 2026-11-13 (28/28; **not part of hosted CI**); `local` = a new untracked test that passed locally.
- **Limits:** no feature was exercised on a deployed system, because none exists. A high average must not be read as readiness; pilot readiness is scored separately in section 7.

## 3. Verified repository state
- `main` = `origin/main` = `95d98e8`; latest merged PRs: #1 (2026-11-07, Phases 2-3) and #2 (2026-11-13, Phase 4 + owner/manager application).
- Hosted CI: `quality` and `full-integration` green on the PR #2 merge commit; later commits are documentation-only (one run was still in progress when this audit started).
- Local runs on 2026-11-13: browser E2E 28/28; API unit 452/452; web unit 120/120; CI database-free runner 440/440.

## 4. Completion percentages

### 4.1 By module

| Module | Features | Complete | Partial | Not impl. | Blocked | Unverified | Points | Completion |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| A. Authentication and access management | 7 | 6 | 1 | 0 | 0 | 0 | 6.5 | **92.9%** |
| B. Dashboard | 7 | 3 | 3 | 1 | 0 | 0 | 4.5 | **64.3%** |
| C. Hostel and property management | 8 | 3 | 3 | 2 | 0 | 0 | 4.5 | **56.2%** |
| D. Tenant management | 8 | 7 | 1 | 0 | 0 | 0 | 7.5 | **93.8%** |
| E. Booking and admission management | 10 | 8 | 1 | 0 | 1 | 0 | 8.5 | **85.0%** |
| F. Finance and billing | 15 | 10 | 3 | 0 | 2 | 0 | 11.5 | **76.7%** |
| G. Staff management | 4 | 0 | 1 | 3 | 0 | 0 | 0.5 | **12.5%** |
| H. Notifications | 6 | 0 | 0 | 6 | 0 | 0 | 0 | **0.0%** |
| I. Reports and analytics | 5 | 1 | 1 | 3 | 0 | 0 | 1.5 | **30.0%** |
| J. Security and audit | 8 | 5 | 3 | 0 | 0 | 0 | 6.5 | **81.2%** |
| K. Operations and infrastructure | 9 | 1 | 3 | 0 | 5 | 0 | 2.5 | **27.8%** |
| **All modules** | **87** | 44 | 20 | 15 | 8 | 0 | 54 | **62.1%** |

### 4.2 The thirteen requested percentages

| Measure | Items (denominator) | Points earned | Completion |
|---|---:|---:|---:|
| 1. Frontend functionality | 69 | 44.5 | **64.5%** |
| 2. Backend functionality | 68 | 53 | **77.9%** |
| 3. Core hostel management (C + D) | 16 | 12 | **75.0%** |
| 4. Booking and admissions (E) | 10 | 8.5 | **85.0%** |
| 5. Finance and billing (F) | 15 | 11.5 | **76.7%** |
| 6. Staff management (G) | 4 | 0.5 | **12.5%** |
| 7. Notifications (H) | 6 | 0 | **0.0%** |
| 8. Reports and analytics (I) | 5 | 1.5 | **30.0%** |
| 9. Security (A + J) | 15 | 13 | **86.7%** |
| 11. Infrastructure and operations (K) | 9 | 2.5 | **27.8%** |
| 12. Overall product functionality (A-K, all 87) | 87 | 54 | **62.1%** |
| 10. Testing (T1-T12, section 6) | 12 | 7.5 | **62.5%** |
| 13. First-pilot readiness (P1-P29, section 7; **separate from code completion**) | 29 | 9 | **31.0%** (17/17 critical items open) |

Reading the numbers: the **Notifications**, **Staff** and **Reports** rows show how much of the product around the core does not exist. The **Infrastructure** row is dominated by BLOCKED items that no amount of coding fixes. The core rows (booking, finance) are high because that is where the work went.

## 5. Complete functionality inventory

### 5.1 System inventory (from the code)
- **Backend:** 12 controllers, 85 route decorators; modules: auth, inventory, resident, resident-history, stay-summary, enquiry, booking, admission, checkin, finance, corrections, transfer, jobs, observability, database.

| Controller | Routes |
|---|---:|
| `admission/admission.controller.ts` | 5 |
| `auth/auth.controller.ts` | 5 |
| `booking/booking.controller.ts` | 7 |
| `checkin/checkin.controller.ts` | 6 |
| `corrections/corrections.controller.ts` | 9 |
| `enquiry/enquiry.controller.ts` | 10 |
| `finance/finance.controller.ts` | 13 |
| `inventory/inventory.controller.ts` | 18 |
| `resident-history/resident-history.controller.ts` | 1 |
| `resident/resident.controller.ts` | 5 |
| `stay-summary/stay-summary.controller.ts` | 1 |
| `transfer/transfer.controller.ts` | 5 |

- **Database:** 33 models, 25 enums, 24 migrations; PostgreSQL 17; tenant-scoped composite keys; append-only triggers on finance and audit tables.
- **Frontend (hash-routed React app, 37 non-test screens):** login and forced-password pages; operations shell (`#properties`, `#residents`, `#bookings`, `#admissions`, `#check-ins`, `#enquiries` with follow-ups, `#corrections`); finance shell (dashboard, invoices, new invoice, outstanding, receipts, monthly reports, corrections); settings/admin shell (organization, billing, staff, notifications, access, account, transfers) in which **staff, notifications, billing and organization sections are labeled placeholders**; a home page and floor plan built from **demonstration data**.
- **Background jobs:** invoice scheduler (`apps/api/src/jobs`), implemented and tested, **not deployed or enabled**.
- **Integrations:** none (no email/SMS/WhatsApp/payment gateway). Sentry reporter exists, off.
- **CLI and operational tools:** `scripts/ops/provision-user.ts`, `reset-password.ts`, `revoke-access.ts`, `restore-drill.sh`, `restore-verify.sql`; CI and QA harnesses under `scripts/ci`, `scripts/qa`, `scripts/e2e`.
- **Tests:** 324 integration test cases in 13 hosted-CI files; 452 API and 120 web unit tests; 28 browser scenarios (local); documentation under `docs/`.

## 6. Feature-by-feature audit

### A. Authentication and access management: 92.9% (6.5/7)

| ID | Feature | Status | Implementation evidence | Route / endpoint | Automated tests | Missing / needed before pilot acceptance |
|---|---|---|---|---|---|---|
| A1 | Owner login | **COMPLETE** | auth/auth.controller.ts, auth.service.ts, session.service.ts; web auth/LoginPage.tsx | `#login`; POST /auth/login, GET /auth/me | I:auth(9), account-security(17); E2E:A01,A03,P01 | Verify on real hostnames (cookies/CORS) |
| A2 | Property manager login | **COMPLETE** | same code path; role in `memberships` | same | E2E:P01,A02,R02 | Same as A1 |
| A3 | Session management | **COMPLETE** | auth/session.service.ts (opaque token, hashed in DB; 30 min idle / 8 h absolute); logout | POST /auth/logout | I:auth; E2E:P02 (revoked session),P03 (deactivated membership) | No session list or device management UI (AdminShell says no API) |
| A4 | Password security | **COMPLETE** | auth/password-hasher.ts (scrypt); auth/throttle.service.ts; forced password change | POST /auth/password; `#settings` password dialog | I:account-security(17); E2E:A04,P04,S01 | No self-service reset: owner reset is CLI only (see pilot section) |
| A5 | Role-based permissions | **PARTIAL** | auth/permissions.ts (default-deny table); access.guard.ts | every route | U:permission-layer (in CI); fixture permission-baseline.json; E2E:A02 | OWNER and PROPERTY_MANAGER hold identical permissions; extension-approval role undecided (D-05); no independent review |
| A6 | Unauthorized access handling | **COMPLETE** | access.guard.ts; web AuthGate.tsx, accessErrors.ts | 401/403 on all protected routes | U:permission-layer; I:auth; E2E:A01,P02-P04 | None known |
| A7 | Tenant data isolation | **COMPLETE** | organization_id on every table with composite keys (migration 20261101190000); organization gate in services | all endpoints | I:booking,checkin,finance,corrections,inventory,database-migration; E2E:A02 | Only the project's own tests; no independent validation (pilot criterion) |

### B. Dashboard: 64.3% (4.5/7)

| ID | Feature | Status | Implementation evidence | Route / endpoint | Automated tests | Missing / needed before pilot acceptance |
|---|---|---|---|---|---|---|
| B1 | Occupancy statistics | **PARTIAL** | checkin/checkin.service.ts returns activeCheckIns, occupiedBeds, totalBeds, overstays; web finance/OverstayBanner.tsx | GET /check-ins/occupancy | I:checkin(24) | The API has the numbers; **no screen shows occupancy %**. The home page shows labeled DEMO DATA (App.tsx, propertyDemo.ts) |
| B2 | Available beds | **PARTIAL** | booking/booking.service.ts availability; web ops/Bookings.tsx search; InventoryOverview.tsx (in-service vs out-of-service) | GET /bookings/beds/available, GET /inventory/summary | I:booking(35); E2E:W03 | No dashboard count of beds free today |
| B3 | Active tenants | **NOT IMPLEMENTED** | none as a dashboard figure | — | — | Residents and check-in lists exist, but no active-tenant count is displayed |
| B4 | Revenue summaries | **COMPLETE** | web finance/FinanceDashboard.tsx (invoiced and collected, last six months); finance reports | GET /finance/reports/monthly | I:finance(119); E2E:W05 | Monthly totals only |
| B5 | Pending payments | **COMPLETE** | FinanceDashboard (outstanding balance); finance/OutstandingPayments.tsx | GET /finance/outstanding | I:finance; E2E:W05 | None known |
| B6 | Overdue payments | **COMPLETE** | overdue derived at read time (finance.service.ts:158-175); overdue amount stat; overdue-only filter | GET /finance/outstanding?overdueOnly | I:finance; U:finance.rules | No reminders (see H) |
| B7 | Dashboard accuracy | **PARTIAL** | finance figures tested; home page is demo data | — | I:finance (reports) | Occupancy/home not data-driven; no reconciliation of displayed figures against production data |

### C. Hostel and property management: 56.2% (4.5/8)

| ID | Feature | Status | Implementation evidence | Route / endpoint | Automated tests | Missing / needed before pilot acceptance |
|---|---|---|---|---|---|---|
| C1 | Hostel creation | **PARTIAL** | inventory/inventory.controller.ts (property); web ops/Inventory.tsx; **organization creation only in scripts/ops/provision-user.ts** | `#properties/new`; POST /inventory/properties | I:inventory(9); E2E:W01 | The organization (tenant) cannot be created in the app: CLI/developer needed |
| C2 | Property configuration | **PARTIAL** | model Property has only `code` and `name` (+ archive) | PATCH /inventory/properties/:id | I:inventory; E2E:W10 | No address, contact or other configuration fields |
| C3 | Room creation | **COMPLETE** | inventory.controller.ts; floors and rooms | POST /inventory/properties/:id/rooms | I:inventory; E2E:W01,W10 | One at a time |
| C4 | Bed creation | **COMPLETE** | inventory.controller.ts; unique active label per room | POST /inventory/rooms/:id/beds | I:inventory; E2E:W01 | One at a time |
| C5 | Bulk room/bed creation | **NOT IMPLEMENTED** | none (code search found no bulk or count parameter) | — | — | About 125 manual submissions for 100 beds; or a developer script |
| C6 | Room capacity | **NOT IMPLEMENTED** | no capacity field on Room; capacity is the number of beds | — | — | Not modeled |
| C7 | Pricing configuration | **PARTIAL** | price is entered per booking (`Booking.monthlyPrice`); `Bed.price` exists but is unused for billing (schema comment) | POST /bookings (monthlyPrice) | I:booking,finance | No rate card or default price per bed/room |
| C8 | Availability management | **COMPLETE** | Bed.operationalStatus (IN_SERVICE/OUT_OF_SERVICE with reason), archive; date-based availability search | PATCH /inventory/beds/:id; GET /bookings/beds/available | I:inventory,booking; E2E:W03,W10 | None known |

### D. Tenant management: 93.8% (7.5/8)

| ID | Feature | Status | Implementation evidence | Route / endpoint | Automated tests | Missing / needed before pilot acceptance |
|---|---|---|---|---|---|---|
| D1 | Resident registration | **COMPLETE** | resident/resident.controller.ts; web ops/Residents.tsx; enquiry conversion | `#residents/new`; POST /residents, POST /enquiries/:id/convert | I:resident-enquiry(21); E2E:W02,W10 | Staff-entered only (no tenant self-registration, by scope) |
| D2 | Tenant profiles | **COMPLETE** | web ops/ResidentProfile.tsx; stay summary | GET /residents/:id, /stay-summary | E2E:S02; I:lifecycle(18) | None known |
| D3 | Contact details | **COMPLETE** | Resident fields: phone, email, address, emergency contact | PUT /residents/:id | I:resident-enquiry | Phone/email are not verified (no OTP; out of scope) |
| D4 | Document/KYC records | **PARTIAL** | Resident.documentUrl/documentMetadata/verification status; shown read-only | GET /residents/:id | E2E:S02 | No upload, storage or verification workflow: paper KYC assumed (D-08) |
| D5 | Tenant search and filtering | **COMPLETE** | web ops/Residents.tsx (search, status filter, paging) | GET /residents?search&status | I:resident-enquiry; E2E:W10 | None known |
| D6 | Tenant history | **COMPLETE** | resident-history module; ResidentProfile history | GET /residents/:id/history | I:lifecycle; E2E:S02 | None known |
| D7 | Check-in | **COMPLETE** | checkin/checkin.service.ts (row locks); admissions | `#check-ins/new`; POST /check-ins | I:checkin(24),lifecycle(18); E2E:W04 | None known |
| D8 | Check-out | **COMPLETE** | checkin.service.ts | POST /check-ins/:id/check-out | I:checkin; E2E:W08 | None known |

### E. Booking and admission management: 85.0% (8.5/10)

| ID | Feature | Status | Implementation evidence | Route / endpoint | Automated tests | Missing / needed before pilot acceptance |
|---|---|---|---|---|---|---|
| E1 | Booking creation | **COMPLETE** | booking/booking.service.ts; web ops/Bookings.tsx | `#bookings/new`; POST /bookings | I:booking(35); E2E:W03 | None known |
| E2 | Instant confirmation | **COMPLETE** | BookingStatus is CONFIRMED/CANCELLED only | POST /bookings | I:booking | Staff-initiated only |
| E3 | Atomic bed allocation | **COMPLETE** | organization gate + `SELECT … FOR UPDATE` on the bed (booking.service.ts:36-41) | POST /bookings | I:booking; local hostel-scale test (untracked) | Application-level lock; no DB exclusion constraint on bookings |
| E4 | Concurrent booking protection | **COMPLETE** | same | POST /bookings | I:booking (8-way race, extension-vs-booking race); local 100-bed test | No multi-user or production-hardware evidence |
| E5 | Date-overlap validation | **COMPLETE** | half-open IST ranges | POST /bookings | I:booking | None known |
| E6 | Future bookings | **COMPLETE** | overlap rules apply to future windows | POST /bookings | I:booking; local mixed-window test | None known |
| E7 | Booking cancellation | **COMPLETE** | booking.service.ts; web ops/Bookings.tsx | DELETE /bookings/:id | I:booking (cancel cases) | None known |
| E8 | Booking extensions | **COMPLETE** | booking/booking.extension.ts; Bookings.tsx, CheckIns.tsx | POST /bookings/:id/extend | I:booking; U:booking.extension; E2E:W08 | Both roles may approve; owner-only rule undecided (D-05) |
| E9 | Overstay approval | **PARTIAL** | overstay detection (checkin.rules.ts:15); extension acts as approval; finance OverstayBanner | GET /check-ins/occupancy | U:checkin.rules(6); I:checkin | No separate approval workflow; meaning undecided (D-05) |
| E10 | Bed reassignment | **BLOCKED** | transfers: preview, history and finance-review records only; execution hard-disabled (transfer.execution.ts) | GET /transfers/preview; POST /transfers returns TRANSFER_EXECUTION_UNAVAILABLE | I:corrections; E2E:W07 (gate respected) | Blocked by unapproved Phase 4 decisions D1-D8 |

### F. Finance and billing: 76.7% (11.5/15)

| ID | Feature | Status | Implementation evidence | Route / endpoint | Automated tests | Missing / needed before pilot acceptance |
|---|---|---|---|---|---|---|
| F1 | Monthly rent configuration | **PARTIAL** | per-booking `monthlyPrice`; invoice amount snapshot | POST /bookings | I:finance,booking | No organization-level rent configuration; changing a booking's price needs a correction (financial apply gated off) |
| F2 | First-month full rent | **COMPLETE** | finance.service.ts (no proration) | POST /finance/invoices/generate-monthly | I:finance; U:finance.rules | None known |
| F3 | Final-month full rent | **COMPLETE** | same | same | I:finance; U:finance.rules | None known |
| F4 | Invoice generation | **COMPLETE** | finance.controller.ts; web finance/CreateInvoice.tsx | POST /finance/invoices, /generate-monthly, /:id/issue | I:finance(119); E2E:W05,W11 | Manual process each month |
| F5 | Invoice scheduling | **BLOCKED** | jobs/invoice-scheduler.service.ts, run-invoice-schedule.ts | `npm run job:invoices` | I:invoice-scheduler(12) | Not deployed or scheduled; BILLING_SCHEDULER_ENABLED must stay unset until owner approval (D-07) |
| F6 | Due-date calculation | **COMPLETE** | later of the 5th and the issue date (finance.util.ts:125-131) | issue endpoint | U:finance.rules; I:finance | None known |
| F7 | Payment recording | **COMPLETE** | POST /finance/payments with idempotency keys; web RecordPaymentModal.tsx | POST /finance/payments | I:finance; E2E:W05 | None known |
| F8 | Partial payments | **COMPLETE** | remaining-balance check; overpayment rejected | POST /finance/payments | I:finance; E2E:W05 | None known |
| F9 | Multiple payment methods | **COMPLETE** | CASH, UPI, BANK_TRANSFER | POST /finance/payments | I:finance | No gateway (out of scope) |
| F10 | Payment history | **COMPLETE** | InvoiceDetail.tsx, ResidentProfile financial history, receipts | GET /finance/invoices/:id, /receipt | I:finance; E2E:S02,W09 | No standalone payments list |
| F11 | Overdue calculation | **COMPLETE** | derived at read time | GET /finance/outstanding | I:finance | None known |
| F12 | Adjustments | **COMPLETE** | credits, voids, reversals | POST /finance/invoices/:id/adjustments, /void, /payments/:id/reverse | I:finance; E2E:W09,W12 | None known |
| F13 | Financial corrections | **BLOCKED** | corrections module; financial apply gated by CORRECTIONS_FINANCIAL_APPLY_ENABLED (unset) | POST /corrections, /:id/approve | I:corrections(32); E2E:W06 | Non-financial corrections apply; booking dates/price changes blocked until owner approves Phase 4 gates |
| F14 | Financial reports | **PARTIAL** | finance/MonthlyReports.tsx | GET /finance/reports/monthly | I:finance; E2E:W05 | One report (monthly totals); no per-property or custom views; no export |
| F15 | Audit trail | **PARTIAL** | audit_events written on mutations; correction history UI; request ids | GET /corrections/history | I:booking (audit rows); I:observability | No general audit viewer or read endpoint (AdminShell states this) |

### G. Staff management: 12.5% (0.5/4)

| ID | Feature | Status | Implementation evidence | Route / endpoint | Automated tests | Missing / needed before pilot acceptance |
|---|---|---|---|---|---|---|
| G1 | Staff creation | **NOT IMPLEMENTED** | users are created only by scripts/ops/provision-user.ts (CLI); AdminShell: no endpoint creates users | — | — | Developer/CLI needed for every user |
| G2 | Staff roles | **NOT IMPLEMENTED** | STAFF role does not exist (only OWNER, PROPERTY_MANAGER) | — | — | Needs approved STAFF contract (M12/M14 out of scope) |
| G3 | Staff permissions | **NOT IMPLEMENTED** | fixed in-code table; no per-member grants | — | — | Not built |
| G4 | Staff activity tracking | **PARTIAL** | audit_events carry the acting user id | — | I:booking (audit) | No viewer, no per-staff activity report |

### H. Notifications: 0.0% (0/6)

| ID | Feature | Status | Implementation evidence | Route / endpoint | Automated tests | Missing / needed before pilot acceptance |
|---|---|---|---|---|---|---|
| H1 | Email | **NOT IMPLEMENTED** | no sender, provider integration or queue exists; Settings > Notifications is a labeled placeholder | — | — | Out of scope until approved; manual follow-up via calls/WhatsApp outside Nook |
| H2 | SMS | **NOT IMPLEMENTED** | no sender, provider integration or queue exists; Settings > Notifications is a labeled placeholder | — | — | Out of scope until approved; manual follow-up via calls/WhatsApp outside Nook |
| H3 | WhatsApp | **NOT IMPLEMENTED** | no sender, provider integration or queue exists; Settings > Notifications is a labeled placeholder | — | — | Out of scope until approved; manual follow-up via calls/WhatsApp outside Nook |
| H4 | Payment reminders | **NOT IMPLEMENTED** | no sender, provider integration or queue exists; Settings > Notifications is a labeled placeholder | — | — | Out of scope until approved; manual follow-up via calls/WhatsApp outside Nook |
| H5 | Booking notifications | **NOT IMPLEMENTED** | no sender, provider integration or queue exists; Settings > Notifications is a labeled placeholder | — | — | Out of scope until approved; manual follow-up via calls/WhatsApp outside Nook |
| H6 | Operational alerts to users | **NOT IMPLEMENTED** | no sender, provider integration or queue exists; Settings > Notifications is a labeled placeholder | — | — | Out of scope until approved; manual follow-up via calls/WhatsApp outside Nook |

### I. Reports and analytics: 30.0% (1.5/5)

| ID | Feature | Status | Implementation evidence | Route / endpoint | Automated tests | Missing / needed before pilot acceptance |
|---|---|---|---|---|---|---|
| I1 | Occupancy reports | **NOT IMPLEMENTED** | none (API returns current counts only) | — | — | Not built |
| I2 | Revenue reports | **COMPLETE** | monthly invoiced/collected/outstanding/overdue | GET /finance/reports/monthly | I:finance; E2E:W05 | Monthly aggregate only |
| I3 | Payment reports | **PARTIAL** | outstanding and invoice lists; collected totals in the monthly report | GET /finance/outstanding | I:finance | No payment-level report |
| I4 | Tenant reports | **NOT IMPLEMENTED** | none | — | — | Not built |
| I5 | Export functionality | **NOT IMPLEMENTED** | no CSV/Excel/PDF export found in api or web | — | — | Spreadsheets must be rebuilt by hand |

### J. Security and audit: 81.2% (6.5/8)

| ID | Feature | Status | Implementation evidence | Route / endpoint | Automated tests | Missing / needed before pilot acceptance |
|---|---|---|---|---|---|---|
| J1 | Authentication security | **COMPLETE** | scrypt, opaque server sessions, throttling, CSRF double-submit | auth endpoints | I:auth,account-security,cross-origin(13) | Not verified on live hosts |
| J2 | Authorization | **COMPLETE** | default-deny layer; owner-only financial approvals in services | all routes | U:permission-layer; fixture baseline | Two identical roles; no independent review |
| J3 | CSRF and CORS | **COMPLETE** | app.setup.ts (single exact origin, credentialed CORS); csrf.service.ts; OriginGuard | all mutating routes | I:cross-origin(13) | Cookie/CORS behavior not verified on live hosts |
| J4 | Rate limiting | **PARTIAL** | persistent login throttling only (login_throttles) | POST /auth/login | I:auth | No general API rate limiting (README/docs list it as unconfigured) |
| J5 | Audit logs | **PARTIAL** | audit_events table (append-only) | — | I:booking,observability | Not viewable in the app |
| J6 | Tenant isolation | **COMPLETE** | see A7 | — | see A7 | see A7 (counted separately because the checklist lists it twice) |
| J7 | Sensitive data handling | **PARTIAL** | log and Sentry redaction (observability/redact.ts); passwords hashed; no payment credentials stored | — | I:observability(12) | No field-level encryption; KYC documents out of scope; retention/data policy not defined |
| J8 | Financial data integrity | **COMPLETE** | append-only triggers, privileges, ledger invariants | — | I:finance,corrections; local ACL verifier | Production grants not created or verified |

### K. Operations and infrastructure: 27.8% (2.5/9)

| ID | Feature | Status | Implementation evidence | Route / endpoint | Automated tests | Missing / needed before pilot acceptance |
|---|---|---|---|---|---|---|
| K1 | API deployment | **BLOCKED** | Railway `@nook/api` exists with 0 deployments and 0 variables | — | — | Needs deployment authorization and decisions |
| K2 | Database deployment | **PARTIAL** | Railway PostgreSQL 17.10 service running, empty (no application tables) | — | — | No roles/grants; no backups configured |
| K3 | Database migrations | **BLOCKED** | 24 migrations; CI and local rehearsals pass; none run in production | — | I:database-migration; local forward-repair rehearsal | Migration runbook and abort criteria unwritten (D-14) |
| K4 | Backup and restoration | **PARTIAL** | scripts/ops/restore-drill.sh, runbooks, synthetic-data lab tools | — | local synthetic restore tests only | No production backup; no real-backup restore drill; platform backup capability unknown |
| K5 | Encryption-key recovery | **BLOCKED** | design only; synthetic lab lost its keys | — | — | Custody not approved (D-16); no deputy |
| K6 | Monitoring and alerting | **PARTIAL** | Sentry reporter implemented (off); structured logs | — | I:observability | No Sentry project, no alert rules, no uptime monitor |
| K7 | Error logging | **COMPLETE** | JSON logs, request ids, exception filter, redaction | — | I:observability(12) | Not verified on Railway's log pipeline |
| K8 | Domain configuration | **BLOCKED** | api.trynook.in serves a Vercel placeholder; DNS on Vercel nameservers | — | — | Cut-over procedure unwritten (D-10) |
| K9 | Production environment configuration | **BLOCKED** | @nook/api has 0 variables | — | — | APP_ENV, WEB_ORIGIN, TRUST_PROXY_HOPS, DATABASE_URL (runtime role), etc. not set |

### Testing and quality items (scored separately): 62.5% (7.5/12)

| ID | Item | Status | Evidence |
|---|---|---|---|
| T1 | API unit tests (database-free) | **COMPLETE** | 452 pass via `npm run test`; 440 via CI runner `scripts/ci/run-unit.js` (run 2026-11-13) |
| T2 | Web unit tests | **COMPLETE** | 120 pass (run 2026-11-13) |
| T3 | Database integration suites in hosted CI | **COMPLETE** | `full-integration` job: 13 files, 324 test cases (counted by `test(`/`it(`); green on the merge commit |
| T4 | Hosted CI pipeline (quality + full-integration) | **COMPLETE** | green on merge commit caf57fc; branch not protected (no required-check rule) |
| T5 | Browser end-to-end tests | **PARTIAL** | 28/28 pass locally (2026-11-13), including W11/W12; not in hosted CI; no live-stack run |
| T6 | Concurrency tests | **PARTIAL** | 8-way booking race in CI; 100-bed test passes locally but is new, untracked and not in CI |
| T7 | Security tests | **PARTIAL** | permission layer, cross-origin, tenant-isolation cases pass; no independent review or penetration test |
| T8 | Performance and load tests | **NOT IMPLEMENTED** | PERF-01..06 unmeasured; only a local latency print from the 100-bed test |
| T9 | Migration tests | **COMPLETE** | CI migration-ledger tests; fresh-DB chain in CI; failure and forward-repair rehearsals pass locally |
| T10 | Backup/restore tests | **PARTIAL** | synthetic-data rehearsals only; no real backup restored |
| T11 | Accessibility, cross-browser and device tests | **PARTIAL** | some a11y scenarios (X01-X04, keyboard/focus) in Chrome only; Safari, Firefox, real devices, screen readers not done |
| T12 | Tests on a live environment | **BLOCKED** | nothing deployed |

### What is implemented versus missing

**Implemented and tested (staff-operated core):** owner/manager login and sessions; per-hostel data isolation; property/floor/room/bed setup; residents and enquiries; bookings with atomic allocation, overlap rules, cancellation and extensions; admissions, check-in/out and overstay detection; invoicing with the agreed rent and due-date rules; payment recording (partial payments, three methods), reversals, credits and voids; outstanding and overdue views; one monthly financial report; correction requests (non-financial apply).

**Partly there:** role model (two identical roles); occupancy data (API only); property configuration (name and code only); KYC (read-only status); audit trail (written, not viewable); rate limiting (login only); monitoring (code, not configured); backup tooling (synthetic only).

**Not built:** staff management and any STAFF role; every notification channel; occupancy, tenant and payment-level reports; exports; bulk bed creation; room capacity; active-tenant and occupancy dashboard figures; password reset and user creation in the app.

**Blocked:** bed reassignment and financial corrections (Phase 4 decisions); invoice scheduling (owner approvals); every deployment, domain, migration, key-custody and production-environment item.

## 7. First-pilot readiness

Target: one hostel, about 100 beds, one owner, a few property managers, staff-operated admissions, manual payments, monthly billing, daily occupancy management.

### 7.1 Workflows that can be completed from the UI without a developer (in a local environment today)
Property, floor, room and bed creation (one at a time); enquiry capture, follow-up and conversion; resident registration and search; availability search and booking; admission; check-in and check-out; booking extension; invoice generation (manual) and issuing; payment recording with receipts; reversal, credit and void; outstanding and overdue review; monthly financial report; owner/manager sign-in, password change.

### 7.2 Workflows that currently require something else
| Need | What requires it |
|---|---|
| **Manual database / developer work** | creating the organization (tenant); any data correction outside the app; reading the audit log; applying migrations, roles and grants |
| **CLI intervention** | creating users (`provision-user.ts`); resetting passwords (`reset-password.ts`); revoking access (`revoke-access.ts`); running the invoice job (if ever used) |
| **Direct API calls** | none needed for the staff workflows; bulk bed creation would need scripted API calls |
| **Developer assistance** | deployment, environment variables, DNS, backups and restore, key custody, monitoring setup |
| **External spreadsheets / WhatsApp** | occupancy and tenant reports, any export, rent reminders and overdue follow-up, KYC (paper), booking confirmations to tenants |
| **Not possible at all** | bed reassignment/transfers; correcting a booking's price or dates except by extension; staff accounts beyond owner/manager; tenant self-service |

### 7.3 Pilot-critical scorecard (separate from code completion): 31.0% (9/29)

| ID | Pilot item | Status | Critical | Evidence |
|---|---|---|---|---|
| P1 | Owner and manager sign-in on the real hostnames | **BLOCKED** | YES | nothing deployed; api.trynook.in is a placeholder |
| P2 | Owner sets up the hostel (property, floors, rooms) without a developer | **PARTIAL** |  | UI works; the organization itself needs the CLI |
| P3 | About 100 beds created | **PARTIAL** |  | possible one at a time; no bulk path |
| P4 | Staff register residents | **COMPLETE** |  | verified locally |
| P5 | Staff create bookings with atomic allocation | **COMPLETE** |  | verified (CI + local 100-bed) |
| P6 | Check-in and check-out | **COMPLETE** |  | verified locally and in CI |
| P7 | Extensions and overstay approval | **PARTIAL** |  | works; role rule undecided (D-05) |
| P8 | Monthly invoicing (manual) | **COMPLETE** |  | verified locally and in CI |
| P9 | Manual payment recording | **COMPLETE** |  | verified locally and in CI |
| P10 | Overdue tracking | **COMPLETE** |  | derived; verified |
| P11 | Owner/manager permissions verified | **PARTIAL** |  | own tests pass; no independent validation; production grants absent |
| P12 | Tenant isolation independently validated | **UNVERIFIED** | YES | no independent validation |
| P13 | Occupancy and pending-payment dashboard | **PARTIAL** |  | pending/overdue yes; occupancy screen no; home page is demo data |
| P14 | First organization and users created without a developer | **NOT IMPLEMENTED** | YES | CLI only |
| P15 | Owner can reset a forgotten password without a developer | **NOT IMPLEMENTED** | YES | CLI only (scripts/ops/reset-password.ts) |
| P16 | API deployed and healthy | **BLOCKED** | YES | 0 deployments |
| P17 | Web app deployed on the chosen host | **BLOCKED** | YES | host undecided (D-09) |
| P18 | Domain routing (api.trynook.in on Railway) | **BLOCKED** | YES | serves a Vercel placeholder |
| P19 | Production database roles and grants verified | **BLOCKED** | YES | roles do not exist |
| P20 | Migrations run, with a verified pre-migration backup | **BLOCKED** | YES | not run; runbook unwritten |
| P21 | Real backup restore drill passed | **BLOCKED** | YES | never performed |
| P22 | Encryption-key recovery demonstrated with approved custodians | **BLOCKED** | YES | design only |
| P23 | Cookie, CORS, CSRF and proxy behavior tested on real hostnames | **BLOCKED** | YES | not testable until deployed |
| P24 | Error alerting works | **BLOCKED** | YES | Sentry off; no alerts |
| P25 | Incident-response roles named | **BLOCKED** | YES | owner decision (D-19) |
| P26 | Owner risk acceptance signed | **BLOCKED** | YES | unsigned draft |
| P27 | Owner separately authorizes deployment | **BLOCKED** | YES | not given |
| P28 | Required workflows pass end-to-end on the real stack | **BLOCKED** | YES | only local runs (28/28) |
| P29 | No duplicate allocation under concurrency at hostel scale | **PARTIAL** |  | local synthetic 100-bed test only |

**17 of 17 critical items are not complete.** A pilot cannot start while any critical item is open, whatever the percentage.

## 8. Critical blockers
1. Nothing deployed (P1, P16-P18); production environment unset.
2. No production roles/grants, no migration runbook, no verified pre-migration backup (P19, P20).
3. No restore drill and no key recovery (P21, P22): data loss would be unrecoverable.
4. Owner cannot administer users or recover access without a developer (P14, P15).
5. No independent isolation/authorization validation and no live-stack testing (P12, P23, P28).
6. No alerting and no incident roles (P24, P25).
7. Risk acceptance unsigned and deployment not authorized (P26, P27).

## 9. Prioritized implementation roadmap
Order reflects dependencies, not effort. Every step that touches a system needs its own approval.
1. **Owner decisions:** D-01, D-02, D-05, D-09, D-10, D-13, D-14, D-16, D-19 (see `FIRST_PILOT_OWNER_DECISIONS.md`).
2. **Make the owner independent (code):** organization and user creation, password reset and access revocation in the app (a small authenticated admin area); bulk bed/room creation; occupancy and active-tenant dashboard figures replacing demo data.
3. **Operational procedures:** roles and grants, migration runbook with abort criteria, first-user procedure, domain cut-over, incident runbook.
4. **Recovery:** approve key custody, rehearse recovery locally, then a real-backup restore drill after provisioning.
5. **Deploy to a staging-style environment** (Railway API, chosen web host) with synthetic data; verify cookies/CORS/CSRF/proxy, health endpoints, alerting.
6. **Product gaps for daily use:** payment-reminder list (even without sending), exports (CSV) for residents, bookings and payments, occupancy and tenant reports, general API rate limiting.
7. **Independent validation** of tenant isolation and authorization; browser E2E added to hosted CI.
8. **First-hostel dry run** with real staff, then the final go/no-go review.
9. **Later scope (separate approvals):** staff roles and management, notification channels, KYC/documents, scheduler, transfers and financial corrections, tenant portal.

## 10. Exact conditions for declaring Nook pilot-ready
All of the following must have linked evidence (this list restates the exit criteria in `FIRST_PILOT_EXECUTION_PLAN.md`; nothing is newly invented):
1. Required workflows pass end-to-end on the real stack.
2. No duplicate bed allocation is possible under concurrency at hostel scale.
3. Tenant isolation and permissions independently validated.
4. Production database roles and grants verified.
5. Migration procedure and abort criteria documented.
6. A pre-migration backup is verified.
7. A real backup restore drill has passed.
8. Encryption-key recovery is demonstrated with approved custodians.
9. API health and database health endpoints return valid JSON on the real hostname.
10. Domain routing is verified.
11. Cookie, CORS, CSRF and proxy behavior are tested on the actual hostnames.
12. Error alerting works.
13. Incident-response roles are named.
14. The owner risk acceptance is signed.
15. The owner separately authorizes deployment.
**Additionally, from this audit:** the owner can create users and reset passwords without a developer (P14, P15), or the owner accepts in writing that a developer performs them for the pilot.

## 11. Limitations of this audit
- Statuses rest on code inspection, documents and the tests listed; nothing was exercised on a deployed system. `app.trynook.in` is not live, so no live behavior was audited.
- Test results cited were produced on 2026-11-13 on one laptop with synthetic data; browser E2E is not in hosted CI.
- One status per feature is a simplification: for example B1 has a finished API and no screen. Frontend and backend percentages inherit that simplification.
- Judgments on borderline cases (for example I2 COMPLETE, E9 PARTIAL, K2 PARTIAL) are the auditor's and are shown so they can be challenged; changing any one status changes the percentage by at most 1.15 points of the 87-feature overall score.
