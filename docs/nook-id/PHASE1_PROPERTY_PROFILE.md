# Nook ID Phase 1: property profile

A property gains an address and an official contact number, which a hostel ID card will print in a later phase.
This change issues no credential, card, QR code or verification, and no screen uses it yet.

## Schema (migration `20261228090000_property_profiles`, additive)

One new table, `property_profiles`. No existing table, column, constraint, index or row changes.

| Column               | Type        | Null | Rule                                   |
| -------------------- | ----------- | ---- | -------------------------------------- |
| `property_id`        | uuid        | no   | primary key with `organization_id`     |
| `organization_id`    | uuid        | no   | primary key with `property_id`         |
| `display_name`       | text        | yes  | 1 to 100 characters                    |
| `address_line1`      | text        | no   | 5 to 120 characters                    |
| `address_line2`      | text        | yes  | 1 to 120 characters                    |
| `city`, `state`      | text        | no   | 2 to 60 characters                     |
| `pin_code`           | text        | no   | six digits, not starting with 0        |
| `contact_phone`      | text        | no   | 8 to 15 digits, optional leading `+`   |
| `logo_object_key`    | text        | yes  | reserved; nothing writes or returns it |
| `created_at`         | timestamptz | no   | default now                            |
| `updated_at`         | timestamptz | no   | default now; set on every change       |
| `updated_by_user_id` | uuid        | no   | references `users`                     |

Foreign keys (all `RESTRICT`): `(property_id, organization_id)` to `properties (id, organization_id)`, `organization_id`
to `organizations`, `updated_by_user_id` to `users`. A profile can therefore never belong to another organisation's
property, and there is at most one per property.

A row exists only when the required fields are complete. A property without a row behaves exactly as before.

## API

Base path `/api/v1`. Both routes need a staff session. The organisation comes from the session only.

`GET /properties/:propertyId/profile`

```json
{
  "data": {
    "propertyId": "uuid",
    "propertyName": "Example",
    "complete": false,
    "profile": null
  }
}
```

With a profile, `complete` is `true` and `profile` holds `displayName`, `addressLine1`, `addressLine2`, `city`,
`state`, `pinCode`, `contactPhone` and `updatedAt`.

`PUT /properties/:propertyId/profile` (owner only; needs the allowed `Origin` and the CSRF token)

The body is the whole profile: an omitted optional field is cleared. Required: `addressLine1`, `city`, `state`,
`pinCode`, `contactPhone`. Optional: `displayName`, `addressLine2`. Any other field is refused. Text is trimmed,
spaces are collapsed, and control, direction-override and zero-width-space characters are refused (the joiners Indian
scripts need are allowed). Spaces are removed from a PIN code; spaces, brackets, dots and hyphens from a phone number.
The answer has the same shape as `GET`. Saving unchanged values writes nothing.

| Status | Code                | When                                                                  |
| ------ | ------------------- | --------------------------------------------------------------------- |
| 400    | `INVALID_INPUT`     | `details` names the field and reason, or the property id is not valid |
| 401    |                     | no staff session                                                      |
| 403    | `INSUFFICIENT_ROLE` | a manager reads or writes                                             |
| 403    |                     | wrong origin or CSRF token                                            |
| 404    | `NOT_FOUND`         | unknown, archived or another organisation's property                  |

Each change records `property_profile.created` or `property_profile.updated` in `audit_events` with the names of the
changed fields, not their values.

## Permissions

| Caller                                         | Read own organisation | Write own organisation | Another organisation |
| ---------------------------------------------- | --------------------- | ---------------------- | -------------------- |
| Owner                                          | yes                   | yes                    | 404                  |
| Property manager                               | no (403)              | no (403)               | no (403)             |
| Resident, applicant, platform admin, anonymous | no (401)              | no (401)               | no                   |

Both routes are owner only. Managers are not limited to particular properties yet (the system has no property
assignment), so they get no access until the property-scoped permissions of Phase 2. Existing property routes keep their
permissions.

## Deployment (not approved; no production migration has been run)

1. Fresh backup, confirmed published.
2. `release.mjs migrate <sha> --confirm`; expect 42 finished, 0 unfinished.
3. Run `grants.sql` as the migrator, then require `verify_privileges.sql` to return no rows. `grants.sql` needs no edit.
4. Set `BACKUP_EXPECTED_MIGRATIONS_SHA256` on `nook-backup` in the same window, or its next run refuses to start. For
   these 42 migrations: `4ce47561bf070935ca22f8c79c4379ca6c8691b2ee73bf2039741ca7fe072f5f`.
5. Deploy the API. No web, resident or platform deployment is needed.

The hash and count assume no other migration reaches `main` first. If one does, recompute both.

## Rollback

- **API:** redeploy the previous commit. It ignores the new table. Verified: the previous code's integration suite
  passes against the new schema.
- **Database:** leave the table. It is additive and nothing else depends on it. Keep the backup hash of 42 migrations.
- **Only if the schema itself must be reverted** (needs owner approval; it deletes any saved profiles, so export them
  first): in one transaction, `DROP TABLE property_profiles` and delete the
  `20261228090000_property_profiles` row from `_prisma_migrations`; rerun `grants.sql` and `verify_privileges.sql`; restore
  the 41-migration backup hash. Rehearsed on a throwaway database.

## Scope approval

Repository owner, 2026-12-28 (explicit approval in conversation): the Property Profile API and its additive migration,
with owner-only editing, validation of address and contact fields, and one profile per property. The owner also ruled that
both routes stay owner only until Phase 2, and approved the merge to `main`. Credential issuance, later phases, production
migration and deployment are not approved.

## Owner screen (web)

Settings → Property address, for owners only, uses the two routes above. **It is off unless the staff web build sets
`VITE_PROPERTY_PROFILE=1`**, so that a web release cannot show it before the API is deployed.

Turn it on only after the API release, in its own approved web release:
`VITE_PROPERTY_PROFILE=1 node scripts/ops/release.mjs staff <sha> --confirm`. A later staff release built without the
variable removes the screen again, so once it is live, set the variable on every release or remove the switch in a small PR.

Logo upload and manager access to the profile are not part of it.
