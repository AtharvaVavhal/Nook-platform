# Tenant isolation audit of database calls

Baseline `5883a4c`, 2 December 2026. **Self-audit by static reading plus a synthetic attack test; not an independent review.**

## Scope

The 106 Prisma calls (`findUnique`, `findFirst`, `findMany`, `update`, `updateMany`, `delete`, `deleteMany`, `count`,
`aggregate`, `groupBy`, `upsert`) under `apps/api/src` whose arguments do not mention `organizationId`.
No further call mentions it only outside its `where` clause.

**Outside this scope:** calls that name `organizationId` in their arguments, `create` calls, nested relation writes and
the 70 raw SQL statements. They were not audited here.

## Result

| Classification          | Calls |
| ----------------------- | ----- |
| Explicit                | 46    |
| Earlier lookup          | 34    |
| Global by design        | 26    |
| Potential vulnerability | 0     |
| Insufficient evidence   | 0     |

No cross-organization read or write was found.

## Observations

- Writes classified "Earlier lookup" use `where: { id }`. They are safe because of the preceding check, so a future
  change that drops or moves that check would not be stopped by the write itself. Adding `organizationId` to those
  `where` clauses would be defence in depth.
- `resident.update` (calls 72 to 74): the `findOne` for 73 runs outside the transaction. A resident never changes
  organization, so no exploitable window was identified.
- Provisioning a resident account with a number used by another organization answers `PHONE_NOT_AVAILABLE`. This
  discloses that the number is registered somewhere (owner role only; no organization or person is named).
- There is no database row-level security.

## Calls

Line numbers are from the baseline.

