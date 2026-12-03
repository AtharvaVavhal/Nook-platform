# Accounts and backups: operator runbook

No secrets belong in this file. Replace `<...>` when running; never paste a password into chat, a ticket or a commit.

## Backups

**Take and prove a backup** (weekly, and before any deployment or data change). Do not enter data while it runs.

    BACKUP_RECIPIENT=<age public key> AGE_IDENTITY=<path to private key> PROJECT_ID=<railway project id> RAILWAY_DIR=<folder linked to the project> \
      scripts/ops/pull-backup.sh

Success ends with `OK:` and a line in `~/nook-backups/verified.log`. A failed run leaves `*.UNVERIFIED`: do not rely on it.
Afterwards copy the `.age` file off the machine. Keep the private key somewhere else (password manager).

**Scheduled backup:** the `nook-backup` service log must show `Backup published` each day. After every migration, set
`BACKUP_EXPECTED_MIGRATIONS_SHA256` to the new value, or every scheduled backup fails.

**Restoring into production** replaces data and is not covered here. Stop and get explicit owner approval.

## Accounts

The scripts print a temporary password **once**; give it to the person directly. They must change it at first sign-in.
It does **not** yet expire by time (planned with Superadmin Phase 1): confirm they have signed in the same day, and
reset it again if not.

Run inside the API service, so the database stays private. `--confirm-target` must repeat `host:port/database`; run once
without it and the script prints the value and stops without connecting.

    railway ssh -s nook-api -e production
    cd /app && export MIGRATOR_DATABASE_URL="$DATABASE_URL"

| Task                     | Command                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| New hostel and owner     | `node --import tsx scripts/ops/provision-user.ts --confirm-target <t> --email <e> --name "<n>" --role OWNER --create-org "<hostel>"` |
| Add a person to a hostel | same with `--org-id <uuid>` and the role (`OWNER` or `PROPERTY_MANAGER`)                                                             |
| Forgotten password       | `node --import tsx scripts/ops/reset-password.ts --confirm-target <t> --email <e>`                                                   |
| Remove access            | `node --import tsx scripts/ops/revoke-access.ts --confirm-target <t> --email <e>`                                                    |

`PROPERTY_MANAGER` can do almost everything an owner can. Reset clears sign-in lockouts for all accounts.

**Rehearsal status:** the scripts' integration tests pass locally with real PostgreSQL. The in-container route above has
**not** been run against production: it needs Railway CLI 4.43 or later (and may need an SSH key registered with
Railway). Treat it as unproven until that check passes.

**Not available yet:** suspending a hostel or disabling a user entirely (Superadmin Phase 2). Do not improvise with SQL.

## Rooms

Rooms are renamed or archived in the owner app: Properties, the property, Manage rooms, **Edit**. Archiving is refused
while a bed is occupied, booked or has an admission in progress. Nothing is permanently deleted.
