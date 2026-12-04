# Superadmin (Nook platform administration)

## Scope approval

Approved by the repository owner on 2026-12-04, Phase 1: separate platform administrator accounts, mandatory TOTP,
isolated sessions, audit logging, time-limited single-use temporary passwords, and the application shell for a separate
frontend (`apps/platform`, intended for `admin.trynook.in`). Hostel management and subscriptions are later phases.

## How it works

- Principals: `platform_admins`, unrelated to `users`. Created only by `scripts/ops/platform-admin.ts`; the API's database
  role has no `INSERT` or `DELETE` on that table.
- Sign-in: password, then TOTP. The password step yields a 5 minute session that can only complete the second factor.
  A full session lasts 15 minutes idle, 4 hours at most.
- Sensitive actions (change password, revoke a session, new recovery codes) need a second factor within 5 minutes.
- Every route is under `/api/v1/platform`, declares `@Platform(stage)`, and is checked by the global guard: off switch,
  exact `Origin`, CSRF token, platform cookie. Owner, staff and resident sessions are not read there, and the platform
  cookie is not sent anywhere else.
- Audit: `audit_events.platform_admin_id`; each row has action, target, time and `result`. No secrets.
- Temporary passwords (administrators, owners, managers): valid 24 hours, for one sign-in, then must be changed.
  Passwords issued before this change keep working until they are changed or reset.

## Sign-in limits

Per e-mail and source address: 5 wrong passwords. Per source address: 20. Per e-mail from all addresses: 20, so someone
who knows an administrator's address can fill it. A browser that has completed both factors before carries a signed
90-day `nook_platform_device` cookie that skips **only** that account-wide limit; it grants no access. A new browser can
still be held off for 15 minutes; use the emergency account then. Wrong codes: 5, reachable only with the password.
Changing `PLATFORM_MFA_KEY` also forgets these browsers.

## Configuration

| Variable              | Meaning                                                                                                                     |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `PLATFORM_WEB_ORIGIN` | Exact origin of the admin app. Unset: every platform route answers 404                                                      |
| `PLATFORM_MFA_KEY`    | `openssl rand -base64 32`. Encrypts TOTP secrets. Keep a copy off the server; losing it means resetting every administrator |

## Accounts

    node --import tsx scripts/ops/platform-admin.ts create  --confirm-target <host:port/db> --email <e> --name "<n>"
    node --import tsx scripts/ops/platform-admin.ts reset   --confirm-target <host:port/db> --email <e>
    node --import tsx scripts/ops/platform-admin.ts disable --confirm-target <host:port/db> --email <e>

**Emergency recovery account:** create a second administrator, sign in once, change the password, enrol a second factor on
a different device, and keep its password and recovery codes sealed offline. Never put them in the repository, a chat or
a ticket. Check once a quarter that it still signs in.

## Dependency audit (2026-12-04)

`npm audit`: 7 moderate, 0 high, 0 critical. `npm audit --omit=dev`: **0**.
All seven are one chain: `typescript-eslint` (and its parser, plugin, type-utils, utils, typescript-estree) depending on
a `minimatch` with two advisories (GHSA-g3hv-75wg-m249 denial of service, GHSA-c859-jr93-m5j4 escaping). It is the
linter. It runs on developer machines and CI against this repository's own files, and is not part of the API or any web
bundle, so nobody outside can supply it a pattern. A non-major update (`typescript-eslint` 8.74.0) is available; take it
as its own change.

## Hostel suspension policy (approved 2026-12-04, built in Phase 2)

Two kinds are kept distinct: **commercial** (subscription) and **emergency security**.

| Who or what         | While suspended                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| Owners and managers | Cannot sign in or act; existing sessions are revoked                                               |
| Residents           | Can sign in; read existing receipts and permitted records only; nothing can be submitted; told why |
| Operations          | No new bookings or registrations; no automatic rent invoices                                       |
| Data                | Nothing is deleted or altered                                                                      |

Reactivation must not create duplicate invoices or charge retroactively by surprise. Suspending and reactivating need a
recent second factor and are audited.

## Release (coordinated; every step needs its own approval)

Do these together, in this order:

1. Take a verified backup (`docs/ops/ACCOUNT_AND_BACKUP_RUNBOOK.md`).
2. **Retrieve one automatic backup and restore it.** Publication is confirmed; retrieval has never been proven.
3. Run the migration; apply `docs/production/deploy-kit/grants.sql`; `verify_privileges.sql` must return no rows.
4. **Rebuild and redeploy `nook-backup`.** Its image carries its own copy of `verify_privileges.sql`; with the old copy,
   every backup after the migration fails.
5. **Update `BACKUP_EXPECTED_MIGRATIONS_SHA256`**, then watch one backup publish.
6. Deploy the API (only after step 3). Set `PLATFORM_WEB_ORIGIN` and `PLATFORM_MFA_KEY` when the admin app is ready.
7. Deploy the admin app and its DNS record. Create the two administrators.
8. **Smoke tests:** API health; owner sign-in, room list and one read of each main screen; resident sign-in; Nook Studio
   opens a saved layout; admin sign-in with a code; a hostel account is refused on the admin app; one backup publishes.

**Rollback**

| Problem                               | Action                                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------- |
| Admin app or sign-in                  | Unset `PLATFORM_WEB_ORIGIN` (platform routes answer 404); remove the admin DNS record    |
| API                                   | Redeploy the previous API. It ignores the new tables and columns, so the migration stays |
| Temporary passwords under the old API | They stop being time limited; reset them again after rolling forward                     |
| Backups failing                       | Check steps 4 and 5 before anything else                                                 |

Never drop the new tables or columns to roll back. Restoring a backup over production is a separate, explicit decision.
