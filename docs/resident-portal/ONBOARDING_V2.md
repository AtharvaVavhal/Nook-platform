# Resident Onboarding V2

Extends the first-login introduction (`FIRST_LOGIN_ONBOARDING.md`) from six screens to eight and adds a resident photograph, optional or required according to the hostel's policy (required at Nalanda Girls PG). It extends the existing wizard, state table and Renflair-based sign-in; it does not replace them.

## Screens

| Step | Screen                                                      | Saved by                                           |
| ---- | ----------------------------------------------------------- | -------------------------------------------------- |
| 0    | Welcome to Nook                                             | `advance` to 1                                     |
| 1    | Review your profile                                         | `review-profile` (confirm, or report a correction) |
| 2    | Complete your information (address, occupation, photograph) | `PUT /me/onboarding/details`                       |
| 3    | Parent, guardian and emergency contacts                     | `PUT /me/onboarding/contacts`                      |
| 4    | Your accommodation                                          | `advance` to 5                                     |
| 5    | Financial information (read-only)                           | `advance` to 6                                     |
| 6    | Hostel rules and privacy notice                             | `complete`                                         |
| 7    | Welcome home                                                | completed                                          |

Steps 2 and 3 are reachable only by saving the information, so a client cannot skip them. Completing onboarding changes no booking, bed, joining date, invoice or billing setting.

## Data model (migrations `20261211090000_resident_onboarding_v2` and `20261212090000_onboarding_v2_guardian_consent`, slice 5.14)

Additive. Nothing is backfilled and no unknown value is defaulted.

- `resident_profiles` — one row per resident, created on first save. Address, occupation, student or work details, guardian, emergency and additional emergency contacts. Per section (`details`, `contacts`): `*_submitted_at`, `*_verified_at`, `*_verified_by`. `guardian_acknowledged_at` for minors.
- `resident_profile_corrections` — a resident's request that management correct a section (`DETAILS`, `CONTACTS`, `PHOTO`); open until a staff member resolves it.
- `resident_photos` — metadata only: object keys, sizes, dimensions, SHA-256 of the processed image, guardian-consent time for minors, `removed_at`. No image bytes.
- `organizations.resident_photo_policy` — `OFF`, `OPTIONAL` (default) or `REQUIRED`. Nalanda Girls PG is intended to be `REQUIRED`; that is a separate production step (release plan, step 11b) that has not been taken. Other organizations keep whichever policy they have.
- Photograph policy and getting stuck: with `REQUIRED`, finishing onboarding needs a photograph **except** (a) a resident under 18 whose guardian consent management has not yet recorded, and (b) a moment when photograph storage cannot be reached (one read with a 4-second limit, made when the resident finishes). With no storage configured the policy behaves as `OFF`. A resident under `REQUIRED` cannot remove their own photograph (`PHOTO_REQUIRED_BY_HOSTEL`); staff can.
- Photograph lifecycle after onboarding (no new table): the same route and the same rules serve My Profile. A resident who finished without a photograph (earlier release, guardian consent pending, or storage down) sees "Your hostel needs a photo of you" on the dashboard while the policy is `REQUIRED` and none exists, and adds it from Profile. Residents under 18 see an explanation instead and cannot upload until management records consent; the server refuses the upload either way (`GUARDIAN_CONSENT_NOT_RECORDED`), the same as during onboarding. Replacing uses the same route (new object first, then the row, then the old object), the same rate limit, processing, private storage, tenant isolation and audit; once management has verified the details, replacing goes through a correction request (`SECTION_VERIFIED`). If storage is unavailable the resident is told to try again in a few minutes, can choose "Not now", and keeps the pending action; nothing is blocked and onboarding is never repeated. Staff see "Photo missing" (or "Photo awaiting guardian consent") in the resident list and profile, from the same rule as the dashboard (`photoStatus`). There is no management waiver: the only exceptions are the two above, and a resident can defer only while one of them applies. Known limit: staff cannot upload a photograph on a resident's behalf.
- `resident_onboardings` progress and completion checks widen from steps 0–5 to 0–7. Completed rows move to step 7; unfinished rows resume at step 1 or earlier. In production no onboarding row exists yet, so the conversion is a no-op there.

