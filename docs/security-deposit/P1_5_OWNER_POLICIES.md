# P1.5 v1 owner-approved policies

Source: explicit owner instruction in this implementation conversation, 2026-11-28.
The owner stated: “I explicitly approve all seven pending Nook P1.5 v1 business policies exactly as proposed in the business decision gate.”

| Policy | Approved decision |
| --- | --- |
| Partial collection | Allowed |
| Partial deduction | Allowed |
| Partial refund | Allowed |
| PROPERTY_MANAGER deductions | Allowed with mandatory reason |
| Completed refund recording | OWNER only |
| Requirement changes | Before the first financial transaction only |
| Recollection following deduction/refund | Prohibited in v1 |
| Deposit accounts | One per booking |

Implementation scope: two new tables, three transaction types, booking-derived resident/admission,
append-only history, service-owned atomic summaries and existing locks/idempotency/authorization.
No production access, deployment, commit, push or provider activation is authorized.

## Implementation checklist

- Additive Prisma models/migration; preserve all historical migration bytes.
- Positive exact transaction amounts; nonnegative requirement; collection and disposal bounds.
- Tenant-qualified deposit, booking and actor-membership references; immutable history.
- Five staff API endpoints; transactional locks, authorization reload, idempotency and audit.
- Booking detail panel using existing UI components; OWNER-only refund action.
- Synthetic disposable PostgreSQL, accounting/security/concurrency/regression tests.
- Prisma/typecheck/lint/build/frontend tests and evidence-backed closure report.

Summary equality is enforced by the trusted application transaction and reconciliation checks;
it is not a database-enforced cross-table invariant. Database CHECKs enforce row-level bounds.
