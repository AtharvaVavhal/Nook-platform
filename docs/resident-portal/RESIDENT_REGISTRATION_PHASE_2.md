# Resident self-registration, Phase 2

## Scope approval

Approved by the repository owner on 3 December 2026: no extra hostel code; no documents, photo or logo; owner and
authorised warden (property manager) approve; adults only for the pilot; the opening outstanding balance goes into the
existing finance records without duplicate charges; configurable daily code limit with per-number cooldown and
per-address limits; pending applicants count toward no bed or bill; registration is switched on or off separately.
It does not authorize a commit, migration run or deployment.

## How it works

- The hostel QR opens the portal. If the hostel has registration switched on, the sign-in page offers "New here? Register".
- A phone number is proven by a WhatsApp code. An existing portal user is signed in; a resident already in the records
  waits for access; a new person fills in a form that is saved step by step.
- Applications live in their own tables. Nothing reaches residents, beds or billing before approval.
- Approval creates resident, booking, admission and (if the joining date has arrived) check-in through the existing
  services, sets the required deposit, records the opening balance and gives portal access. An interrupted approval
  continues from what already exists when approved again.
- Opening balance: one ordinary issued invoice with no booking, dated the month before the stay starts. It covers only
  dues from before the stay recorded in Nook. Months from the joining month onward are billed by normal invoicing, so
  they must not be included in it.
- Limits: per hostel, a daily number of codes to numbers it has never seen (default 30, set by management); 30 seconds
  between codes and 5 an hour per number; 20 requests an hour per network address; 5 attempts per code.

## Open

- Registration is off for every hostel until management switches it on.
- Retention of rejected and abandoned applications is not automated.

## Hostel rules (approved 3 December 2026)

1. You must be 18 or older.
2. Give true details and tell the hostel when your phone number, address or guardian contact changes.
3. Registering does not reserve a room. Your stay starts only after the hostel approves it.
4. Rent, deposit and due dates are what the hostel confirms to you when it approves your stay.
5. Follow the hostel timings, visitor and safety rules explained to you at joining.
6. Look after hostel property. Damage may be charged to you.
7. Tell the hostel in advance before you leave.

## Privacy notice (approved 3 December 2026)

The hostel collects these details to review your application, manage your stay and billing, and contact you or your guardian when needed.

We collect your name, phone number, email, date of birth, address, guardian and emergency contacts, and study or work details. No documents or photographs are uploaded.

Only the hostel owner and authorised staff can see them. Nook stores them for the hostel. Verification codes are sent through a WhatsApp messaging provider.

Your details are not sold or used for advertising.

To see, correct or delete your details, ask the hostel. Records the hostel must keep, such as payments, may be retained.

These texts are not legal advice. To change them, edit `apps/resident/src/features/registration/content.ts` and bump
`RULES_VERSION` there and in `apps/api/src/registration/registration.rules.ts`.

## Deploy order (needs separate approval)

Backup, run the migration, run `docs/production/deploy-kit/grants.sql` and verify privileges on the four new tables,
deploy the API, then both web apps. Registration stays off until switched on in the staff app.