- `resident_profiles.guardian_consent_recorded_at/by/reference` (second migration) — consent of a parent or guardian for a resident under 18, **recorded by management**; `reference` says where the signed document is kept (the document itself is not stored). The same migration also lets a completed onboarding row sit at step 5 as well as 7, so the previous release still works if the application is rolled back (see Rollback safety).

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

The notice shown on screen 6 must state, in plain language: that the hostel keeps the resident's permanent address, occupation details, guardian and emergency contacts and (if provided) a photograph; that these are used to run the hostel and reach someone in an emergency; that the photograph is visible only to hostel management, never to other residents, and can be replaced or removed (unless the hostel requires one); that photographs are processed only to resize them, with no face recognition; and for minors, that a parent or guardian has agreed. The onboarding notice has its own version, `ONBOARDING_NOTICE_VERSION` (`2026-12-12`, in the API and the resident app), separate from the applicant registration notice (`RULES_VERSION`), whose text is unchanged. Bump it whenever the text changes.

## API contracts

Resident (cookie session, Origin and CSRF guards on writes, `Cache-Control: no-store`):

- `GET /me/onboarding` — adds `information`: `minor`, `details`, `contacts`, `contactOnFile`, verification flags, `guardianAcknowledged`, `photo {policy, present, updatedAt}`, `openCorrections`.
- `PUT /me/onboarding/details` `{version, details}`; `PUT /me/onboarding/contacts` `{version, contacts}`; `400 INVALID_PROFILE` with `issues[{field, code}]`, `409 SECTION_VERIFIED`.
- `POST /me/onboarding/guardian-acknowledgement` (minors); `POST /me/onboarding/corrections` `{section, message}` (5 open at most).
- `GET /me/onboarding/photo-status` — `{policy, status, present, updatedAt, minor, guardianConsentRecorded, replaceLocked}` for My Profile and the dashboard (`status`: `PROVIDED`, `MISSING`, `AWAITING_GUARDIAN_CONSENT`, `NOT_REQUIRED`); available after onboarding, never touches storage.
- `PUT /me/onboarding/photo?guardianConsent=1` raw bytes (also used from My Profile after onboarding; the query flag is ignored); `DELETE /me/onboarding/photo`; `GET /me/onboarding/photo`. Errors: `PHOTO_TOO_LARGE`, `PHOTO_TYPE_UNSUPPORTED`, `PHOTO_CORRUPT`, `PHOTO_EMPTY`, `GUARDIAN_CONSENT_REQUIRED`, `PHOTO_RATE_LIMITED` (429), `PHOTO_NOT_ENABLED`, `PHOTO_STORAGE_UNAVAILABLE` (503).
- `POST` complete (`PUT /me/onboarding` action `complete`) returns `409 ONBOARDING_INCOMPLETE` with the missing items.

Staff (`resident.read` to read, `resident.write` to change; organization from the session only):

- `GET /residents` and `GET /residents/:id` carry `photoStatus` (same rule; only an `ACTIVE` resident is ever "missing"); `onboarding-profile` `completion` carries `photoStatus` and `photoPolicy`.
- `GET /residents/:id/onboarding-profile`; `POST /residents/:id/onboarding-profile/:section/verify|reopen` (`DETAILS` or `CONTACTS`); `POST /residents/:id/onboarding-corrections/:correctionId/resolve`; `GET /residents/:id/photo?size=thumb|full`.

## Contacts: which value is authoritative

The emergency contact on the resident record (`residents.emergency_contact_*`, kept by management) is the **authoritative** one. What a resident submits at onboarding is stored separately (`resident_profiles`) and is always shown as "submitted by resident", beside the record and never over it. If the two differ, the owner portal shows a warning and the record stays in force until management changes it. Verifying a submitted contact marks it verified; it does not overwrite the record. A resident whose record already holds an emergency contact sees it prefilled and cannot change its name or number (only add a missing relationship); changes go through a correction request.

