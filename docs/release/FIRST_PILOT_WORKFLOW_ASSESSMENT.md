# First pilot — workflow assessment (one hostel, about 100 beds)

Prepared 2026-11-13 (~15:30–15:50 UTC) from `main` at `caf57fcb54209a99674e4c362d00a6444506ba8f`. Read-only review of code, tests and documents. **No test was executed in this task.** Nothing here is pilot approval.

## Evidence conventions
- **CODE** = read in the repository now. **CI** = covered by the hosted CI `full-integration` job, which succeeded on the merge commit (the `full` profile in `scripts/ci/test-files.json`). **DOC-E2E** = a browser end-to-end result reported in `docs/release/PILOT_RELEASE_READINESS.md` §4 (local run, "26 passed, 2 skipped (W11, W12), 0 failed"); **not re-run now and not part of hosted CI** (the CI workflow has no browser step).
- Pilot acceptance statuses: **NOT ACCEPTED** (no complete evidence) · **PARTIAL** · **GAP** (not built) · **BLOCKED BY OWNER DECISION**. No workflow is marked accepted, because acceptance needs end-to-end evidence on the real hostnames and an owner decision, and neither exists.

## Limitations
- The pilot brief lists tenant-facing steps (phone OTP, instant booking). The current product is **staff-operated**: only `OWNER` and `PROPERTY_MANAGER` can sign in; residents are records, not users (`prisma/schema.prisma`, enum `MembershipRole`). Resident accounts are "out of this milestone" (`docs/backend/STAFF_ROLE_AND_MEMBERSHIP_CONTRACT.md:314`). This is the largest gap against the brief and needs an owner decision (see FIRST_PILOT_OWNER_DECISIONS.md, D-02).
- Integration test counts below are `test(`/`it(` occurrences per file; they show breadth, not quality.

## Summary
| # | Workflow | Implemented | Integration (CI) | Browser E2E (local, not in CI) | Pilot acceptance |
|---|---|---|---|---|---|
| 1 | Hostel creation and configuration | Yes (staff); organization creation only via ops CLI | Yes | W01, W10 | PARTIAL |
| 2 | Room and bed setup | Yes | Yes | W01, W10 | PARTIAL |
| 3 | Tenant registration and phone OTP | Registration yes (staff-entered); **OTP no** | Registration yes | W10, W02 | **GAP / BLOCKED BY OWNER DECISION** |
| 4 | Instant booking, atomic bed allocation | Staff-created booking, immediate `CONFIRMED`; atomic by row lock | Yes | W03 | PARTIAL (model differs from brief) |
| 5 | Concurrent booking protection | Yes (application-level lock) | Yes, incl. 8-way race | — | PARTIAL |
| 6 | Check-in and check-out | Yes | Yes | W04, W08 | PARTIAL |
| 7 | Booking extension and overstay approval | Extension yes; overstay detection yes; **no separate overstay-approval step** | Yes | W08 | BLOCKED BY OWNER DECISION (semantics) |
| 8 | Monthly rent invoicing | Yes (API + scheduled job); **job not scheduled** | Yes | W11 (**passed** 2026-11-13, see Update) | PARTIAL |
| 9 | Payment recording and reconciliation | Recording yes; **no bank/UPI reconciliation tool** | Yes | W05, W12 (**passed** 2026-11-13, see Update) | PARTIAL |
| 10 | Overdue payment review | Outstanding/overdue views yes; `OVERDUE` is **derived at read time** (traced) | Yes | W05 (dues) | PARTIAL |
| 11 | Owner and manager authorization | Yes (default-deny layer) | Yes + DB-free layer tests | A02 | PARTIAL |
| 12 | Tenant (organization) data isolation | Yes (composite keys, org scoping) | Yes | A02 | PARTIAL (no independent validation) |
| 13 | Occupancy and pending-payment dashboard | Occupancy and outstanding views yes; home page includes labeled demo data | Yes | R01 route sweep | PARTIAL |

