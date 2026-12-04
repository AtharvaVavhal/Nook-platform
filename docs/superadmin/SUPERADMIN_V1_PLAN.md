# Nook Superadmin V1: architecture and implementation plan

Date: 2026-12-04. Status: **PROPOSED, awaiting approval. Nothing is implemented or deployed.**
Companion to `SUPERADMIN_AUDIT.md`. **Keep both out of the public repository.**

## 0. Phase 0: critical blockers

| Item | State on 2026-12-04 01:07 IST | Action | Needs approval |
|---|---|---|---|
| Automatic backup | **Not verified**: no run yet (due about 02:00) | Read the log after 02:00; expect `Backup published` | No (read only) |
| Download and restore | Manual path proven (latest `nook-manual-20261203T162701Z`) | Turn the proven commands into `scripts/ops/pull-backup.sh` (dump, encrypt, restore locally, compare counts, delete copy); run weekly and before every change; keep an off-Mac copy | No (read only) |
| Retrieval of nightly artifacts | **No proven method** | One drill: attach the backup volume to a temporary always-running service, download one artifact, restore it, reattach. Pauses nightly backup meanwhile | **Yes** |
| MFA on infrastructure | Not confirmed | You check and enable: the Google account behind the logins first, then GitHub, Railway, Vercel, domain registrar, Renflair, Healthchecks, Sentry if used. Store recovery codes off the Mac | You do it |
| Rotate `nook_migrator` password | Outstanding | Change it, update the local password file, prove with a read-only login | **Yes** |
| Rotate Renflair key | Outstanding | New key in Renflair, update the Railway variable, API restarts, test one code | **Yes** |
| Account create / reset / revoke | Scripts exist; production route not rehearsed | Write the runbook and rehearse on a trial database, then one read-only connection check on production | **Yes** for the production step |

Until Superadmin V1 ships, account work uses these scripts, not hand-written SQL.

## 1. Authentication and authorization

A **separate principal**, built the way the resident principal already is. Not a third `MembershipRole`.

- **App:** new `apps/platform` (React + Vite, existing design tokens), its own Vercel project, `admin.trynook.in`.
- **API:** the same `nook-api`, new module `apps/api/src/platform/`, all routes under `/api/v1/platform`.
- **Identity:** `platform_admins`, unrelated to `users`. An e-mail can exist in both; the credentials stay independent.
- **Creating administrators:** command line only (`scripts/ops/platform-admin.ts`, privileged database URL). The runtime
  database role gets **no INSERT** on `platform_admins`, so no API bug can create one.
- **Sign-in:** password (existing scrypt hasher) then **TOTP, mandatory**. No session is issued until both pass. First
  sign-in forces a password change and TOTP enrolment.
- **TOTP:** RFC 6238 with Node's `crypto` (no dependency; verified against the RFC test vectors). Secret encrypted with
  AES-256-GCM using a Railway variable. A used time step is rejected. Ten one-time recovery codes, stored hashed. Lost
  phone and codes: reset by command line.
- **Session:** own cookie `nook_platform_session` and table; HttpOnly, Secure, SameSite=Strict; 15 minutes idle,
  4 hours absolute. Own CSRF token.
- **Authorization:** a new access kind `platform` in `auth/permissions.ts` and `access.guard.ts`. Default deny stays. A
  staff or resident session on a platform route is refused, and the reverse.
- **Origin:** `PLATFORM_WEB_ORIGIN` may call only `/platform/*`; the owner and resident origins may not. Unset means
  every platform route answers 404 (the off switch).
- **Step-up:** suspend, reactivate, disable, revoke and reset require a fresh TOTP code.
- **One platform role** in V1.

## 2. Database changes

One migration, additive only.