The same person may be guardian and emergency contact (the "same person" switch, or typing the same name and number twice). One number under two different names is refused as a probable typing slip. Validation never compares a number with other residents' numbers, so it cannot reveal them; one parent may legitimately be named by two siblings.

## Guardian wording

For a resident under 18 there are two separate things, and the portal never presents the first as the second:

- **Consent of a parent or guardian: recorded by management.** Staff record it in the owner portal (resident profile, "Guardian consent (under 18)") with a note of where the signed document is kept. Until it is recorded, a minor cannot add a photograph (API 409 `GUARDIAN_CONSENT_NOT_RECORDED`, nothing is processed or stored), and a REQUIRED-photo hostel does not block that resident's completion. Withdrawing the consent also deletes any photograph held. The audit trail records who and when, never the note.
- **The resident's own acknowledgement:** on the last screen the resident states that their parent or guardian has been told. It is shown to staff as "recorded, as stated by the resident (not verified with the guardian)" and is not consent.

The resident cannot supply consent: the old `?guardianConsent=1` upload flag and the tick-box were removed.

## Retention and lifecycle of photographs

Policy (stated in the privacy notice, version `2026-12-13`): photographs are collected for identification and hostel administration, visible only to the resident and authorised staff, and removed when no longer necessary, normally within 30 days after checkout unless a documented legal or regulatory reason justifies longer.

**What is enforced by software and what is a staff duty.**

| Part of the policy                                | How it is done                                                                                                                                                       | Automatic?                                                                                 |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Only the resident and authorised staff can see it | API-proxied, session-scoped, organisation-scoped, tested                                                                                                             | Yes                                                                                        |
| Resident removes or replaces it                   | Portal; deletes the stored objects                                                                                                                                   | Yes, on request                                                                            |
| Removal request to the hostel                     | Staff use "Remove photograph" on the resident profile; deletes the stored objects, audited                                                                           | No: a staff action                                                                         |
| Removal about 30 days after checkout              | `scripts/ops/photo-retention-report.ts` (read-only) lists photographs of residents with no active stay whose last check-out is older than 30 days; staff remove them | **No.** The report finds them; people remove them. Nothing deletes a photograph by itself. |
| Withdrawing a minor's guardian consent            | Deletes the photograph                                                                                                                                               | Yes, on that action                                                                        |
| Backup copies                                     | See Photograph backups: expire within 7 days                                                                                                                         | Only once backups exist and the expiry rule is configured (not configured yet)             |

The notice therefore says "the hostel's policy is to remove", and promises the 7-day backup expiry only "if the hostel keeps a backup copy". Run the retention report on a routine (for example weekly) once residents begin checking out. Automating the removal is possible later (a scheduled job calling the same code) and would need its own approval.

## Minors: registration versus staff-assisted admission

The contradiction: the approved registration rules begin "You must be 18 or older…" (`HOSTEL_RULES`, version `2026-12-03`), while the admission workflow accepts a date of birth under 18 and the onboarding V2 code has guardian, consent and photograph safeguards for minors.

Resolution (a proposal, not a silent change):

1. **Self-registration stays 18 or older.** The applicant form refuses anyone under 18. `HOSTEL_RULES` and `RULES_VERSION` are unchanged.
2. **Staff-assisted admission may admit a minor** only where the hostel's policy allows it and a parent or guardian's consent is documented. The onboarding screen therefore must not tell such a resident "You must be 18 or older".
3. The onboarding screen shows `ONBOARDING_HOSTEL_RULES`, which equals the approved rules except rule 1: "You can register yourself if you are 18 or older. A resident under 18 can stay only where the hostel allows it and the hostel has recorded the consent of a parent or guardian." This wording is a **draft awaiting the owner's approval**; if the owner rejects it, restore `HOSTEL_RULES` on that screen and decide how minors are handled.
4. Guardian consent for photographs is management-recorded (above).

