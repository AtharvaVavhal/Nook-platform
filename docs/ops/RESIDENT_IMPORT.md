# Importing existing residents

For the release `40ee0d8` onboarding workflow, including supported opening security deposits,
use [Existing-resident onboarding](EXISTING_RESIDENT_ONBOARDING.md) and
`scripts/ops/onboard-existing-residents.mjs`. The instructions below describe the older importer,
which intentionally leaves both deposits and rent balances outside Nook.

Tool: `scripts/ops/import-residents.ts`. Template: `resident-import-template.csv`.
It uses the ordinary API as the OWNER and never writes to the database directly.

## Before importing

1. Properties, floors, rooms and beds already exist in Nook.
2. A tested backup exists.
3. One person owns the CSV; it holds personal data. Keep it and the output directory private, and delete them when done.

## Columns

Required: `first_name`, `last_name`, `phone` (Indian mobile), `property_code`, `room`, `bed` (labels as in Nook),
`monthly_rent`, `admission_date`, `booking_end_date`, `opening_balance` (write `0` if nothing is owed).
Optional: `external_ref`, `email`, `gender`, `date_of_birth`, `emergency_contact_name`, `emergency_contact_phone`,
`check_in_date` (defaults to admission date), `deposit_held`, `notes`.

Dates are `YYYY-MM-DD`. Amounts have no commas or symbols. `booking_end_date` is exclusive and must be in the future.
Rows are residents who have already moved in. At most 500 rows.

## What is not imported

`opening_balance` and `deposit_held` are checked, totalled and listed per resident in `balances-outside-nook.csv` only. This older importer has no opening-balance support, so nothing is
invoiced, paid or recorded for them by this older tool. The current API supports opening security deposits,
but still has no dedicated opening-rent-balance operation; see the current workflow above.
Do not generate invoices for months already settled outside Nook.

## Steps

```sh
export NOOK_IMPORT_EMAIL=owner@example.com
read -rs NOOK_IMPORT_PASSWORD && export NOOK_IMPORT_PASSWORD
node --import tsx scripts/ops/import-residents.ts --file residents.csv \
  --api https://api.example/api/v1 --origin https://app.example --out ~/private/import
```

1. This is a dry run. Fix everything in `errors.csv`; read `warnings.csv` and `preview.csv`.
2. Check the totals against the hostel's record.
3. Repeat with `--commit --confirm-plan=<plan>`, adding `--accept-balances-outside-nook` if there are balances or deposits.
4. Keep `summary-<plan>.json`. Spot-check rooms and residents in the staff portal.

Only one person imports, from one computer. A second run on the same computer is refused; a run on another computer
cannot be detected.

## If it stops part-way

Run the same command again with the **same file and `--out` directory**: the journal resumes and repeats nothing.
Do not edit the file before resuming: that changes the plan and the journal is no longer used.
If the process died between a write and its journal line, the next run reports that resident as existing. Inspect it in
the portal; do not delete journal lines to force it.

There is no bulk undo.