---

## 1. Hostel creation and configuration
- **Implemented:** `inventory.controller.ts` — create/list/update/archive properties (a hostel is a *property*), floors, rooms, beds, plus `GET inventory/summary` (CODE).
- **Gap:** no API or UI to create an **organization**. The only path is `scripts/ops/provision-user.ts --create-org` run by an operator with database access (CODE, header comment lines 1–3). The production procedure is undocumented.
- **Tests:** `inventory.integration.test.ts` (9, CI). Browser: W01, W10 (DOC-E2E).
- **Known defects/notes:** the home page contains a labeled demonstration floor plan (`PILOT_RELEASE_READINESS.md` §1, class B). The e2e script contains a fallback "direct disposable fixture seed after UI failure; W01 stays failed" branch (`scripts/e2e/ui-readiness.e2e.mjs:516`) — the readiness document reports no failures, but the fallback exists.
- **Acceptance:** PARTIAL. Needs a documented first-organization procedure and an end-to-end run on the real stack.

## 2. Room and bed setup
- Same controller and tests as above. A partial unique index prevents duplicate active bed labels per room (`beds_room_id_label_active_key`, `20261031154500_slice_2_2_foundation`). Archive endpoints exist.
- **Not evidenced:** bulk creation for about 100 beds (only single-record creation is exposed; creating 100 beds through the UI would be manual). Whether that is acceptable for the pilot is an owner/operator question.
- **Acceptance:** PARTIAL.

## 3. Tenant registration and phone OTP
- **Registration:** staff create resident records (`resident.controller.ts`: POST/GET/PUT/DELETE) or convert an enquiry (`POST enquiries/:id/convert`). A `phone` field is stored; no verification exists.
- **OTP: not implemented.** OTP, SMS and WhatsApp are explicitly out of scope: `docs/MILESTONE_0_SCOPE.md:19` and `docs/nook-phase-3/PHASE_3_SCOPE_REGISTER.md:18`. There is no tenant sign-in or tenant self-registration route.
- **Tests:** `resident-enquiry.integration.test.ts` (21, CI) covers staff-side registration.
- **Acceptance:** **GAP / BLOCKED BY OWNER DECISION.** If the pilot is staff-operated, the OTP step may be dropped from the pilot scope; if tenants must self-register, this needs a scope slice, a provider decision and new security review. Not built, not assumed.

## 4. Instant booking and atomic bed allocation
- **Implemented:** `POST /bookings` by staff. `BookingStatus` is only `CONFIRMED` or `CANCELLED`; there is no pending or payment-gated state. There is no tenant-initiated "instant booking".
- **Atomic allocation:** inside one transaction the service takes an organization gate, then `SELECT … FOR UPDATE` on the bed row, then checks overlap (`booking.service.ts:36–41`).
- **Tests:** `booking.integration.test.ts` (35, CI): overlap rejection (:250), concurrent bookings produce exactly one winner (:256–267).
- **Notes:** the protection is **application-level** (row lock plus overlap check). The only database exclusion constraint found in migrations is for `stay_assignments` (transfers, gated off) — none on `bookings` (CODE, `20261110110000_p4_3_transfers`).
- **Acceptance:** PARTIAL; the model differs from the brief's "instant booking" wording.

## 5. Concurrent booking protection
- **Evidence:** the 8-way parallel booking test (:256), and a race between an extension and a new booking on the same bed (:395–400), both in CI and passing on the merge commit. An `overlapCount` helper asserts zero overlapping live booking pairs afterwards.
- **Gaps:** one bed, 8 parallel requests, synthetic data, a single database instance. No test at hostel scale (about 100 beds, many users). Performance checks PERF-01–06 are listed as not measured (`PILOT_RELEASE_READINESS.md` §1, class B).
- **Acceptance:** PARTIAL. The exit criterion "no duplicate bed allocation is possible under concurrency" has supporting evidence but no scale or independent validation.

