# Existing-resident onboarding — release 40ee0d8

Client: `scripts/ops/onboard-existing-residents.mjs` (Node.js 24.22.1 or later; no packages or deployment required).
Input: `docs/ops/existing-resident-onboarding-template.csv`. Column guide: `existing-resident-onboarding-columns.csv`.

The approved existing Nalanda inventory is **2 properties, 9 floors, 39 rooms and 131 in-service beds** (owner-supplied counts). The client reads and verifies it through the authenticated API and never creates or changes inventory. Copy actual property codes, labels and IDs from the inventory export.

No real resident was imported during preparation. Approve one resident’s identity, bed, dates, agreed rent and opening amounts before the pilot. Review the successful pilot before approving the remaining residents.

## Existing endpoints

All paths are relative to `https://api.trynook.in/api/v1`. An active OWNER session, the portal `Origin`, session cookie and `X-CSRF-Token` are used. Tenant identity always comes from the session.

| Operation                          | Supported endpoint                                                         | Fields and limits                                                                                                                                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Properties                         | `GET /properties`                                                          | Existing property IDs/codes.                                                                                                                                                                                        |
| Floors                             | `GET /properties/:propertyId/floors`                                       | Existing floor IDs/labels.                                                                                                                                                                                          |
| Rooms                              | `GET /properties/:propertyId/rooms`                                        | Optional `floorId`; array response.                                                                                                                                                                                 |
| Beds                               | `GET /rooms/:roomId/beds`                                                  | Existing IDs/labels, archive and operational status.                                                                                                                                                                |
| Availability                       | `GET /bookings/beds/available?startDate=...&endDate=...`                   | Full booking period and physical occupancy; end is exclusive.                                                                                                                                                       |
| Resident creation                  | `POST /residents`                                                          | `firstName`, `lastName`, `phone`; optional email, gender, birth date, emergency contacts. No arbitrary resident ID or external-reference field.                                                                     |
| Bed assignment and individual rent | `POST /bookings`                                                           | `residentId`, `bedId`, historical `startDate`, future exclusive `endDate`, **`monthlyPrice`** as a positive decimal string, notes. Does not alter bed price.                                                        |
| Admission                          | `POST /admissions`                                                         | `bookingId`, historical `admissionDate`, matching property/room IDs, notes. Creates `PENDING`; booking determines the resident and bed.                                                                             |
| Admission approval                 | `PUT /admissions/:id`                                                      | `{ "status": "ADMITTED" }`. Do not send an admission-date edit: that requires the existing correction workflow.                                                                                                     |
| Check-in                           | `POST /check-ins`                                                          | `admissionId`, historical `checkInAt`, notes. Requires an admitted admission, confirmed booking and usable unoccupied bed.                                                                                          |
| Deposit requirement                | `PUT /bookings/:bookingId/deposit`                                         | `{ "requiredAmount": "10000.00" }`; records no money received.                                                                                                                                                      |
| Opening security deposit           | `POST /deposits/:depositId/opening-balance`                                | Stable `Idempotency-Key`; `collectedAmount`, `deductedAmount`, `refundedAmount`, `heldBalance`, `effectiveDate`; optional `collectionDate`, reason/reference/notes. OWNER only, no effective money already present. |
| Verify individual records          | `GET /residents/:id`, `/bookings/:id`, `/admissions/:id`, `/check-ins/:id` | Identity, historical dates, rent and physical occupancy.                                                                                                                                                            |
| Verify deposit ledger              | `GET /bookings/:bookingId/deposit`                                         | Required amount, effective totals, held balance and `ledgerConsistent`.                                                                                                                                             |
| Read outstanding rent              | `GET /finance/outstanding`                                                 | Reads balances already represented by Nook invoices.                                                                                                                                                                |
| Import opening rent arrears        | **No dedicated supported operation**                                       | Report externally. Never replace an opening balance with a fabricated invoice, payment, adjustment or cash collection.                                                                                              |

Contract sources at `40ee0d8`: inventory and resident controllers/fields; `booking.input.ts`; admission input/service; check-in DTO/service; deposit controller/service/rules; finance controller in `apps/api/src`.

The older `import-residents.ts` intentionally omits opening deposits and remains unchanged. Use this client for the current release.

## CSV rules

Keep headers unchanged. Each filled row represents one currently staying resident in one existing bed. Inventory export generates one ready-to-fill CSV per property, with one row per available bed. Only property code, floor, room, bed and bed ID are prefilled. All resident, date and financial inputs are blank. Keep filled CSVs, credentials and generated output private and outside Git.

