# Resident Onboarding V2

Extends the first-login introduction (`FIRST_LOGIN_ONBOARDING.md`) from six screens to eight and adds an optional resident photograph. It extends the existing wizard, state table and Renflair-based sign-in; it does not replace them.

## Screens

| Step | Screen                                                               | Saved by                                           |
| ---- | -------------------------------------------------------------------- | -------------------------------------------------- |
| 0    | Welcome to Nook                                                      | `advance` to 1                                     |
| 1    | Review your profile                                                  | `review-profile` (confirm, or report a correction) |
| 2    | Complete your information (address, occupation, optional photograph) | `PUT /me/onboarding/details`                       |
| 3    | Parent, guardian and emergency contacts                              | `PUT /me/onboarding/contacts`                      |
| 4    | Your accommodation                                                   | `advance` to 5                                     |
| 5    | Financial information (read-only)                                    | `advance` to 6                                     |
| 6    | Hostel rules and privacy notice                                      | `complete`                                         |
| 7    | Welcome home                                                         | completed                                          |

Steps 2 and 3 are reachable only by saving the information, so a client cannot skip them. Completing onboarding changes no booking, bed, joining date, invoice or billing setting.

## Data model (migration `20261211090000_resident_onboarding_v2`, slice 5.14)

Additive. Nothing is backfilled and no unknown value is defaulted.

- `resident_profiles` — one row per resident, created on first save. Address, occupation, student or work details, guardian, emergency and additional emergency contacts. Per section (`details`, `contacts`): `*_submitted_at`, `*_verified_at`, `*_verified_by`. `guardian_acknowledged_at` for minors.
- `resident_profile_corrections` — a resident's request that management correct a section (`DETAILS`, `CONTACTS`, `PHOTO`); open until a staff member resolves it.
- `resident_photos` — metadata only: object keys, sizes, dimensions, SHA-256 of the processed image, guardian-consent time for minors, `removed_at`. No image bytes.
- `organizations.resident_photo_policy` — `OFF`, `OPTIONAL` (default) or `REQUIRED`.
- `resident_onboardings` progress and completion checks widen from steps 0–5 to 0–7. Completed rows move to step 7; unfinished rows resume at step 1 or earlier. In production no onboarding row exists yet, so the conversion is a no-op there.

Submitted versus verified: every section is _submitted by resident_ until management verifies it. A verified section is locked for the resident; they ask for a change through a correction request, and management reopens the section. Verification does not overwrite the existing `residents` columns.

## Rules (enforced on the server, `profile.rules.ts`)

- Address line 1, city, district, state and a 6-digit PIN are required; line 2 is optional; country defaults to India only when submitted.
- Occupation is `STUDENT`, `WORKING` or `OTHER`. Students must give institution, course and academic year; professionals must give an employer (designation optional); fields for the other occupation are refused.
- Contacts: an adult need not give parent details. A minor must name a guardian. At least one emergency contact is required and may be the guardian. A started contact must have name, relationship and an Indian mobile number.
- No contact may carry the resident's own number, and one number may not be used for two contacts. A number matching another resident is deliberately not checked, so one resident can never learn about another.
- An emergency contact management already holds is prefilled and locked; the resident may add a missing relationship. Changing it goes through a correction request.
- Minors: the final screen requires a guardian acknowledgement, recorded with a timestamp, and a photograph cannot be uploaded without the guardian-consent confirmation. There is no Nook Gate notification and no movement-tracking consent.
- Not collected: Aadhaar or other identity documents, medical information, biometrics, location.

## Photograph