Existing records are untouched, including the one resident the owner has asked us to leave alone.

## Storage (Cloudflare R2, the intended provider)

Architecture is unchanged: private bucket, images served only through the API, no public or signed URLs.

**Bucket**

1. Create one bucket per environment (`nook-photos-production` and a separate `nook-photos-test`; a third, `nook-photos-backup`, is planned for backups). Keep **public access off**: do not enable the `r2.dev` public URL and do not attach a custom domain. Leave CORS unset (the browser never talks to the bucket).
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

1. **Approve wording:** the owner approves the onboarding privacy notice (`ONBOARDING_PRIVACY_NOTICE` in `apps/resident/src/features/registration/content.ts`) and its version `2026-12-12`. The retention sentence ("as long as it keeps your resident record") is a draft policy for the owner to confirm.
2. **Backup first:** take and verify a fresh database backup (existing `nook-backup` procedure).
3. **Migrate:** `prisma migrate deploy` applies `20261211090000_resident_onboarding_v2` and `20261212090000_onboarding_v2_guardian_consent` (additive; each script is applied atomically). In production no onboarding row exists yet, so the step conversion changes nothing; nothing is written to residents, bookings, beds, accounts or billing.
4. **Grants:** run `docs/production/deploy-kit/grants.sql`, then `verify_privileges.sql` (must return no rows). The new tables get `SELECT, INSERT, UPDATE` for `nook_app` (no `DELETE`) and `SELECT` for `nook_backup`.
5. **Deploy the API and the resident and owner apps** with `PHOTO_STORAGE_*` **unset** first. Everything except photographs works; confirm sign-in, onboarding and the owner profile.
6. **Enable photographs:** create the production bucket and token, set the five variables, redeploy the API, then test one upload and removal with a synthetic image and an owner view of it.

**Rollback:** see "Rollback safety" below. The application can be rolled back without database changes; only residents caught mid-flow need a separately approved recovery step.

## Backup and recovery

- **Database:** the existing logical backup includes the three new tables (`nook_backup` has `SELECT`; verified by `grants.sql`). They hold submitted details, contacts and photograph **metadata** (keys, sizes, hash), not images.
- **Images are not in the database backup.** They live only in the bucket. R2 does not keep earlier versions, so a deleted or overwritten object is gone. A lost photograph is recoverable only by the resident uploading again; the owner should decide whether a periodic bucket copy is wanted.
- **Restore:** after restoring the database, rows may point at objects that no longer exist (they are served as "no photo", initials shown, no error) and the bucket may hold objects with no row (the sweep removes them). Neither affects billing, stays or accounts.
- **Retention and backups:** see Retention and lifecycle of photographs and Photograph backups.
- **Right to removal:** removing a photo deletes the stored objects at once and hides the row; the metadata row is kept (the application cannot delete rows). Remove objects and, if required, anonymise the row through the owner's data-deletion process.

## R2 test setup (for the owner or developer, once)

Nothing here puts a credential in chat, in the repository or on a command line.

1. Cloudflare dashboard → R2 → **Create bucket** `nook-photos-test`. Leave **Public access disabled** (do not enable the `r2.dev` URL; add no custom domain).
2. R2 → **Manage API tokens** → **Create API token**: permission **Object Read & Write**, scope **Apply to specific buckets only** → `nook-photos-test`. Do not tick any other bucket. Copy the Access Key ID and Secret on that screen only.
3. Note the account endpoint, shown as `https://<account-id>.r2.cloudflarestorage.com`.
4. On the computer that will run the tests, open `~/.config/nook/r2-test.env` **in an editor** (the file exists, mode 600, outside the repository) and fill in `PHOTO_STORAGE_ACCESS_KEY_ID`, `PHOTO_STORAGE_SECRET_ACCESS_KEY` and `PHOTO_STORAGE_ENDPOINT`. Do not paste them into a terminal, a chat or a document.
5. Preflight (prints only PASS/FAIL, never a value): `set -a; . ~/.config/nook/r2-test.env; set +a; node --import tsx scripts/qa/r2-smoke.ts`. It checks the bucket name, a put/get/list/delete round trip, that an unauthenticated read is refused, and that this credential cannot reach `nook-photos-production`.
6. Then the real suite: `PHOTO_STORAGE_LIVE_TEST=1` with the same variables loaded, running `resident-profile-details.integration.test.ts`. It uses synthetic images only and refuses any bucket not named `test`/`nonprod`/`staging`/`sandbox`.
7. The production bucket and its own bucket-scoped token are created later, at release step 6, and are never placed in this file.