## 6. Check-in and check-out
- **Implemented:** admissions (`admissions` CRUD) and `check-ins` (create, update, `POST :id/check-out`, `GET occupancy`).
- **Tests:** `checkin.integration.test.ts` (24), `lifecycle.integration.test.ts` (18), both CI; unit `checkin.rules.test.ts`. Browser: W04 (admit and check-in updates occupancy), W08 (completed checkout and history).
- **Acceptance:** PARTIAL.

## 7. Booking extension and overstay approval
- **Extension:** `POST /bookings/:id/extend` with `newEndDate` and a required `reason`; approver roles `OWNER` and `PROPERTY_MANAGER` have equal authority (`booking.extension.ts`). Tests at `booking.integration.test.ts:353` (overlap blocks it) and `:395` (race).
- **Overstay:** `isOverstay` flags active stays past their end date; the occupancy response lists overstays; "overstay days are never billed unless an extension is approved" (`checkin.rules.ts:15`). The UI has an `OverstayBanner`.
- **Gap/question:** there is no separate "overstay approval" step. Extension is the approval mechanism. Whether that matches the owner's meaning is undecided.
- **Acceptance:** BLOCKED BY OWNER DECISION on semantics (D-05).

## 8. Monthly rent invoicing
- **Implemented:** `POST finance/invoices/generate-monthly`, and a scheduled job `run-invoice-schedule.js`.
- **Not operational:** per `docs/ops/INVOICE_SCHEDULER.md`, no cron service exists and `BILLING_SCHEDULER_ENABLED` must stay unset until the owner approves each step. Monthly invoicing in the pilot would be manual unless the owner approves scheduling.
- **Tests:** `finance.integration.test.ts` (119) and `invoice-scheduler.integration.test.ts` (12), both CI. Browser W11 was skipped in the earlier reported run and **passed** in the 2026-11-13 re-run (see Update).
- **Acceptance:** PARTIAL.

## 9. Payment recording and reconciliation
- **Implemented:** `POST finance/payments` (methods `CASH`, `UPI`, `BANK_TRANSFER`), reversal (`payments/:id/reverse`), adjustments, voids, receipts, `reports/monthly`, `outstanding`. Idempotency keys exist. No payment gateway code exists; manual recording is the pilot assumption.
- **Gap:** "reconciliation" is limited to reports and outstanding views; no bank-statement or UPI import and no automated matching exist. The owner must define what reconciliation means for the pilot (D-06).
- **Tests:** finance integration (119, CI). Browser W05; W12 (reverse and replace payment) was skipped in the earlier reported run and **passed** in the 2026-11-13 re-run (see Update).
- **Acceptance:** PARTIAL.

## 10. Overdue payment review
- **Implemented:** an `OVERDUE` status, `daysOverdue`, an `outstanding` endpoint and the `OutstandingPayments` view.
- **Traced (Update 2026-11-13):** `OVERDUE` is **derived at read time**: the invoice response carries both `storedStatus` and a computed `status` (`finance.service.ts:158–175`, `effectiveStatus`, `daysOverdue`); no automatic action follows, matching the frozen rule "overdue reviewed by owner; no auto-cancel" (`TASK_4F_FINANCE_PLAN.md:91`).
- **Acceptance:** PARTIAL until the transition is traced and tested end to end.

## 11. Owner and manager authorization
- **Implemented:** a default-deny permission layer; routes declared in `apps/api/src/auth/permissions.ts`. Financial correction approvals are owner-only where `financialImpact` is set (`corrections.service.ts`, owner check at the review step).
- **Tests:** `scripts/qa/permission-layer.test.ts` (database-free, listed in the CI `quality` profile). DOC: 87 declared routes and 259/259 behavior parity.
- **Notes:** authorization has not been independently reviewed.
- **Acceptance:** PARTIAL; needs independent validation and a check against production grants.

