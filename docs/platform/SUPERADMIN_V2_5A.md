# Super Admin V2.5a: read-only platform console

V2.5a turns on the platform administrator console that Phases 1 and 2 built, **read-only**. Authentication, MFA, sessions
and audit are unchanged (see `SUPERADMIN_PHASE1.md`). Nothing here is active until the release steps below are run.

## Scope approval

Approved by the repository owner on 2026-12-10 ("Proceed with the approved V2.5a implementation"). Local implementation
only: nothing is deployed, no production setting or secret is created, no administrator account is created, and no
platform route is active in production. Customer management, subscriptions, module controls and backup status are
later releases.

## What an administrator can do

| Page          | Shows                                                                                                         | Route                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Overview      | Organizations (total, active, onboarding, suspended, disabled), properties, rooms, beds, occupancy, residents | `GET /platform/overview`                                             |
| Organizations | Directory with search, status filter and pagination; one organization with its property summary               | `GET /platform/organizations`, `GET /platform/organizations/:id`     |
| Properties    | Every property with rooms, beds, occupied, vacant, out of service                                             | `GET /platform/properties`                                           |
| System health | API version, database reachability, whether management is on. Backups are **not** visible to the API          | `GET /platform/health`                                               |
| Audit logs    | Platform administrator events (unchanged)                                                                     | `GET /platform/audit-events`                                         |
| Settings      | Password, recovery codes, sessions (unchanged)                                                                | `/platform/auth/*`, `/platform/sessions`, `/platform/recovery-codes` |

Revenue and subscriptions are reported as **Not configured** until V2.6. No figure is estimated.

## What an administrator cannot see

Every response is built from an explicit allow-list (`apps/api/src/platform/insights.service.ts`): organization name,
status, creation date, property name and code, and counts. There is no resident name, phone, e-mail, photograph,
document, agreement, booking, rent, deposit, invoice, payment, owner contact or suspension reason. The queries select ids,
flags and counts only. Tests seed private values in the database and fail if any reaches a response.

Counts follow the dashboard's rules: live beds are those not archived (in an archived room, floor or property they are
not counted); a bed is occupied when it holds an open stay (transfers move the physical bed); an occupied bed that is out
of service stays occupied; vacant means not occupied and in service. Platform totals leave out disabled organizations.

## `PLATFORM_MANAGEMENT_ENABLED`

Default **off**; only the exact value `true` turns it on (`false` or unset is off; any other value stops the API from
starting). While off, every route that creates or changes an organization, owner or staff account, **and every route that
reads staff accounts**, answers `404` before the origin, CSRF or session is checked, even for a signed-in administrator.
That is `HostelsController` (`/platform/hostels...`, `/platform/accounts...`). Password change, MFA, step-up, recovery
codes, sessions, sign-out and the read-only pages above are not management and always work.

A test lists every platform route and fails if a route outside the short always-on list is not behind the switch, so a
route added later is closed by default. The admin app offers the Hostels and Accounts pages only when `GET
/platform/auth/me` reports `management: true`. V2.5b is the release that turns this on, after a rehearsal.

## Configuration

| Variable                      | Meaning                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------- |
| `PLATFORM_WEB_ORIGIN`         | Exact admin origin, `https://admin.trynook.in`. Unset: every platform route 404 |
| `PLATFORM_MFA_KEY`            | 32 random bytes, base64. Generate and store it yourself; never commit it        |
| `PLATFORM_MANAGEMENT_ENABLED` | Leave unset (off) for V2.5a                                                     |

## Browser and transport security

- API: `helmet` headers on every response, `Cache-Control: no-store` on platform responses, CORS for the exact admin
  origin only and only on `/api/v1/platform/*`; the staff and resident origins cannot call platform routes and the admin
  origin cannot call anything else. Cookies: `HttpOnly`, `SameSite=Strict`, host-only, path `/api/v1/platform`, `Secure`
  in production.
- Admin app (`apps/platform/vercel.json`): `default-src 'none'`, scripts and styles from self only (so no inline styles),
  `connect-src https://api.trynook.in`, `frame-ancestors 'none'`, HSTS, `nosniff`, `no-referrer`, `noindex`. A test pins
  these.

## Release (not yet performed)

Needs owner approval for each step. No migration, no new table, no grant change, no change to backups.

1. Merge; run CI.
2. Deploy the API from the merged commit with `release.mjs api <sha> --confirm`. The platform stays off: with the two
   variables unset, every platform route answers 404.
3. Create the Vercel project `nook-platform`, add its id to the release settings as `vercelProjectIds.platform`, and
   deploy with `release.mjs platform <sha> --confirm`. Attach `admin.trynook.in` to that project. Do not use or change
   any other Vercel project.
4. On `nook-api` set `PLATFORM_MFA_KEY` (keep an off-server copy) and `PLATFORM_WEB_ORIGIN=https://admin.trynook.in`.
   Leave `PLATFORM_MANAGEMENT_ENABLED` unset.
5. Create two administrators with `scripts/ops/platform-admin.ts` (the second is the sealed emergency account), as in
   `SUPERADMIN_PHASE1.md`.
6. Smoke test: sign in, enrol MFA, open each page, check the counts against the dashboard, confirm `/platform/hostels`
   answers 404, sign out.

**Rollback:** unset `PLATFORM_WEB_ORIGIN` (every platform route answers 404) and detach the domain. There is nothing to
undo in the database.
