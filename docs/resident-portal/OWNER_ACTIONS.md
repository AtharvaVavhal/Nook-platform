# Owner actions: resident portal and Renflair

Prepared 2026-11-26. **No decision below has been made for the owner. No message, provider request, approval patch, activation, production change, commit, push or deployment is authorized by this file.** Safe local engineering is complete to the extent described in the companion reports.

| Priority | Owner / dependency                                              | Exact action and required evidence                                                                                                                                                                                                                          | Current state                                         |
| -------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 1        | Authorized Nook owner + Renflair evidence                       | Supply genuine separate SUCCESS and ERROR observations, or authoritative WhatsApp API documentation. Use the prepared template; include redacted status/body, arrival, exact text, timing/expiry and documented error semantics. Never supply a key or OTP. | F1 BLOCKED                                            |
| 2        | Authorized scope owner (existing approvals name Atharva Vavhal) | Provide written approver/name/date/resolvable reference explicitly authorizing the exact narrow slice 5.3 change. Existing approvals do not authorize this slice. Keep global forbidden-word protections.                                                   | F2/5.3 BLOCKED; no patch applied                      |
| 3        | Authorized risk owner                                           | Complete and sign the existing [F4 record](RENFLAIR_OWNER_DECISIONS.md#3-credential-exposure-in-the-query-string-f4), selecting A or B and recording its conditions. Neither option chosen.                                                                 | F4 BLOCKED                                            |
| 4        | Provider/account owner                                          | Obtain dedicated-key/spend-alert/rotation/log-retention controls and written retry/idempotency/acceptance semantics; review six-digit and template/expiry support. Keep provider disabled until all gates hold.                                             | BLOCKED                                               |
| 5        | Engineering after evidence                                      | Implement only evidenced status/body acceptance, treat every unknown reply as failure, keep success/error evidence separate, add fixture-based contract tests, and update contract provenance. Then re-run all gates.                                       | READY FOR OWNER EVIDENCE, not an implemented contract |
| 6        | Repository/release owner                                        | Review scope and the 39 unrelated global ESLint errors plus root formatting policy/failures; preserve original evidence. The local `.env` must not enter a clean release checkout. Do not remove it from this preserved workspace merely to pass a guard.   | BLOCKED quality/release                               |
| 7        | Repository owner                                                | After review and explicit commit/push authorization, obtain hosted CI on the actual revision, including its pinned PostgreSQL image, capture safety and resident browser tests.                                                                             | NOT VERIFIED; nothing pushed                          |
| 8        | Database/operations owner                                       | Approve/review the actual production role matrix, migration procedure and ledger. Prove recoverable database backup/restore, production least privilege and monitoring before authorizing any production migration.                                         | BLOCKED; only disposable migrations executed          |
| 9        | Product owner                                                   | Decide whether announcements, notifications, resident self-edits or online payment collection are launch requirements. If so, approve a separate data/API scope; no placeholder implies availability.                                                       | MISSING / outside current approved read-only scope    |
| 10       | Release/security/operations owner                               | Independent review; real-origin cookie/CORS/CSP and sign-in validation; monitoring/alerts exercise; then explicit separate controlled-send and release authorization.                                                                                       | BLOCKED                                               |

## F1 handoff workflow (prepared, not executed)

Read [capture instructions](renflair-evidence/README.md), [the two-submission template](renflair-evidence/EVIDENCE-TEMPLATE.md), and source/tests in `scripts/qa/capture-renflair-response*.mjs`. Revision 3 passed 111 loopback-only safety checks; the original November 25 package is preserved unchanged. Success and error are separate owner actions and separate evidence. An invalid-key request is still an external request and was not made by the assistant. The owner must independently authorize any real request; this document is not that authorization.

A submission is incomplete if arrival, text, timing or expiry fields remain blank. An oversized response has its body withheld to prevent partial-secret disclosure and cannot establish the body contract. One sample is one observation, not a universal guarantee. A response cannot prove handset delivery without genuine owner arrival evidence or a documented delivery receipt.

## The two existing F4 options

**A:** obtain Renflair documentation for a safer POST/header/body credential method; engineering can then implement and test it from that documentation.

**B:** explicitly accept GET query-string exposure in writing, with a dedicated key, spend/balance limit and alert, rotation, provider log-retention/access terms, and completed signed decision record. `RESIDENT_RENFLAIR_QUERY_STRING_RISK_ACCEPTED` is only a technical switch after approval; it does not constitute approval. It remains unset by this work.

The repository's F4 is a credential-transport decision. No separate resident-facing A/B delivery-acknowledgement record exists in the reviewed source. No delivery acknowledgement has been chosen or enabled. Current UI copy states only that a code was requested.

## Local reproduction without external providers

Use Node 24.22.1/npm 11.6.2 and existing locked dependencies. Run tests in an environment without ambient database/provider credentials. Capture tests bind only loopback and enforce their own non-loopback tripwire. Resident browser tests launch Chrome and use synthetic local fixtures.

```sh
node scripts/qa/capture-renflair-response.test.mjs
npm test --workspace @nook/api
npm test --workspace @nook/resident
npm run test:browser --workspace @nook/resident
npm run typecheck
npm run build
node scripts/ci/check.js
```

For integration verification, inspect the existing `scripts/qa/phase4-disposable.mjs` runner first. It creates a new tmpfs local PostgreSQL container, refuses protected ports, uses generated ephemeral roles/passwords, validates disposable identity and verifies cleanup. The completed run used `NOOK_TIGHTEN=1`, a clean environment and only the locally cached PG17 image. Never substitute a development/shared/production DATABASE_URL or bypass the integration guard. Raw local logs and reproduction wrappers are preserved in the private snapshot directory.

## Preservation and deliverables

Before-change archive, manifests/status/patches, unchanged original owner package and final after-change archive are under `/private/tmp/nook-resident-closure-20261126T035110Z/`; see [preservation evidence](evidence/closure-2026-11-26/preservation.json) for final checksums. This is a local temporary directory; move a private copy to durable backup storage through an approved process before clearing temporary files. These archives contain private local configuration and must not be published or committed.

Read [engineering closure](RENFLAIR_CLOSURE_REPORT.md), [feature/security/testing completion](RESIDENT_PORTAL_COMPLETION_REPORT.md), and [production verdicts](RESIDENT_PORTAL_PRODUCTION_READINESS.md). No production-readiness percentage or implied provider approval is provided.

Database review should also retain the recorded Prisma warning for the composite `StayAssignment.transfer` SetNull relation. Runtime transfer deletion remains forbidden; do not change historical migrations or broaden DELETE rights to address it.