| #   | File:line                                          | Call                                   | Classification   | Basis                                                                                                                            |
| --- | -------------------------------------------------- | -------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `admission/admission.service.ts:92`                | `admission.findFirst`                  | Earlier lookup   | booking locked by id and organization earlier in the same transaction                                                            |
| 2   | `admission/admission.service.ts:182`               | `admission.findMany`                   | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 3   | `admission/admission.service.ts:195`               | `admission.count`                      | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 4   | `admission/admission.service.ts:330`               | `admission.update`                     | Earlier lookup   | admission read with `{ id, organizationId }` and rows locked in the transaction                                                  |
| 5   | `admission/admission.service.ts:360`               | `admission.update`                     | Earlier lookup   | admission read with `{ id, organizationId }` and rows locked in the transaction                                                  |
| 6   | `admission/admission.service.ts:381`               | `admission.update`                     | Earlier lookup   | admission read with `{ id, organizationId }` and rows locked in the transaction                                                  |
| 7   | `auth/auth.repository.ts:20`                       | `user.findFirst`                       | Global by design | sign-in identity: users are not tenant rows; ids come from credentials or the session                                            |
| 8   | `auth/auth.repository.ts:24`                       | `membership.findMany`                  | Global by design | sign-in identity: users are not tenant rows; ids come from credentials or the session                                            |
| 9   | `auth/auth.repository.ts:58`                       | `session.findUnique`                   | Global by design | the caller's own session or user, found by token hash or taken from the authenticated context                                    |
| 10  | `auth/auth.repository.ts:74`                       | `session.update`                       | Global by design | the caller's own session or user, found by token hash or taken from the authenticated context                                    |
| 11  | `auth/auth.repository.ts:81`                       | `user.findUnique`                      | Global by design | sign-in identity: users are not tenant rows; ids come from credentials or the session                                            |
| 12  | `auth/auth.repository.ts:92`                       | `user.update`                          | Global by design | the caller's own session or user, found by token hash or taken from the authenticated context                                    |
| 13  | `auth/auth.repository.ts:96`                       | `session.updateMany`                   | Global by design | the caller's own session or user, found by token hash or taken from the authenticated context                                    |
| 14  | `auth/auth.repository.ts:116`                      | `session.update`                       | Global by design | the caller's own session or user, found by token hash or taken from the authenticated context                                    |
| 15  | `auth/throttle.service.ts:30`                      | `loginThrottle.findMany`               | Global by design | throttle counters keyed by a hash of address or identifier                                                                       |
| 16  | `auth/throttle.service.ts:60`                      | `loginThrottle.updateMany`             | Global by design | throttle counters keyed by a hash of address or identifier                                                                       |
| 17  | `booking/booking.service.ts:150`                   | `booking.findMany`                     | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 18  | `booking/booking.service.ts:157`                   | `booking.count`                        | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 19  | `booking/booking.service.ts:281`                   | `booking.update`                       | Earlier lookup   | booking probed and locked `FOR UPDATE` by id and organization                                                                    |
| 20  | `booking/booking.service.ts:433`                   | `booking.update`                       | Earlier lookup   | booking probed and locked `FOR UPDATE` by id and organization                                                                    |
| 21  | `booking/booking.service.ts:450`                   | `booking.update`                       | Earlier lookup   | booking probed and locked `FOR UPDATE` by id and organization                                                                    |
| 22  | `booking/booking.service.ts:575`                   | `bed.findMany`                         | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 23  | `checkin/checkin.service.ts:272`                   | `checkIn.findMany`                     | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 24  | `checkin/checkin.service.ts:279`                   | `checkIn.count`                        | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 25  | `corrections/corrections.service.ts:707`           | `correctionProposal.update`            | Earlier lookup   | `lockProposal` locks and reads by id and organization, else 404                                                                  |
| 26  | `corrections/corrections.service.ts:783`           | `correctionProposal.update`            | Earlier lookup   | `lockProposal` locks and reads by id and organization, else 404                                                                  |
| 27  | `corrections/corrections.service.ts:821`           | `correctionProposal.update`            | Earlier lookup   | `lockProposal` locks and reads by id and organization, else 404                                                                  |
| 28  | `corrections/corrections.service.ts:861`           | `correctionProposal.update`            | Earlier lookup   | `lockProposal` locks and reads by id and organization, else 404                                                                  |
| 29  | `corrections/corrections.service.ts:1185`          | `correctionProposal.findMany`          | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 30  | `corrections/corrections.service.ts:1192`          | `correctionProposal.count`             | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 31  | `corrections/corrections.service.ts:1225`          | `resident.count`                       | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 32  | `corrections/corrections.service.ts:1227`          | `booking.count`                        | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 33  | `corrections/corrections.service.ts:1229`          | `admission.count`                      | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 34  | `corrections/corrections.service.ts:1231`          | `checkIn.count`                        | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 35  | `corrections/corrections.service.ts:1233`          | `checkOut.count`                       | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 36  | `dashboard/dashboard.service.ts:271`               | `booking.count`                        | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 37  | `dashboard/dashboard.service.ts:272`               | `booking.groupBy`                      | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 38  | `dashboard/dashboard.service.ts:273`               | `booking.findMany`                     | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 39  | `dashboard/dashboard.service.ts:404`               | `invoice.aggregate`                    | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 40  | `dashboard/dashboard.service.ts:408`               | `invoice.aggregate`                    | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 41  | `dashboard/dashboard.service.ts:412`               | `invoice.aggregate`                    | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 42  | `dashboard/dashboard.service.ts:417`               | `invoice.aggregate`                    | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 43  | `enquiry/enquiry.service.ts:107`                   | `enquiry.findMany`                     | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 44  | `enquiry/enquiry.service.ts:114`                   | `enquiry.count`                        | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 45  | `enquiry/enquiry.service.ts:158`                   | `enquiry.update`                       | Earlier lookup   | `findOne(organizationId, id)` throws 404 first                                                                                   |
| 46  | `enquiry/enquiry.service.ts:163`                   | `enquiry.update`                       | Earlier lookup   | `findOne(organizationId, id)` throws 404 first                                                                                   |
| 47  | `enquiry/enquiry.service.ts:185`                   | `enquiryFollowUp.findMany`             | Earlier lookup   | `findOne(organizationId, id)` throws 404 first                                                                                   |
| 48  | `enquiry/enquiry.service.ts:222`                   | `enquiry.update`                       | Earlier lookup   | enquiry locked and read by id and organization                                                                                   |
| 49  | `finance/deposit.service.ts:74`                    | `residentDeposit.findUniqueOrThrow`    | Earlier lookup   | deposit or booking locked by id and organization first                                                                           |
| 50  | `finance/deposit.service.ts:194`                   | `residentDeposit.update`               | Earlier lookup   | deposit or booking locked by id and organization first                                                                           |
| 51  | `finance/deposit.service.ts:300`                   | `residentDeposit.update`               | Earlier lookup   | deposit or booking locked by id and organization first                                                                           |
| 52  | `finance/finance.service.ts:505`                   | `invoice.update`                       | Earlier lookup   | `lockInvoice` (raw SQL with `organization_id`) or an organization-scoped payment read first                                      |
| 53  | `finance/finance.service.ts:846`                   | `invoice.findMany`                     | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 54  | `finance/finance.service.ts:853`                   | `invoice.count`                        | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 55  | `finance/finance.service.ts:973`                   | `payment.findUnique`                   | Earlier lookup   | original payment matched on id, organization and invoice just before                                                             |
| 56  | `finance/finance.service.ts:1000`                  | `invoice.update`                       | Earlier lookup   | `lockInvoice` (raw SQL with `organization_id`) or an organization-scoped payment read first                                      |
| 57  | `finance/finance.service.ts:1009`                  | `invoice.findUnique`                   | Earlier lookup   | `lockInvoice` (raw SQL with `organization_id`) or an organization-scoped payment read first                                      |
| 58  | `finance/finance.service.ts:1077`                  | `paymentReversal.findUnique`           | Earlier lookup   | payment read by `{ id, organizationId }` first                                                                                   |
| 59  | `finance/finance.service.ts:1094`                  | `invoice.update`                       | Earlier lookup   | `lockInvoice` (raw SQL with `organization_id`) or an organization-scoped payment read first                                      |
| 60  | `finance/finance.service.ts:1186`                  | `invoice.update`                       | Earlier lookup   | `lockInvoice` (raw SQL with `organization_id`) or an organization-scoped payment read first                                      |
| 61  | `finance/finance.service.ts:1254`                  | `invoice.update`                       | Earlier lookup   | `lockInvoice` (raw SQL with `organization_id`) or an organization-scoped payment read first                                      |
| 62  | `finance/finance.service.ts:1509`                  | `invoice.update`                       | Earlier lookup   | invoice taken from an organization-scoped query in the same method                                                               |
| 63  | `finance/finance.service.ts:1572`                  | `invoice.update`                       | Earlier lookup   | `lockInvoice` (raw SQL with `organization_id`) or an organization-scoped payment read first                                      |
| 64  | `finance/finance.service.ts:1611`                  | `invoice.findMany`                     | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 65  | `finance/finance.service.ts:1618`                  | `invoice.count`                        | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 66  | `finance/finance.service.ts:1619`                  | `invoice.aggregate`                    | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 67  | `finance/finance.service.ts:1624`                  | `invoice.aggregate`                    | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 68  | `finance/finance.service.ts:1674`                  | `invoice.aggregate`                    | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 69  | `finance/finance.service.ts:1688`                  | `invoice.aggregate`                    | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 70  | `resident/resident.service.ts:51`                  | `resident.findMany`                    | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 71  | `resident/resident.service.ts:57`                  | `resident.count`                       | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 72  | `resident/resident.service.ts:91`                  | `resident.update`                      | Earlier lookup   | `findOne` or a locked organization-scoped row first                                                                              |
| 73  | `resident/resident.service.ts:96`                  | `resident.update`                      | Earlier lookup   | `findOne` or a locked organization-scoped row first                                                                              |
| 74  | `resident/resident.service.ts:142`                 | `resident.update`                      | Earlier lookup   | `findOne` or a locked organization-scoped row first                                                                              |
| 75  | `resident-account/resident-account.service.ts:81`  | `residentSession.updateMany`           | Earlier lookup   | private `endAccess`; both callers first update the account by `(id, organizationId)`                                             |
| 76  | `resident-account/resident-account.service.ts:85`  | `residentOtpChallenge.updateMany`      | Earlier lookup   | private `endAccess`; both callers first update the account by `(id, organizationId)`                                             |
| 77  | `resident-account/resident-account.service.ts:112` | `residentAccount.findFirst`            | Global by design | mobile number is unique across organizations (database index); reveals that a number is in use                                   |
| 78  | `resident-account/resident-account.service.ts:221` | `residentAccount.findFirst`            | Global by design | mobile number is unique across organizations (database index); reveals that a number is in use                                   |
| 79  | `resident-auth/resident-access.ts:28`              | `residentOtpChallenge.updateMany`      | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 80  | `resident-auth/resident-auth.service.ts:121`       | `residentOtpChallenge.updateMany`      | Global by design | resident sign-in: account found by phone before any tenant is known; later writes use that account or a server-made challenge id |
| 81  | `resident-auth/resident-auth.service.ts:149`       | `residentOtpChallenge.update`          | Global by design | resident sign-in: account found by phone before any tenant is known; later writes use that account or a server-made challenge id |
| 82  | `resident-auth/resident-auth.service.ts:155`       | `residentOtpChallenge.updateMany`      | Global by design | resident sign-in: account found by phone before any tenant is known; later writes use that account or a server-made challenge id |
| 83  | `resident-auth/resident-auth.service.ts:208`       | `residentOtpChallenge.findFirst`       | Global by design | resident sign-in: account found by phone before any tenant is known; later writes use that account or a server-made challenge id |
| 84  | `resident-auth/resident-auth.service.ts:216`       | `residentOtpChallenge.updateMany`      | Global by design | resident sign-in: account found by phone before any tenant is known; later writes use that account or a server-made challenge id |
| 85  | `resident-auth/resident-auth.service.ts:229`       | `residentOtpChallenge.updateMany`      | Global by design | resident sign-in: account found by phone before any tenant is known; later writes use that account or a server-made challenge id |
| 86  | `resident-auth/resident-auth.service.ts:244`       | `residentOtpChallenge.updateMany`      | Global by design | resident sign-in: account found by phone before any tenant is known; later writes use that account or a server-made challenge id |
| 87  | `resident-auth/resident-auth.service.ts:255`       | `residentAccount.count`                | Global by design | resident sign-in: account found by phone before any tenant is known; later writes use that account or a server-made challenge id |
| 88  | `resident-auth/resident-auth.service.ts:259`       | `residentAccount.update`               | Global by design | resident sign-in: account found by phone before any tenant is known; later writes use that account or a server-made challenge id |
| 89  | `resident-auth/resident-session.service.ts:53`     | `residentSession.findUnique`           | Global by design | resident session found by token hash; later writes use that session's id                                                         |
| 90  | `resident-auth/resident-session.service.ts:108`    | `residentSession.updateMany`           | Global by design | resident session found by token hash; later writes use that session's id                                                         |
| 91  | `resident-auth/resident-session.service.ts:134`    | `residentSession.updateMany`           | Global by design | resident session found by token hash; later writes use that session's id                                                         |
| 92  | `resident-auth/resident-throttle.service.ts:25`    | `residentAuthThrottle.findMany`        | Global by design | throttle counters keyed by a hash of address or identifier                                                                       |
| 93  | `resident-auth/resident-throttle.service.ts:79`    | `residentAuthThrottle.updateMany`      | Global by design | throttle counters keyed by a hash of address or identifier                                                                       |
| 94  | `resident-history/resident-history.service.ts:223` | `auditEvent.findMany`                  | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 95  | `resident-history/resident-history.service.ts:230` | `auditEvent.count`                     | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 96  | `resident-self/resident-self.service.ts:77`        | `invoice.aggregate`                    | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 97  | `resident-self/resident-self.service.ts:111`       | `invoice.findMany`                     | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 98  | `resident-self/resident-self.service.ts:118`       | `invoice.count`                        | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 99  | `resident-self/resident-self.service.ts:129`       | `invoice.findFirst`                    | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 100 | `resident-self/resident-self.service.ts:148`       | `payment.findMany`                     | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 101 | `resident-self/resident-self.service.ts:155`       | `payment.count`                        | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 102 | `transfer/transfer-finance.service.ts:144`         | `transferFinanceReview.count`          | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 103 | `transfer/transfer-finance.service.ts:145`         | `transferFinanceReview.findMany`       | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 104 | `transfer/transfer-finance.service.ts:230`         | `transferFinanceResolution.findUnique` | Earlier lookup   | review read by `{ id: reviewId, organizationId }` first                                                                          |
| 105 | `transfer/transfer.service.ts:533`                 | `transfer.count`                       | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |
| 106 | `transfer/transfer.service.ts:534`                 | `transfer.findMany`                    | Explicit         | `where` is a variable or helper that carries `organizationId`                                                                    |

## Regression test

`apps/api/test/integration/tenant-isolation.integration.test.ts`: two organizations through the real HTTP application.
67 requests aim the second at the first one's records and must answer 404 from an existing route; its lists, filters and
reports must not mention them; the first organization's rows in every table with `organization_id` must be unchanged.
Removing one resident filter and one enquiry filter made it fail, confirming it detects such leaks.

**Not exercised by it:** transfer execution and preview, resolving transfer or correction finance reviews, resident-session
routes (covered by `resident-self` and `resident-document-isolation`), roles other than owner, and concurrency.
