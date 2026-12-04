# Nook Superadmin audit

Date: 2026-12-04. Code audited: `main` at `25b289a`. Method: code reading. No tests were run, no application code was
changed, and nothing in production was changed by this audit.

**Keep this file out of the public repository** until the findings are closed.

## A. Executive summary

**There is no Superadmin dashboard.** No platform-administrator role, API, screen or database field exists
(`MembershipRole` is `OWNER` or `PROPERTY_MANAGER` only, `prisma/schema.prisma`). `apps/web/src/admin/` is the **hostel
owner's** admin area, not a platform one.

Platform work today is done by command-line scripts in `scripts/ops/` and by direct database access.

**Recommendation:** do not build a Superadmin dashboard for a one-hostel pilot. Secure the accounts that already act as
Superadmin (Railway, GitHub, Vercel, the database), prove backups, and add a few small scripts and screens. Build a
dashboard when there are several paying hostels.

Corrections to the brief: the web apps are hosted on **Vercel**, not Cloudflare Pages.

## B. Feature inventory

MISSING = not built. NOT REQUIRED = missing, and a one-hostel pilot does not need it.

### Dashboard

| Capability | Status | Evidence |
|---|---|---|
| Total / active / suspended hostels | NOT REQUIRED | No platform route; every query is scoped to the session's organization |
| Platform room, bed, occupancy, resident, staff totals | NOT REQUIRED | Same |
| Subscriptions, MRR, trials, outstanding payments | MISSING (NOT REQUIRED) | No subscription model in the schema |
| Platform activity | PARTIAL | `audit_events` is written; no read API |
| System health | PARTIAL | `GET /api/v1/health`, `/health/database` (`apps/api/src/health.controller.ts`) |
| Real or mock statistics | Real (owner dashboard) | `apps/api/src/dashboard/`, `GET` inventory summary used by `InventoryOverview.tsx`. `propertyDemo.ts` / `FloorPlan.tsx` hold demo data but no screen imports `FloorPlan` |

### Hostel lifecycle

| Capability | Status | Evidence |
|---|---|---|
| Create hostel + first owner | PARTIAL | `scripts/ops/provision-user.ts --create-org` (one transaction, audited) |
| Unique hostel identifier | COMPLETE | `Organization.publicId`, unique, immutable (trigger `organizations_public_id_immutable`) |
| Configure hostel details | MISSING | Organization page is read-only (`AdminShell.tsx` SettingsPage); only `name` exists |
| Bed capacity | PARTIAL | Actual beds are recorded; no contracted/billable capacity |
| Subscription plan | MISSING | — |
| Activate / suspend / reactivate | PARTIAL | `OrganizationStatus.DISABLED` is enforced at login, session, resident portal and invoice job (`auth.service.ts`, `session.service.ts`, `resident-auth/policy.ts`, `jobs/invoice-scheduler.service.ts`). **Nothing sets it**: no script, API or audit entry |
| Archive / terminate / retention | MISSING | No procedure. `resident-retention-cleanup.ts` covers sign-in tables only |

### Subscription billing (Nook charging hostels)

All of: per-bed price, hostel-specific price, billable beds, cycles, trials, pilot price, discounts, start/expiry,
renewals, subscription invoices, payment confirmation, balances, grace period, history: **MISSING, NOT REQUIRED FOR
PILOT**. The existing `Invoice` / `Payment` tables are **resident rent only** and must not be reused for it.

For the pilot, a written agreement and a spreadsheet (hostel, price per bed, beds billed, start date, paid-until,
payments received) are enough.

### Owners and staff

| Capability | Status | Evidence |
|---|---|---|
| Create owner / manager | PARTIAL | `provision-user.ts`; temporary password, forced change |
| Invitation workflow | MISSING | Temporary password handed over by the operator |
| Deactivate access | COMPLETE (script) | `revoke-access.ts`: revokes membership and its sessions, audited |
| Disable a user entirely | PARTIAL | `UserStatus.DISABLED` enforced; nothing sets it |
| Password recovery | PARTIAL | `reset-password.ts` (operator only); no self-service |
| Own password change | COMPLETE | `POST /auth/password`, revokes other sessions |
| Owner manages staff | MISSING | Staff page states it is unavailable; no membership endpoints |
| Roles | PARTIAL | Two roles; no warden/staff role; no per-property assignment |
| Permission enforcement | COMPLETE | Global default-deny `auth/access.guard.ts` + `permissions.ts`; `test/permission-layer.test.ts` checks every route |
| Account history | PARTIAL | Auth events audited; no screen |
| Ordinary accounts becoming Superadmin | Not possible | No such privilege exists; no HTTP route creates users or memberships |

