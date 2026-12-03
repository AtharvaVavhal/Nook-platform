# Hostel QR, Phase 1

## Scope approval

Approved by the repository owner on 3 December 2026 ("Build Phase 1. I approve the proposed architecture and minimum
changes"). It covers a permanent public identifier per hostel, one public name lookup, the hostel name on resident
sign-in and a staff page that shows and downloads the QR. It does not cover self-registration, and it does not authorize
a commit, migration run or deployment.

## How it works

- `organizations.public_id`: 12 random hex characters, unique, filled by a database default (existing rows are filled by
  the migration), and protected against change by a trigger.
- QR link: `https://resident.trynook.in/?hostel=<public_id>`. Both parts are permanent once a poster is printed.
- `GET /api/v1/resident-auth/hostels/:publicId` returns the name of an active hostel and nothing else, limited to 60
  requests a minute per address. The link grants no sign-in or registration right.
- Staff receive only their own hostel's identifier, in `GET /api/v1/auth/me`.

## Open

- Status and destination of any previously printed QR posters.