- Taken or chosen on the resident's phone, cropped square in the app, sent as raw bytes to `PUT /me/onboarding/photo`.
- Server: at most 5 MB in; type decided from the file's bytes (JPEG, PNG, WebP); fully decoded, so corrupt or disguised files are rejected; camera orientation applied; resized to at most 512×512; re-encoded as JPEG at the highest quality that fits 150 KB; all EXIF, GPS and ICC data dropped; a 96 px thumbnail is stored beside it. No facial recognition or any analysis of the picture.
- Storage: private S3-compatible bucket (public access blocked) configured by `PHOTO_STORAGE_BUCKET`, `PHOTO_STORAGE_ACCESS_KEY_ID`, `PHOTO_STORAGE_SECRET_ACCESS_KEY` and optionally `PHOTO_STORAGE_ENDPOINT` and `PHOTO_STORAGE_REGION`. If these are unset the feature is off: no upload control appears and a `REQUIRED` policy behaves as `OFF`. Bytes are never stored in PostgreSQL or on the container filesystem.
- Access: there are no public or signed URLs. Images are served only through the API, to the resident themself or to signed-in staff of the same organization, with a `private` cache header. Object keys contain opaque identifiers only.
- Limits: 10 uploads per resident per hour (counted from the audit trail).
- Lifecycle: replacement writes the new object first, then switches the row, then deletes the old object. Removal is refused when the hostel policy is `REQUIRED`. Removal deletes the stored objects and marks the row `removed_at` (the runtime database role cannot delete rows); a removed photograph is hidden everywhere and can be added again. A failed upload cleans up its objects.
- Audit (`audit_events`, target `resident`): details/contacts submitted, guardian acknowledged, photo uploaded/replaced/removed, correction requested/resolved, section verified/reopened. Metadata holds counts, sizes and section names only — no phone number, address, object key or URL.

## Privacy notice requirements

The notice shown on screen 6 must state, in plain language: that the hostel keeps the resident's permanent address, occupation details, guardian and emergency contacts and (if provided) a photograph; that these are used to run the hostel and reach someone in an emergency; that the photograph is visible only to hostel management, never to other residents, and can be replaced or removed (unless the hostel requires one); that photographs are processed only to resize them, with no face recognition; and for minors, that a parent or guardian has agreed. The onboarding notice has its own version, `ONBOARDING_NOTICE_VERSION` (`2026-12-11`, in the API and the resident app), separate from the applicant registration notice (`RULES_VERSION`), whose text is unchanged. Bump it whenever the text changes.

## API contracts

Resident (cookie session, Origin and CSRF guards on writes, `Cache-Control: no-store`):

- `GET /me/onboarding` — adds `information`: `minor`, `details`, `contacts`, `contactOnFile`, verification flags, `guardianAcknowledged`, `photo {policy, present, updatedAt}`, `openCorrections`.
- `PUT /me/onboarding/details` `{version, details}`; `PUT /me/onboarding/contacts` `{version, contacts}`; `400 INVALID_PROFILE` with `issues[{field, code}]`, `409 SECTION_VERIFIED`.
- `POST /me/onboarding/guardian-acknowledgement` (minors); `POST /me/onboarding/corrections` `{section, message}` (5 open at most).
- `PUT /me/onboarding/photo?guardianConsent=1` raw bytes; `DELETE /me/onboarding/photo`; `GET /me/onboarding/photo`. Errors: `PHOTO_TOO_LARGE`, `PHOTO_TYPE_UNSUPPORTED`, `PHOTO_CORRUPT`, `PHOTO_EMPTY`, `GUARDIAN_CONSENT_REQUIRED`, `PHOTO_RATE_LIMITED` (429), `PHOTO_NOT_ENABLED`, `PHOTO_STORAGE_UNAVAILABLE` (503).
- `POST` complete (`PUT /me/onboarding` action `complete`) returns `409 ONBOARDING_INCOMPLETE` with the missing items.

Staff (`resident.read` to read, `resident.write` to change; organization from the session only):

- `GET /residents/:id/onboarding-profile`; `POST /residents/:id/onboarding-profile/:section/verify|reopen` (`DETAILS` or `CONTACTS`); `POST /residents/:id/onboarding-corrections/:correctionId/resolve`; `GET /residents/:id/photo?size=thumb|full`.

## Contacts: which value is authoritative