| Table | Columns |
|---|---|
| `platform_admins` | id, email (unique), display_name, password_hash, password_change_required, totp_secret_enc, totp_enrolled_at, totp_last_step, status, created_at, updated_at |
| `platform_sessions` | id, platform_admin_id, token_hash (unique), csrf_hash, created_at, last_seen_at, idle_expires_at, absolute_expires_at, revoked_at, revoked_reason |
| `platform_recovery_codes` | id, platform_admin_id, code_hash, used_at |
| `subscriptions` (one per hostel) | organization_id (PK), status `PILOT/TRIAL/ACTIVE/CANCELLED`, price_per_bed Decimal(10,2), billed_beds, cycle `MONTHLY/ANNUAL`, starts_on, renews_on, grace_days, notes, updated_at |
| `subscription_payments` (append-only) | id, organization_id, period_start, period_end, amount, received_on, method, reference, voids_payment_id, recorded_by, created_at |

Plus one nullable column `audit_events.platform_admin_id`. Login throttling reuses `login_throttles` with new scopes.

- Price per bed is per month; an annual cycle bills 12 months. A discount is simply a lower price, explained in notes.
- "Paid / due / overdue" is **calculated** from `renews_on`, `grace_days` and payments, not stored.
- A wrong payment is corrected by a voiding row, never edited.
- These tables are unrelated to resident `invoices` and `payments`.
- `grants.sql` and the CI grant matrix: `subscription_payments` append-only; no INSERT on `platform_admins`.

## 3. API endpoints (`/api/v1/platform`)

| Group | Endpoints |
|---|---|
| Auth | `GET csrf` · `POST login` · `POST mfa/enroll` · `POST mfa/verify` · `POST password` · `POST logout` · `GET me` |
| Overview | `GET overview` |
| Hostels | `GET hostels?query&status&subscription` · `POST hostels` (hostel + first owner, one transaction) · `GET hostels/:id` · `PATCH hostels/:id` (name) · `POST hostels/:id/suspend` · `POST hostels/:id/reactivate` |
| Accounts | `GET accounts` · `POST hostels/:id/accounts` (owner or manager) · `POST accounts/:id/reset-password` · `POST accounts/:id/disable` · `POST accounts/:id/enable` · `POST accounts/:id/revoke-sessions` · `POST memberships/:id/revoke` |
| Subscriptions | `GET subscriptions` · `PUT hostels/:id/subscription` · `GET hostels/:id/subscription/payments` · `POST hostels/:id/subscription/payments` · `POST subscription-payments/:id/void` |
| Audit | `GET audit-events?hostel&action&from&to` (paged, read only) |
| Settings | `GET sessions` · `POST sessions/:id/revoke` · `POST recovery-codes` |

**"Invite" an owner:** there is no e-mail service. As today, a random temporary password is shown **once**, you pass it to
the owner, and they must change it. No new provider.

Writes take a reason where destructive, run in one transaction with their audit row, and reuse the rules in
`scripts/ops` (shared code, so script and API cannot differ).

**Suspend** sets `OrganizationStatus.DISABLED` and revokes sessions. Existing checks already then block **staff and
residents** and skip rent invoicing for that hostel. It is always manual; an overdue subscription never suspends by
itself. **Archive and termination are not in V1.**

## 4. Pages

| Page | Content |
|---|---|
| Overview | Hostels by status; rooms, beds, occupied, vacant; residents (count only); active owners/managers; subscriptions by status; monthly recurring revenue; due and overdue; API and database health; last 10 admin actions |
| Hostels | Searchable list; create; detail with status, counts, accounts, subscription, history |
| Accounts | Owners and managers: role, status, last sign-in; reset, disable, revoke |
| Subscriptions | Price, beds, renewal date, payment state; record or void a payment |
| Audit Logs | Filterable, read only |
| Settings | Own password, MFA recovery codes, own sessions |

MRR = sum of `price_per_bed × billed_beds` over ACTIVE subscriptions (PILOT and TRIAL excluded). Backup status is not
shown: the API has no trustworthy source for it, and showing a guess would be worse.

Design: existing tokens (Midnight Indigo `#171338`, Violet `#7657F6`, Lavender `#F4F1FF`, text `#26233D`), the current
table, form and dialog patterns, loading/empty/error states, keyboard access. Laptop first; readable on a phone.