### Onboarding

| Step | Status | Note |
|---|---|---|
| 1–2 Create hostel and owner | Manual | Script needs the privileged database URL; **a rehearsed way to run it against the private production database was not verified in this audit** |
| 3 Pricing | Manual | Outside the system |
| 4 Owner setup | PARTIAL | No hostel profile |
| 5 Rooms and beds | PARTIAL | Add and bulk-add work. Room rename and archive exist but are hard to find (click the room name); a duplicate name shows only "Request failed (409)" |
| 6 Staff accounts | Manual | Operator script |
| 7–8 Registration and QR | COMPLETE | `RegistrationsPage.tsx` on/off switch, `PortalQrPage.tsx`. Registration is currently off |
| 9 Go live | No checklist in the product | `NOOK_HOSTEL_OPERATIONS_RUNBOOK.md` (untracked) |

Residents can be imported with `scripts/ops/import-residents.ts`.

Duplicate risks: `--create-org` does not check for an existing hostel with the same name. Duplicate e-mail, room name
(per property), floor label/ordinal and bed label are refused by the database.

### Platform operations

| Capability | Status |
|---|---|
| Hostel search / subscription filters | NOT REQUIRED |
| Support requests, announcements, feature flags, maintenance mode | NOT REQUIRED |
| Registration control | COMPLETE (per hostel, by the owner) |
| Backup status | PARTIAL (service logs, heartbeat; no screen; see below) |
| Error reporting | PARTIAL (optional Sentry; whether it is on in production was not checked) |
| Administrative activity log screen | MISSING |

### Backup status (reported separately)

- **Manual copies: verified.** Latest `nook-manual-20261203T162701Z`, restore-tested, all 44 table counts matched. Many
  rooms and beds were added after it, so take a new copy.
- **Automatic backup: NOT VERIFIED.** The expected-migrations value was stale after migration 27 and was corrected on
  2026-12-03. No run had appeared by 01:02 IST on 2026-12-04; the first scheduled run is about 02:00 IST.
- **Retrieval of automatic backups: no proven method.** They sit on a Railway volume that the CLI could not read while
  the service was idle.
- Backups and the decryption key are both on one Mac unless copied elsewhere since.

## C. Security findings

No Critical code vulnerability was found by this reading. This was not a penetration test.

| # | Severity | Finding |
|---|---|---|
| S1 | High | **The real Superadmin is whoever holds the Railway, GitHub and Vercel logins and the database passwords.** 2FA on these was deferred and has not been confirmed |
| S2 | High | **`nook_migrator` password rotation is outstanding** (part of it was once printed in a session log). The Renflair key rotation is also outstanding |
| S3 | High | **Routine data edits are being made with superuser SQL** (2026-12-03: renames, deletes, copies, and deletion of test residents and financial records with immutability triggers disabled for one transaction). This skips the app's validation, tenant scoping, locking and audit log. Stop this once real residents exist |
| S4 | High | **Automatic backup unverified and not retrievable** (see above) |
| S5 | Medium | No MFA for owner or manager accounts (password only) |
| S6 | Medium | `PROPERTY_MANAGER` holds every permission at the route layer; only some actions are OWNER-only inside services (refunds, resident portal accounts, some corrections). There is no restricted warden role. Give this role only to someone trusted like an owner |
| S7 | Medium | No audit writes were found in the inventory, resident or enquiry modules, so those changes cannot be traced |
| S8 | Medium | No way to suspend a hostel or disable a user except by hand-written SQL |
| S9 | Low | Rate limiting was found on sign-in and resident code/lookup routes only; no general API limit |
| S10 | Low | `reset-password.ts` clears sign-in lockouts for **all** accounts |

