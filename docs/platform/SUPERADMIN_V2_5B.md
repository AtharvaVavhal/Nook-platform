# Super Admin V2.5b: customer management

V2.5b adds the missing pieces of customer management to the platform console. It reuses the Phase 2 hostel and account
code (create, edit, owner accounts, activate, suspend, reactivate, access reset). It ships together with V2.5a and stays
behind `PLATFORM_MANAGEMENT_ENABLED` (off unless exactly `true`). There is no migration, no new table and no new grant.

## Scope approval

Approved by the repository owner on 2026-12-10 ("Approved all three recommendations. Start V2.5b development").
Local implementation only: nothing is deployed, no administrator or customer is created in production, and no
production variable or secret is touched. Subscriptions and billing are V2.6.

## What was added

| Need                | How                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| New-customer wizard | `#/hostels/new`, then `#/hostels/<id>/setup`. Four steps: details, people, property, review and activate.        |
| Manager accounts    | `POST /platform/hostels/:id/managers`. The role is fixed by the route, never read from the request.              |
| Minimal property    | `POST /platform/hostels/:id/properties` (code and name). The owner adds floors, rooms and beds in the staff app. |
| Readiness checklist | `GET /platform/hostels/:id` now reports `propertyAdded` and each account's invitation status.                    |
| Invitation status   | `PENDING` (with expiry), `EXPIRED` (ran out or already used), `ACCEPTED`, `DISABLED`.                            |
| History             | `GET /platform/hostels/:id/history`: this hostel's `platform.*` audit events, allow-listed fields only.          |
| Explicit activation | `POST .../activate` needs `confirmName` equal to the hostel name.                                                |

Already present and reused unchanged: create and edit a hostel, owner accounts, suspend and reactivate (reason, kind,
typed confirmation), access reset, disable and enable, end sessions. Every change needs an MFA step-up in the last 5
minutes and is written with its audit row in one transaction.

## Behaviour worth knowing

- **Resumable.** Each wizard step is saved on the server as it is done. Opening the setup address again starts at the
  first unfinished step. A second "create" with the same hostel name, owner e-mail or property code is refused.
- **Invitations.** A temporary password works once, within 24 hours, and the person then chooses their own. It is held in
  browser memory only, shown once, never written to browser storage, an audit row or a log. Resetting access replaces the
  hash, so the earlier password stops working immediately. Nothing is sent by e-mail.
- **No circular dependency.** An owner or manager can sign in while the hostel is still onboarding (only suspension blocks
  sign-in), so access can be checked before activation. The checklist shows it but does not block activation.
- **Manager scope.** A manager belongs to the whole hostel and works across all its properties, but does not receive
  owner-only actions. Those stay enforced in the staff API services, unchanged: authorising billing, changing rent,
  approving agreement wording, managing resident portal accounts, waiving notice periods and approving corrections with
  financial impact. A test signs in a manager created through the platform route and checks it is refused. Property-specific
  access is not available. The console states this wherever a manager is created.
- **No deletion.** No route deletes a hostel, account, property or resident data. A test fails if a platform route uses
  any verb other than GET and POST.
- **Suspension is per hostel.** It ends sessions of that hostel only; a test suspends one of three hostels and checks the
  others keep working.

## Not in this release

Subscriptions, plans and billing (V2.6); e-mail invitations; per-property manager access; deleting a customer.