The emergency contact on the resident record (`residents.emergency_contact_*`, kept by management) is the **authoritative** one. What a resident submits at onboarding is stored separately (`resident_profiles`) and is always shown as "submitted by resident", beside the record and never over it. If the two differ, the owner portal shows a warning and the record stays in force until management changes it. Verifying a submitted contact marks it verified; it does not overwrite the record. A resident whose record already holds an emergency contact sees it prefilled and cannot change its name or number (only add a missing relationship); changes go through a correction request.

The same person may be guardian and emergency contact (the "same person" switch, or typing the same name and number twice). One number under two different names is refused as a probable typing slip. Validation never compares a number with other residents' numbers, so it cannot reveal them; one parent may legitimately be named by two siblings.

## Guardian wording

For residents under 18 the portal records what the resident states: "I confirm my parent or guardian agrees to my hostel keeping my photo" (needed before any photograph is stored) and "My parent or guardian has been told about these rules and this privacy notice" (needed to finish). Both are self-declared and are shown to management as "stated by the resident (not verified with the guardian)". Nook does not verify guardian consent; the hostel may check it with the guardian directly. The privacy notice says so.

## Storage (Cloudflare R2, the intended provider)

Architecture is unchanged: private bucket, images served only through the API, no public or signed URLs.

**Bucket**

1. Create one bucket per environment (for example `nook-photos-prod`, and a separate `nook-photos-test` for testing). Keep **public access off**: do not enable the `r2.dev` public URL and do not attach a custom domain. Leave CORS unset (the browser never talks to the bucket).
2. Object versioning and lifecycle rules are not needed. Objects are written once under opaque keys (`residents/<organizationId>/<residentId>/<token>.jpg` and `…-thumb.jpg`).

**Credential (least privilege)**

- Create an R2 API token scoped to **this one bucket only**, permission **Object Read & Write**. That covers put, get, delete and list, which is everything the app and the sweep script do. It does not allow creating or deleting buckets, changing bucket settings, or touching any other bucket. Do not use an account-wide or Admin token.
- Use one token per environment; rotate by creating a new token, updating the variable, then revoking the old one. A leaked token exposes only that bucket's photographs.

**Environment variables (API service only)**

| Variable                          | Value                                                 |
| --------------------------------- | ----------------------------------------------------- |
| `PHOTO_STORAGE_BUCKET`            | bucket name                                           |
| `PHOTO_STORAGE_ACCESS_KEY_ID`     | token's access key id                                 |
| `PHOTO_STORAGE_SECRET_ACCESS_KEY` | token's secret (a secret: platform secret store only) |
| `PHOTO_STORAGE_ENDPOINT`          | `https://<account-id>.r2.cloudflarestorage.com`       |
| `PHOTO_STORAGE_REGION`            | optional, defaults to `auto`                          |

If the first three are unset the feature is off. Nothing logs the key, secret, endpoint or any object key; storage errors are logged with the error class only.

**Compatibility choices made for R2:** path-style addressing; region `auto`; request/response checksums only when required (newer AWS SDKs add checksum headers by default that R2 can reject); 3 attempts per call with a 3 s connect and 15 s request timeout, after which the API answers a retryable `503 PHOTO_STORAGE_UNAVAILABLE`.

**Failure and clean-up behaviour (tested)**

- A failed write returns 503 with nothing stored and no database row; the same request succeeds on retry.
- A thumbnail failure after the picture was stored removes the picture. If that clean-up also fails, or a replacement or removal cannot delete the old objects, the leftover is unreachable (no row points at it) and is logged.
- `scripts/ops/photo-orphan-sweep.ts` finds such leftovers: it compares the bucket with `resident_photos` and ignores anything younger than 60 minutes. It is read-only unless `--apply` is given, and needs only `SELECT` on `resident_photos` plus list and delete on the bucket. Run it dry first, for example monthly.
- Reads that fail return 503 to resident and staff alike; the portal shows initials until storage recovers.

**Live test:** `PHOTO_STORAGE_LIVE_TEST=1` (with `PHOTO_STORAGE_*` set) runs the photograph integration suite against a real bucket. It refuses any bucket whose name does not contain `test`, `nonprod`, `staging` or `sandbox`, uses synthetic images only, and deletes every object it wrote.