## Photograph backups (built and tested; nothing is configured in production)

Goal: recover from losing the bucket, without ever keeping a photograph the resident or hostel has deleted.

Tool: `scripts/ops/photo-backup.ts` (logic in `apps/api/src/resident-self/photo.backup.ts`). It is run by an operator or by a schedule the owner approves; the application never calls it.

| Command                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backup`                  | Reads every photograph object from `PHOTO_STORAGE_*`, writes **one complete** snapshot, encrypted with `age` to **public** recipients (`AGE_RECIPIENTS`), to the private backup bucket (`BACKUP_STORAGE_*`) or, for drills, a directory (`--dest-dir`). It reads the snapshot back and compares it before it counts as done. Only then does it delete snapshots older than 6 days. A failed run deletes nothing. |
| `verify --identity FILE`  | Decrypts a snapshot (needs the private identity, which exists only on the operator's machine) and compares it with `resident_photos` (SELECT only): every live photograph present and matching the SHA-256 recorded at upload, every thumbnail present. Exits non-zero if not clean.                                                                                                                             |
| `restore --identity FILE` | Writes a snapshot's objects into `PHOTO_STORAGE_*`. Refuses any bucket not named test/nonprod/staging/sandbox/restore unless `--confirm-production-bucket <exact name>` is given.                                                                                                                                                                                                                                |
| `prune`                   | Deletes snapshots older than the cutoff (`--days`, default 6, never above 7).                                                                                                                                                                                                                                                                                                                                    |

- **Access:** the application holds no backup credential and no decryption key. The backup job needs read on the photo bucket and write/list/delete on the backup bucket (two bucket-scoped tokens). The private `age` identity is held offline by the owner and is used only to verify or restore. Snapshots are unreadable without it (tested: another key fails, and the plaintext does not appear in the stored object).
- **Deletion propagation (tested):** each snapshot is complete, so a photograph removed today is absent from the next one. A snapshot is deleted by the first run after it is 6 days old, so with one run a day nothing outlives 7 days, which is what the privacy notice says. **A missed run lengthens this**, so the schedule must alert when a run does not complete. The backup bucket should also have an object-expiry rule of 7 days as a second safeguard. The owner configures that in Cloudflare; it is not done.
- **What a restore of an old snapshot can do:** it can bring back a photograph that was removed after that snapshot was taken. After any restore, compare with `resident_photos` (`verify` reports `removedButPresent`) and remove those again through the staff action. Restoring is a deliberate, owner-approved act.
- **Restore verification (tested against real R2):** back up, delete an object, restore from the snapshot, and the bytes are identical; `verify` reports zero missing and zero mismatched. Do this drill once against the production backup bucket with synthetic data before relying on it, and after any change to the job.
- **Limits:** a snapshot is held in memory while it is built (cap 512 MB, about 3,000 to 10,000 photographs). Past that the tool stops with an error rather than failing silently; a streaming version would be needed. The tool does not schedule itself and has no alerting of its own.
- **Cost:** a photograph is under 150 KB (typically 20 to 80 KB). 500 residents is about 25 MB; about 7 snapshots about 175 MB. 10,000 residents is about 1 GB and about 7 GB of snapshots. Cloudflare R2 listed storage at about US$0.015 per GB-month with a 10 GB-month free allowance and no egress fees, so **US$0 at the current size and roughly US$0.1 a month at 10,000 residents**. Check Cloudflare's current price list.
- **Not done:** no backup bucket, token, key, schedule or alert exists, and none is configured by this branch.

Environment names (values only in the operator's or platform's secret store): `BACKUP_STORAGE_BUCKET`, `BACKUP_STORAGE_ACCESS_KEY_ID`, `BACKUP_STORAGE_SECRET_ACCESS_KEY`, `BACKUP_STORAGE_ENDPOINT`, `AGE_RECIPIENTS` (public keys only).

## Rollback safety (tested against the previous release `86791e5`)

Method: a scratch database migrated with every V2 migration, residents seeded in the shapes V2 can leave them in, and the **previous release's code** run against it with its own HTTP API (`scratchpad/old-release`, a worktree of `86791e5`).

| Resident shape under V2                                         | Previous release, observed                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Completed onboarding (step 7)                                   | Works: not asked to onboard again, sign-in, `/me` and stay all 200. A repeated "complete" returns 409.                                                                                                                                                                                                                                                                            |
| In progress at step 2 or 4                                      | Resumes at that step. From step 4 it can finish onboarding (200); the completed row is written at step 5, which the second migration allows. The first V2 migration alone would have rejected that step-5 completed row (its check allowed only step 7); this was found by reading the constraint and is why the second migration widens it. The failing case itself was not run. |
| In progress at V2 step 5 or 6 (the financial and rules screens) | Sign-in works and onboarding is required, but the old release **cannot advance or complete** them (409); they are stuck.                                                                                                                                                                                                                                                          |

So rolling the application back is safe for completed residents and for everyone who has not reached screen 6, and loses nothing. Residents mid-way on screens 6 and 7 would be blocked from finishing until V2 is restored or their row is stepped back to 4.

**Recovery procedure (validated locally on a scratch database against the previous release; not run anywhere real, needs separate approval at the time):** if a rollback is ever needed, first list the affected rows (`SELECT resident_id, step FROM resident_onboardings WHERE completed_at IS NULL AND step IN (5,6)`), take a database backup, and have the owner approve a single reviewed `UPDATE … SET step = 4, version = version + 1` limited to those rows, run once in a transaction, with the row count checked before COMMIT, then re-run the listing. Validated: before it the two stuck residents got 409; the UPDATE changed exactly 2 rows and left a completed row byte-identical; afterwards both finished under the previous release (200). No destructive SQL, no deletions. The V2 tables (`resident_profiles`, `resident_photos`, corrections) are ignored by the old release and are left in place.

## Storage cost and security implications

- Size: a processed photograph is typically 20–80 KB with a ~4 KB thumbnail, and never above 150 KB by design. 500 residents is roughly 20–50 MB; 10,000 residents is under 1 GB. At typical S3-compatible prices this is a few cents per month. Egress is small because directory thumbnails are ~4 KB.
- New runtime dependencies: `sharp` (native image library, prebuilt binaries) and `@aws-sdk/client-s3`. The API image must be rebuilt; both are exact-pinned.
- New secret material: one bucket credential, scoped to a single private bucket, set only in the API service's environment. A leak would expose resident photographs, so it should be a dedicated key limited to that bucket.
- Residual risks: the API proxies every image, so listing screens add API load (mitigated by thumbnails and a short private cache); a photograph is personal data and its removal should be honoured in the hostel's data-deletion process; deleting a photograph removes the objects, but any provider-side backups follow the provider's retention.

## Scope approval

The repository owner approved this local implementation in the conversation on 2026-12-07 and amended it the same day to include the resident photograph. The approved scope is the three new tables, one new organization column, the routes listed above, the `sharp` and `@aws-sdk/client-s3` dependencies, and the resident and staff UI described here. This approval does not authorize deployment, any production write, any change to the 43 existing residents, the Renflair configuration, the importer, billing, Nook Gate or identity documents. Production release requires a separate owner approval and passing safety gates.
