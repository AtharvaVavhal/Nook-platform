# Digital resident agreements (V2.4)

## Scope approval

Approved by the repository owner on 2026-12-09 for local development. No production migration, deployment, merge or
production agreement is authorized by this approval; each needs its own.

## What it is, and what it is not

A resident reads the agreement in the resident portal and accepts it while signed in with their own one-time-code login,
by typing their full name and ticking a confirmation. This is a **digital acknowledgement**. It is not an Aadhaar eSign
and not a digital signature certificate, and the PDF says so. Whether it is enforceable for a given hostel (stamp duty,
registration, wording) is a legal question for the hostel and its lawyer.

Out of scope: Aadhaar eSign, drawn signatures, WhatsApp sending, government ID uploads, bulk issuing, guardian acceptance
for minors (blocked until a guardian workflow is approved; existing photo consent is not agreement acceptance).

## Rules

- Two tables: `agreement_templates` and `resident_agreements`.
- Wording is owner-only: draft, edit, approve. An approved version is immutable by trigger. At most one draft and one
  approved version per organization. The first draft can be seeded from the existing hostel rules; the seed is a starting
  point, not a legally approved agreement.
- Each organization has its own clauses. Clauses are plain text. Resident, room, dates, rent, deposit and notice period
  are filled in automatically from the booking and frozen into `terms` at issue.
- Issuing is blocked when financial setup is pending, rent is missing or zero, no deposit record exists, the booking is
  not confirmed, or the resident is under 18 or has no date of birth. An unknown amount is never turned into zero. A
  deposit explicitly recorded as 0 is allowed. A database trigger repeats these checks.
- Issuing is idempotent: the same terms and wording return the agreement already issued. Replacing a current agreement
  needs its id and creates a new version; the old one becomes SUPERSEDED and stays readable.
- Accepted agreements are never edited. Frozen content and acceptance evidence are guarded by trigger. Only a not yet
  accepted agreement can be withdrawn.
- Rent revisions never invalidate an agreement. The tracker and the stay page show "may need review" when the current
  rent, scheduled rent or deposit differs from the frozen terms, or the wording has been replaced.
- Evidence recorded at acceptance: the signed-in resident account, the typed name (must match the frozen resident name,
  ignoring case and spacing), the time, the agreement and wording version and the sha256 of the PDF. No IP address and no
  browser fingerprint are collected.
- Retention is stored on the wording (`retention_months`, empty until a policy is approved). Nothing deletes an issued or
  accepted agreement automatically.

## Storage

PDFs are stored once, at issue, under `agreements/{organization}/{agreement}.pdf` with content type `application/pdf`, in
the existing private bucket. There are no public URLs: staff and the owning resident download through authenticated API
routes, and the bytes are checked against the recorded sha256 before they are returned.

Photograph cleanup only lists `residents/` and cannot see `agreements/`. The encrypted storage backup includes both
prefixes, and `photo-backup verify` compares every `resident_agreements` row's recorded hash with the restored object.

## Production release (each step needs authorization)

None of this has been done.

1. Fresh backup and restore verification; production row counts.
2. Migration, `grants.sql`, then `verify_privileges.sql` (no rows). New tables get SELECT, INSERT, UPDATE for the
   application role and SELECT for the backup role.
3. Confirm existing rows are unchanged and no agreement exists.
4. Redeploy the backup job (it carries its own `verify_privileges.sql`) and update the migration guard
   `BACKUP_EXPECTED_MIGRATIONS_SHA256`. Redeploy the photograph backup job so it covers `agreements/`.
5. Confirm a backup, and a restore of a post-migration backup.
6. API, staff portal, resident portal.
7. Only then, with separate approval, issue one agreement to one consenting adult resident.

## Rollback limits

Before the first agreement, the API and portals can be rolled back. The migration has no down script.
