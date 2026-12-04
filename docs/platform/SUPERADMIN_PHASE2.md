# Superadmin Phase 2: hostels and accounts

## Scope approval

Approved by the repository owner on 2026-12-04, after Phase 1 was merged. Subscriptions and overview figures are not in
this phase. There is no impersonation.

## What an administrator can do

| Area     | Actions                                                                                                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Hostels  | List, search, filter by status; details with room, bed and active-resident counts and onboarding progress; create (optionally with the owner, in one transaction); edit name, contact, city, bed capacity; add an owner; activate; suspend; reactivate |
| Accounts | List owners and managers; new temporary password; disable; reactivate; end sessions                                                                                                                                                                    |

Every change needs a second factor confirmed in the last five minutes and writes one audit row in the same transaction.
Hostel names are unique ignoring case and spacing; e-mails are unique. The role of a created account is always Owner.
Only counts leave the API about residents: no names, phones, documents or amounts.

## Hostel states

- **Onboarding** (created here): the owner can sign in and set up rooms. Registration and automatic rent invoices are
  off until activation, which needs an active owner. Existing hostels are already active.
- **Active**.
- **Suspended** (commercial or security, with a reason; the hostel name must be typed):

| Who or what             | While suspended                                                                               |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| Owners and managers     | Existing sessions revoked; sign-in refused with an explanation, only after a correct password |
| Residents               | Can sign in and read; every other resident request is refused; a banner explains              |
| Registration            | No new codes to unknown numbers, no new applications, no edits or submissions                 |
| Automatic rent invoices | Skipped                                                                                       |
| Data                    | Nothing deleted or changed                                                                    |

- **Reactivation** restores sign-in. Sessions are not revived. Automatic invoicing restarts from the **current month**
  and never covers an earlier one, so missed months are not billed by surprise. An owner can still create an earlier
  month's invoice by hand. Existing invoices are not duplicated (generation is already idempotent).
- **Disabled** is the older state: everyone, residents included, is blocked. Nothing in the product sets it.

Today the two suspension kinds behave the same; the kind is recorded and shown.

## Changes

- Migration `20261207090000_platform_hostel_management`: ten columns on `organizations`. No new table or grant.
- Routes under `/api/v1/platform`: `hostels` (list, detail, create, `profile`, `activate`, `suspend`, `reactivate`,
  `owners`) and `accounts` (list, `reset-access`, `disable`, `enable`, `revoke-sessions`).
- Resident `me` responses gain `serviceRestricted` only while suspended. Owner sign-in can answer `HOSTEL_SUSPENDED`.

## Known limitations

- An account that belongs to more than one hostel is reset or disabled everywhere.
- An administrator can disable a hostel's last owner; add or reset an owner to recover.
- Managers cannot be created here; use `provision-user.ts`.
- Lists stop at 200 rows; search to narrow them.
- No history screen per hostel; see Audit Logs.

## Release

Same coordinated steps and rollback as `SUPERADMIN_PHASE1.md` (migration, rebuilt backup service, new migration
fingerprint, automatic-backup retrieval and restore, smoke tests). Added smoke test: create a synthetic hostel on a
trial copy, suspend and reactivate it. **Rolling the API back while a hostel is suspended lets that hostel in again**,
because the older code ignores the new columns.