Rows containing only these five inventory fields are skipped. A completely blank template validates successfully with zero residents; it is not an admission plan. Entering any resident, reference, date, note or financial value requires all mandatory fields. Enter `0` for verified zero balances; never use blank to mean zero.

- `external_ref`: permanent hostel reference, for example `NAL-0001`; unique and immutable across retries. Adding rows or reordering a CSV is supported, but editing an already-started reference is refused.
- `property_code`, `room`, `bed`: exact inventory labels. Optional `floor` and `bed_id` must match that same bed. Include the bed UUID for the pilot when available.
- `monthly_rent`: individually agreed positive rent. All amounts use decimal digits without currency symbols or commas, with at most two decimal places. Zero balances must explicitly contain `0`. The client uses integer paise and sends decimal strings.
- `joining_date`: historical booking start and admission date, `YYYY-MM-DD`. Blank `check_in_date` means the same date; supply it if the actual move-in was later. Timestamps are sent as midnight **Asia/Kolkata (`+05:30`)**. Neither date may be in the future. `booking_end_date` must be a genuinely agreed future exclusive end date.
- Deposit amounts are explicit: required, collected to date, deducted to date, refunded to date and currently held. **Held = collected − deducted − refunded**, collected ≤ required. A reason of 3–500 characters is required for nonzero deductions/refunds. A nonzero opening deposit requires a past/current `deposit_effective_date`; an unknown original `deposit_collection_date` stays blank. Opening records have no invented payment method. An all-zero opening only configures the requirement; no zero ledger entry is created.
- `outstanding_rent` is reported in `unsupported-rent-balances.csv`, with a required `rent_balance_as_of` for positive amounts. It is never written to Nook. Applying such a row requires explicit `--acknowledge-external-rent` after the external-ledger treatment is approved.
- Optional names, contact data and dates map only to allow-listed resident DTO fields. Import markers are placed in supported booking/admission/check-in notes, not invented resident fields.

Examples of individual amounts, not approved residents: A has rent `6500.50`, deposit required `10000`, collected `9000`, deducted `500`, refunded `500`, held `8000`; B has rent `7250`, required/collected/held `12000`, deducted/refunded `0`.

In Excel, use **Data → From Text/CSV**, keeping references, phones, labels, UUIDs and dates as text. Save UTF-8 CSV. No formulas are needed; report cells that could execute spreadsheet formulas are escaped.

## Authenticate and export existing inventory

Application-owner authentication is separate from Railway/Vercel CLI authentication. Use the current owner login or an existing owner API session, with any temporary password already changed. Do not reset owner credentials as part of this import.

A private mode-600 session JSON file has this shape (supply it through your secure workflow):

```json
{
  "api": "https://api.trynook.in/api/v1",
  "origin": "https://app.trynook.in",
  "cookie": "nook_session=<existing owner session>"
}
```

The client verifies `/auth/me` and obtains the CSRF token/cookie from `/auth/csrf`. It does not sign out a supplied browser session. Alternatively, securely set `NOOK_IMPORT_EMAIL` and `NOOK_IMPORT_PASSWORD` in the environment; the client signs out a session it creates. Passwords/cookies never belong in command arguments, CSVs or Git.

```sh
node scripts/ops/onboard-existing-residents.mjs inventory \
  --session-file /secure/nalanda-owner-session.json \
  --organization-id 33826468-8135-435e-b5dc-d8beed2c67f4 \
  --out /private/nalanda-onboarding
```

Review `inventory-beds.csv` for actual property/floor/room/bed labels, IDs, operational status and dated availability. Counts must be `2/9/39/131`. A mismatch stops the client; it never recreates inventory. All beds returned by the room-bed API are included in the complete export; only active, available beds go into resident templates. Availability covers the export day through the next day, with an exclusive end, in Asia/Kolkata. The plan checks each entered resident's full historical-to-future booking period again.

Property files are named `residents-<property-code>-<property-ID-prefix>.csv`. `inventory.json` records the authenticated organization, counts, property filenames and snapshot timestamp. A repeated inventory export refuses to overwrite existing property CSVs; refresh into a fresh private directory. `fictional-example.csv` contains example amounts and deliberately invalid resident references and mobile placeholders, so it cannot be imported accidentally.

Pass `--organization-id 33826468-8135-435e-b5dc-d8beed2c67f4` on every Nalanda network command. A mismatch stops before inventory or resident requests. Another approved deployment can explicitly supply its organization and `--expected-inventory properties,floors,rooms,active-beds`.

## Validate and review a dry run