**In place and sound:** default-deny route guard; organization taken from the session, not the request; HttpOnly,
SameSite=Strict cookies; CSRF and exact-origin checks on writes; 30-minute idle / 8-hour session limit; login
throttling; resident and staff sessions separated; runtime database role has no DELETE and cannot change `audit_events`
or payment ledgers (`docs/production/deploy-kit/grants.sql`); the two `$queryRawUnsafe` uses seen are parameterised
with fixed table names; `npm audit --omit=dev` reports 0 vulnerabilities. Integration tests include cross-organization
cases (18 of 25 files mention a second organization or tenant); they were not re-run here.

Tenant isolation was checked by design and sampling, not query by query.

**If a Superadmin is built later:** a separate table, cookie, guard and origin (as the resident principal is), MFA
required, no resident personal data by default, every action audited. Do not add it as a third `MembershipRole`.

## D. UI/UX findings

There are no Superadmin pages. Related owner screens, from code and the owner's screenshots (not a full visual or
accessibility review):

- "Staff and access", "Notifications", billing settings and transfer queue show "not available" pages with developer
  wording ("contract", "owner decisions D1–D8"). Hide them or reword them before a commercial pilot.
- Errors such as a duplicate room name show "Request failed (409)".
- Room rename/archive is only reachable by clicking the room name (an earlier version of this report wrongly said it did not exist).
- "Ordinal" on the floor form is unexplained.
- Floor "Label" and room "Label" were confused during setup.
- Safari and phones remain untested for the designer.

## E. Pilot blockers

For onboarding **one** hostel, only these:

1. Automatic backup proven to run **and** be retrieved (S4).
2. 2FA on Railway, GitHub, Vercel and the domain account; rotate the two outstanding secrets (S1, S2).
3. A written, rehearsed procedure to create, reset and revoke accounts in production (onboarding steps 1, 2, 6).

A Superadmin dashboard and subscription billing are **not** blockers.

## F. Minimal implementation plan

Effort is a rough estimate of working time.

| Priority | Work | Effort | Files | Migration | Testing |
|---|---|---|---|---|---|
| P0 | 2FA and secret rotation | 1–2 h (owner + operator) | none (settings) | No | Sign in again; health checks; one backup |
| P0 | Confirm nightly backup; make one retrievable and restore it | 0.5–1 day | `backup/`, runbook | No | Real restore |
| P0 | Account runbook, rehearsed on a trial database | 0.5 day | `docs/ops/`, `scripts/ops/` | No | Create, reset, revoke end to end |
| P1 | `set-org-status.ts` and `set-user-status.ts` (audited, end sessions) | 0.5 day | `scripts/ops/` | No | Integration test: disabled hostel cannot sign in |
| P1 | Visible room Edit link; clear conflict messages | 1 day | `apps/web/src/ops/` (API exists) | No | Web tests |
| P1 | Audit inventory and resident changes | 1 day | `inventory/`, `resident/` | No | Assert rows written |
| P1 | Pilot agreement and subscription spreadsheet | 1–2 h | outside the code | No | — |
| P2 | Reword or hide unavailable screens; floor form help | 0.5 day | `admin/AdminShell.tsx`, `App.tsx` | No | Web tests |
| P3 | Staff management screens and a restricted role | 4–6 days | `auth/`, new `staff/`, web | Yes | Permission matrix |
| P3 | Subscription records (plan, price per bed, period, payments) | 3–5 days | new module | Yes | Unit + integration |
| P3 | Superadmin dashboard with MFA | 2–3 weeks | new module and app | Yes | Isolation and escalation tests |
| P3 | Owner MFA, self-service recovery | 3–4 days | `auth/` | Yes | Auth tests |

## G. Readiness assessment

- **Using a Superadmin dashboard in the first pilot: NO-GO.** There is none.
- **Running the pilot without one, operator-managed: CONDITIONAL GO**, once the three items in section E are done.
  Until then this audit does not support calling it ready for commercial use.

Not verified: production configuration and account 2FA status, test results, a penetration test, full query-level
tenant review, visual and accessibility review.
