# Operational onboarding before financial setup

## Authorization

The repository owner explicitly approved this focused local implementation on 5 December 2026: open-ended bookings,
pending finance, invoice gates, the original 29-column Nalanda importer, portal access and subsequent same-record
financial setup. Deployment and production imports require successful release gates and separate owner approval.
No payment integration, KYC, agreements, automated welcome messages or mobile applications are included.

## State and accounting

`endDate: null` means no contractual departure date. Notice submission does not change occupancy. The actual checkout
record closes physical occupancy and releases an open-ended reservation. Existing finite contracts keep their period rules.
Existing configured bookings retain `financialSetupPending: false` and an unrestricted legacy billing window.
New operational bookings use `financialSetupPending: true`, `monthlyPrice: null` and `billingFromMonth: null`.
Unknown amounts are never zero. Deposit setup is not fabricated. Historical arrears remain unresolved until verified.
The pending flag and first authorized billing month are enforced in monthly selection, manual drafts, issuance and a
database trigger. A resident's pending stay also blocks creating/issuing legacy invoices without a booking link.

## Original importer

The original Nalanda client is maintained at `scripts/ops/onboard-existing-residents.mjs`; its CSV keeps all 29 headers.
Use `validate`, `plan` and `apply` with `--operational-only` for identity, booking, admission, historical check-in and active
portal provisioning. All financial input cells must be blank in this mode. Preserve the unchanged private 30-resident CSV.
The existing pilot/remaining approvals, OWNER/organization binding, exact plan confirmation and private retry journal apply.
No OTP or welcome message is sent by the importer. Resident sign-in continues through the existing Renflair OTP adapter.

Later use the same journal and references with a completed 29-column CSV and `--financial-update --billing-from-month YYYY-MM
--authorize-billing`. Run a new read-only plan and approve its exact ID before applying. The financial stage uses the existing
resident/booking/admission/check-in/account IDs; it never creates replacement admissions. It verifies immutable operational
identity and pins the financial payload separately. Partial and lost-response retries retain deposit opening idempotency.
Positive outstanding rent needs `--acknowledge-external-rent`, an accurate `rent_balance_as_of`, and the reconciled external
ledger reference in `notes`. It is explicitly stored as external reconciliation evidence; no synthetic invoice is created.

The OWNER-only `PUT /bookings/:id/financial-setup` is the final activation transaction. It checks the verified deposit ledger,
positive agreed rent, explicit authorization and verified historical arrears. Its first billing month must be current/future.
Exact retries return the existing setup; changed completed terms require the existing correction workflow. Original joining
dates stay unchanged. No historical invoice generation is authorized by financial activation.

## Local verification and release

Run the operational rules, original importer tests and `operational-onboarding.integration.test.ts` using the repository's
dedicated disposable PostgreSQL guard. Regress booking/check-in/finance/deposit/notice/OTP and both portals. Integration tests
must use the mock transport; never send codes to real residents during local verification. All migrations are additive to
history; existing applied migrations must stay byte-for-byte unchanged. Do not deploy or import until separate approval.

New finance-pending or open-ended stays are explicitly refused by the existing finite-term transfer execution until reviewed; no rent or interval is fabricated. Existing configured finite-term transfers retain their behaviour.