**Privacy:** no resident names, phones, documents, finances or sign-in data anywhere in the platform API. Counts only.

## 5. Threat assessment

| Threat | Control | Remaining risk |
|---|---|---|
| Hostel account gains platform access | Separate table, cookie, guard, origin; tests for every route | Low |
| Stolen platform password | Mandatory TOTP, throttling | Phishing a live code is possible (passkeys later) |
| Session theft / forgery | Strict cookies, CSRF, exact origin, short expiry | Compromised laptop |
| API bug creates an administrator | No INSERT grant | Anyone with the privileged database URL |
| Cross-tenant leak through platform queries | One read repository returning aggregates; response contracts tested for absence of resident fields | These queries are deliberately cross-tenant, so review them carefully |
| Accidental suspension | Typed hostel name, reason, fresh TOTP, reversible | Low |
| Audit tampering | Append-only grant | Database owner |
| Brute force locks out the administrator | Per account+address and per address limits, as today | Temporary lockout |
| Exposed login page | Off switch, throttling, no account enumeration | Public host; an extra network restriction is not planned |
| Lost phone | Recovery codes, command-line reset | Low |
| Infrastructure account takeover | Phase 0 MFA | **Overrides every control here** |

## 6. Phases and effort

Working days, rough. Each phase is its own pull request and stops for approval.

| Phase | Content | Effort |
|---|---|---|
| 0 | Blockers above | 1–2 days |
| 1 | Migration, platform sign-in with TOTP, guard, admin script, security tests | 3–4 days |
| 2 | Hostels and Accounts (API + pages), audit rows | 3–4 days |
| 3 | Subscriptions | 2 days |
| 4 | Overview, Audit Logs, Settings, design pass | 2 days |
| 5 | Review, trial rehearsal, production release | 1–2 days |
| | **Total** | **about 12–16 days** |

**The pilot does not have to wait for this.** With Phase 0 done, it can start on the scripts while V1 is built.

Room rename and archive already exist in the **owner** app (an earlier note here said otherwise); they only need to be
easier to find, with clear error messages. The app's own archive behaviour is used, never a hard delete.

## 7. Testing

- Unit: TOTP vectors and replay, recovery codes, payment-state and MRR calculations.
- Integration (real PostgreSQL, real grants): MFA cannot be skipped; every platform route refuses anonymous, owner,
  manager and resident callers; platform session refused on staff and resident routes; origin and CSRF; suspend blocks
  staff and resident sign-in and reactivate restores; disable revokes sessions; each privileged action writes exactly one
  audit row; no resident fields in any response; runtime role cannot insert an administrator or change payments.
- Extend the route-inventory test and `scripts/ci/test-files.json`.
- Browser pass of the six pages; keyboard check.
- No weakening of existing checks; the current suite must still pass. Synthetic data only.

## 8. Deployment (each step approved separately)

1. Backup and restore test.
2. Migration job; confirm the count; apply `grants.sql`; run `verify_privileges.sql` (expect no rows).
3. **Update `BACKUP_EXPECTED_MIGRATIONS_SHA256`** and run one backup (this was missed once).
4. New Railway variables `PLATFORM_WEB_ORIGIN`, `PLATFORM_MFA_KEY` (keep a copy of the key off the Mac); deploy the API.
5. New Vercel project and `admin.trynook.in` DNS record; deploy.
6. Create your administrator by script; enrol MFA; store recovery codes.
7. Smoke test with a synthetic hostel on a trial setup first, not by suspending the real one.

Rollback: unset `PLATFORM_WEB_ORIGIN` (platform off), redeploy the previous API. New tables stay.

## 9. Decisions for you

| # | Question | Recommendation |
|---|---|---|
| D1 | Separate app at `admin.trynook.in`? | Yes |
| D2 | Temporary password instead of e-mail invitations? | Yes |
| D3 | Suspension also blocks the resident app? | Yes (current behaviour) |
| D4 | One platform administrator role, you only? | Yes, plus a second, sealed recovery administrator |
| D5 | Start the pilot before V1 is finished? | Yes, after Phase 0 |