## 12. Tenant data isolation
- **Meaning:** isolation between hostel organizations. There is no resident sign-in, so resident-to-resident isolation is not applicable today.
- **Implemented:** `organization_id` on every table with composite keys (`20261101190000_tenant_composite_keys…`) and organization gates in services.
- **Tests:** cross-organization cases appear in the booking, check-in, corrections, finance and migration integration files (CI). DOC: "8/8 PostgreSQL tests, foreign ids 404, no list leakage".
- **Acceptance:** PARTIAL; the exit criterion calls for **independent** validation, which has not happened.

## 13. Occupancy and pending-payment dashboard
- **Implemented:** `GET check-ins/occupancy` (including overstays), `GET inventory/summary`, the `FinanceDashboard`, `OutstandingPayments` and monthly reports.
- **Notes:** the home page includes a labeled demonstration property (DEMO DATA badge), per `PILOT_RELEASE_READINESS.md` §1 class B.
- **Acceptance:** PARTIAL.

---

## Cross-cutting coverage and gaps
| Item | State |
|---|---|
| Hosted CI | `quality` and `full-integration` green on the merge commit; the `full` profile covers account-security, auth, booking, checkin, corrections, cross-origin, finance, inventory, invoice-scheduler, lifecycle, observability, resident-enquiry, uuid-params |
| Browser UI-to-API E2E | Exists (`scripts/e2e/ui-readiness.e2e.mjs`, scenarios A01–A04, W01–W12, R01–R02, X02 and others); **local only**, not re-run for this task, W11 and W12 skipped in the reported run |
| Scale | A **local** 100-bed concurrency test now exists and passes (new, untracked, not in CI; see Update). PERF-01–06 remain unmeasured; no multi-user or production-hardware evidence |
| Live-stack behavior | Nothing verified on Railway or the real hostnames |
| Payments | Manual recording only; gateway out of scope unless the owner approves |
| Phase 4 features | Transfers, adoption, financial correction apply remain gated off |

---

## Update 2026-11-13 (pilot engineering phase 1): evidence added
Source: `PILOT_TEST_EVIDENCE.md` (T-01…T-09) and `PILOT_ENGINEERING_READINESS_PHASE_1.md`. **No acceptance status was promoted: no workflow is accepted.**

| Item | New evidence | Effect on this assessment |
|---|---|---|
| Browser E2E on current `main` (T-01) | 28 passed, 0 failed, **0 skipped** (W11 and W12 included), 276 route/viewport checks, 0 page errors; local, not in hosted CI | Workflows 1–2, 4, 6–10, 11–13 now have a current local UI-to-API run behind them. The "W11/W12 skipped" caveats above are superseded |
| 100-bed concurrency (T-03, new test) | 300 competing bookings on 100 beds: exactly one winner per bed, 0 overlaps, no 5xx; mixed adjacent/overlapping windows: 0 overlaps | Workflows 4–5: the application-level lock holds at hostel scale on one instance with synthetic data. Still no DB-level constraint, no multi-user, no production hardware |
| `OVERDUE` derivation | Derived at read time (traced in code) | Workflow 10: the earlier open question is closed |
| Extension approval trace | Both roles may approve today; exact owner-only change list written (not implemented) | Workflow 7 stays BLOCKED BY OWNER DECISION (D-05) |
| Bulk room/bed creation | No bulk path exists; one request per room/bed | Workflows 1–2: manual entry is possible; whether it is acceptable is D-03 |
| Roles/grants draft (T-05) and migration rehearsal (T-04) | Draft verified with 0 ACL violations on a disposable cluster; forward repair rehearsed | Workflow 11/12 production grants remain unverified on any real database |

## NOT VERIFIED
Any behavior on a deployed stack; hosted-CI results for the new test files; independent validation of isolation and authorization; whether staff-only operation satisfies the pilot brief; whether manual creation of about 100 beds is acceptable (D-03).