Offline validation sends no requests:

```sh
node scripts/ops/onboard-existing-residents.mjs validate --file /private/residents.csv
```

Generate the authenticated read-only plan:

```sh
node scripts/ops/onboard-existing-residents.mjs plan \
  --file /private/residents.csv --session-file /secure/nalanda-owner-session.json \
  --organization-id 33826468-8135-435e-b5dc-d8beed2c67f4 \
  --out /private/nalanda-onboarding
```

Review `preview.csv`, `problems.csv`, `warnings.csv`, `unsupported-rent-balances.csv` and `plan-<ID>.json`. The plan binds the API, portal origin, organization, owner, canonical row contents and resolved bed IDs. Dry run creates no resident, booking, admission, check-in, deposit or invoice. Login/logout, if used, only manages the importer’s own session.

## One approved pilot first

Only after the owner approves one specific row:

```sh
node scripts/ops/onboard-existing-residents.mjs apply \
  --file /private/residents.csv --session-file /secure/nalanda-owner-session.json \
  --organization-id 33826468-8135-435e-b5dc-d8beed2c67f4 \
  --out /private/nalanda-onboarding --confirm-plan <reviewed-ID> --pilot NAL-0001
```

If that row has rent arrears, append `--acknowledge-external-rent` only after approving that the balance remains external.

The sequence is resident → booking → pending admission → approval → historical check-in → deposit requirement → idempotent opening deposit → readback. The client stops on the first failure and preserves the stage. It never deletes/cancels earlier successful records as an automatic undo.

Inspect the pilot in the owner portal: identity, property/room/bed, agreed rent, joining/admission/check-in dates, active occupancy and deposit ledger. Opening rent must not have become invoices, and opening deposit must not have become a new ordinary collection.

After the pilot is visibly correct and explicitly approved, review a fresh plan and run:

```sh
node scripts/ops/onboard-existing-residents.mjs apply \
  --file /private/residents.csv --session-file /secure/nalanda-owner-session.json \
  --organization-id 33826468-8135-435e-b5dc-d8beed2c67f4 \
  --out /private/nalanda-onboarding --confirm-plan <reviewed-ID> \
  --remaining --approve-pilot NAL-0001
```

The pilot is skipped. Remaining residents are refused unless this same journal contains the completed pilot and the invocation explicitly approves its reference.

## Retry handling and boundaries

- Preserve the same `--out` directory, API, organization, owner and immutable references. Keep `journal.json` and `result-<ID>.json`.
- A private atomic, fsynced journal saves intent **before every write**, then saves returned resource IDs before the next step. A per-API local lock prevents simultaneous runs on this machine.
- Resident/booking/admission/check-in POSTs have no general server idempotency facility. After a lost response, authenticated readback must find exactly one record matching the saved intent, identity, dates, price and marker where supported. **No match or multiple matches means stop, never blind POST replay.** Investigate through API reads; do not delete journal lines to force another admission.
- Approval and deposit configuration converge to the already-read desired state. Opening-deposit retries use the same key and identical body under the same owner; the API returns the original transaction. Changed CSV values or a different owner are refused.
- Bed availability is checked at plan time and immediately before booking. Server organization/bed locks and overlap/occupancy checks remain authoritative. An admission is unique per booking.
- Use one operator/machine/output directory. There is no global import lock or resident-create idempotency endpoint, and another client on another machine cannot be excluded by this script. Existing/ambiguous resident identities stop for review.
- The client’s mutation allow-list excludes inventory creation, invoice generation/issue, payments, adjustments and ordinary deposit collections. Running billing against historical periods is a separate operation: review settled periods and the cutover before doing it.

Use the same private `--out` journal directory for both property files and all retries. Choose one pilot across the entire organization. After that pilot has been verified, run a separate reviewed plan for each property file and use `--remaining --approve-pilot <reference>` with the same journal. Do not run concurrent imports.

KYC verification, agreements, Hostel Designer layouts and payment gateway integration are deferred. Resident portal access follows admission and financial verification through registered mobile numbers and OTP. This client does not send SMS/WhatsApp messages, request OTPs or provision portal access.

## Verification

```sh
node --test scripts/ops/existing-resident-onboarding.test.mjs
```

Regression tests use synthetic API fixtures, not production residents or direct PostgreSQL inserts. They cover distinct rents/deposits, historical dates, duplicates, occupied beds, dry run, approval gates, lost responses, durable intent, opening idempotency, external rent reporting and forbidden endpoints. Production read-only validation needs a current owner API session; the first approved pilot is the production write acceptance step.