## Release runbook

Order matters; each step needs the owner's go-ahead.

1. **Approve wording:** the owner approves the onboarding privacy notice (`ONBOARDING_PRIVACY_NOTICE` in `apps/resident/src/features/registration/content.ts`) and its version `2026-12-11`. The retention sentence ("as long as it keeps your resident record") is a draft policy for the owner to confirm.
2. **Backup first:** take and verify a fresh database backup (existing `nook-backup` procedure).
3. **Migrate:** `prisma migrate deploy` applies `20261211090000_resident_onboarding_v2` (additive; one script, applied atomically). In production no onboarding row exists yet, so the step conversion changes nothing; nothing is written to residents, bookings, beds, accounts or billing.
4. **Grants:** run `docs/production/deploy-kit/grants.sql`, then `verify_privileges.sql` (must return no rows). The new tables get `SELECT, INSERT, UPDATE` for `nook_app` (no `DELETE`) and `SELECT` for `nook_backup`.
5. **Deploy the API and the resident and owner apps** with `PHOTO_STORAGE_*` **unset** first. Everything except photographs works; confirm sign-in, onboarding and the owner profile.
6. **Enable photographs:** create the production bucket and token, set the five variables, redeploy the API, then test one upload and removal with a synthetic image and an owner view of it.

**Rollback:** the migration only adds. To roll the application back, redeploy the previous release; the new tables are ignored. If residents have already finished V2 onboarding (step 7), reverse the step first so the older release reads valid rows: `UPDATE resident_onboardings SET step = 5 WHERE completed_at IS NOT NULL AND step = 7;`. Photographs already stored remain in the bucket and are re-served when V2 returns.

## Backup and recovery

- **Database:** the existing logical backup includes the three new tables (`nook_backup` has `SELECT`; verified by `grants.sql`). They hold submitted details, contacts and photograph **metadata** (keys, sizes, hash), not images.
- **Images are not in the database backup.** They live only in the bucket. R2 does not keep earlier versions, so a deleted or overwritten object is gone. A lost photograph is recoverable only by the resident uploading again; the owner should decide whether a periodic bucket copy is wanted.
- **Restore:** after restoring the database, rows may point at objects that no longer exist (they are served as "no photo", initials shown, no error) and the bucket may hold objects with no row (the sweep removes them). Neither affects billing, stays or accounts.
- **Right to removal:** removing a photo deletes the stored objects at once and hides the row; the metadata row is kept (the application cannot delete rows). Remove objects and, if required, anonymise the row through the owner's data-deletion process.

## Storage cost and security implications

- Size: a processed photograph is typically 20–80 KB with a ~4 KB thumbnail, and never above 150 KB by design. 500 residents is roughly 20–50 MB; 10,000 residents is under 1 GB. At typical S3-compatible prices this is a few cents per month. Egress is small because directory thumbnails are ~4 KB.
- New runtime dependencies: `sharp` (native image library, prebuilt binaries) and `@aws-sdk/client-s3`. The API image must be rebuilt; both are exact-pinned.
- New secret material: one bucket credential, scoped to a single private bucket, set only in the API service's environment. A leak would expose resident photographs, so it should be a dedicated key limited to that bucket.
- Residual risks: the API proxies every image, so listing screens add API load (mitigated by thumbnails and a short private cache); a photograph is personal data and its removal should be honoured in the hostel's data-deletion process; deleting a photograph removes the objects, but any provider-side backups follow the provider's retention.

## Scope approval

The repository owner approved this local implementation in the conversation on 2026-12-07 and amended it the same day to include the resident photograph. The approved scope is the three new tables, one new organization column, the routes listed above, the `sharp` and `@aws-sdk/client-s3` dependencies, and the resident and staff UI described here. This approval does not authorize deployment, any production write, any change to the 43 existing residents, the Renflair configuration, the importer, billing, Nook Gate or identity documents. Production release requires a separate owner approval and passing safety gates.
