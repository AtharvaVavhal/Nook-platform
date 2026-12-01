# Renflair WhatsApp integration: owner decisions, support request and implementation plan

Written 2026-11-25. Companion to `RENFLAIR_WHATSAPP_ADAPTER.md` (status, evidence, unknowns).

**Nothing here activates Renflair, sets a credential, sends a message, deploys, commits or pushes.** Each decision below is the
owner's; none is recorded as made until the owner records it in this document or in writing.

## 1. Where the integration stands

| Blocker                   | State                                                                                                                                                                                                                                  |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 provider contract      | **IMPLEMENTED FROM OBSERVED EVIDENCE (2026-11-27).** The success contract accepts only HTTP 200 + valid JSON with `status === "SUCCESS"` (exact match). HTTP 2xx alone is insufficient. Provider acceptance does not guarantee handset delivery. Written contract from Renflair still preferred for production. |
| F4 credentials in the URL | **OPEN: OWNER DECISION REQUIRED** (section 3). No safer method is documented.                                                                                                                                                          |
| F2 scope slice 5.4        | **APPROVED 2026-11-30** by Atharva Vavhal (section 4): an exact-file exception for the two adapter file names only. It does not authorize activation, real delivery, credentials, acceptance of the F4 risk or deployment.             |
| F3, F5, F6, F7            | Remediated and re-verified in this task (35 adapter tests, bounded retries, no retry after timeout, response-body cleanup, environment safeguards, fail-closed behaviour).                                                             |

## 2. Provider contract: evidence and the support request

### What was searched (2026-11-25), and what it found

Only public documentation was read; no Renflair API endpoint was called.

- Web searches (several angles, including restricted to `renflair.in` and `renflair.com`) returned no Renflair WhatsApp API reference.
- `https://renflair.in/OTP_API_DOCUMENTATION.pdf`: SMS OTP only (`sms.renflair.in/V1.php`; four-digit OTP; credentials in the query string; the
  PHP example reads `status` and `message` but gives no values).
- `https://renflair.in/sms-gateway.php`: the same SMS API; its samples show a voice variant (`V2.php`); response format, error codes, limits and
  OTP length are "not stated".
- `https://renflair.in/` and `https://renflair.in/wp-otp.php`: marketing text for a WhatsApp OTP API; the product page returned an empty page.
- `https://renflair.in/ai-bot/`: its "Download API Documentation" link is for a different product (an AI chat API), not WhatsApp OTP.
- The only contact route stated for API questions is the general support address shown on the site.

**Update, owner-provided material (2026-11-25):** the owner supplied screenshots of Renflair's own `wp-otp.php` documentation panel and
the vendor sample archive. They evidence the endpoint, GET, the four parameters (including `COUNTRY=91`), the 10-digit phone, six-digit
codes (the sample generates `rand(111111,999999)`) and query-string credentials (details in `RENFLAIR_WHATSAPP_ADAPTER.md`, section 2).
They do **not** document the success or error responses (the sample echoes the raw reply and never reads a field), the status semantics,
limits, acknowledgement, the template's expiry wording, idempotency or log retention.

**Conclusion: the response contract is implemented from observed evidence (2026-11-27).** It accepts only HTTP 200 + valid JSON with `status === "SUCCESS"` (exact match). HTTP 2xx alone is insufficient. Provider acceptance does not guarantee handset delivery. A written contract from Renflair is still preferred for production use.

### A faster way to see the real replies (the owner's own action, optional)

The documentation page has a **"Test Your API"** button. If the owner chooses to use it, with a number the owner holds, it will send one
real WhatsApp message (about ₹0.12) and may show the reply. Copying the **exact reply text** for one success (and, if the tool allows,
one failure such as a wrong key) would give the engineer an observed example. Rules: do not paste the API key anywhere; an observed
reply is evidence, not a written guarantee, so the written confirmation below is still wanted. The assistant has not used and will not
use this tool.

**Preferred alternative: the capture tool (version 2, revision 2).** The owner package (kept outside the repository) contains
`capture-renflair-response.mjs`, an owner-run script that makes one request and saves the reply as **observed evidence** with the key,
the number and the code redacted. It reads the key only from the environment (trimmed) and refuses any argument that could carry a
secret, refuses documentation, support and placeholder numbers, needs the last four digits of the destination to be retyped before it
sends, refuses any host except the official one (a loopback test server needs an explicit test-only switch), never follows redirects,
never overwrites a capture, redacts the key in every URL, JSON and escape form it could be echoed in, and refuses to write the file at
all if a final self-check still finds a secret. Its output is labelled (`evidence: observed`, the intent of the request, a `limits`
list, and an `ownerReport` that differs for the success and the error observation). It has 104 local checks behind a network tripwire
and has never contacted Renflair. `EVIDENCE-TEMPLATE.md` in the package says exactly what the owner provides, as two separate
submissions. The owner reviews the source and tests, then runs it independently after explicitly authorizing the real send. The
assistant has not run it and will not.

### Evidence rules for completing F1

The response validator is built only from one of these, and nothing else:

1. **Renflair's written official API contract** (a document or a written reply from Renflair), or
2. **redacted, owner-captured replies, labelled observed evidence**.

Rules that follow:

- A **success** capture and an **error** capture are separate evidence. If only one is supplied, only that one is implemented; the
  other stays "unverified" and the adapter treats every other reply as a failure. Never claim both are verified from one.
- An observed reply is **one observation**, not a guarantee. Where it differs from a later written contract, the contract wins.
- **Provider acceptance is not WhatsApp delivery.** A reply can at most show that Renflair accepted the request. Delivery is shown only
  by the owner's own report that the message arrived (the `ownerReport` section), or by a delivery receipt Renflair documents.
- Without real evidence the slot stays `null`, the adapter stays fail-closed (`PROVIDER_CONTRACT_UNVERIFIED`) and `SENT` is never recorded.

### Support request (for the owner to send; nothing was sent)

> Subject: Written API specification needed for the Renflair WhatsApp OTP API (V1.php)
>
> Hello Renflair team,
>
> We are integrating your WhatsApp OTP API (`whatsapp.renflair.in/V1.php`, parameters `API`, `PHONE`, `OTP`, `COUNTRY`) using the
> documentation page and sample code on renflair.in. To handle results correctly we need the **official written specification** (a
> document or a written reply from support) for the points the page does not state. Please do not send a live API key or test messages;
> we only need documentation.
>
> 1. The **exact successful response**: HTTP status and full body, with an example.
> 2. The **exact error responses** (HTTP status and body) for: invalid key, invalid number, insufficient balance, rate limit, an
>    unsupported OTP value, and an internal error.
> 3. What **HTTP 2xx, 4xx, 429 and 5xx** mean for this API.
> 4. What a success response **acknowledges**: accepted by Renflair, handed to WhatsApp, or delivered to the handset? Are there delivery
>    receipts or a status endpoint?
> 5. Please **confirm in writing that a six-digit numeric code is supported**. Your sample script generates six digits, while the page's
>    examples show four and five.
> 6. The **message template**: can the wording state an expiry, and where is "appname" configured?
> 7. **Rate limits and request limits**, and how they are signalled.
> 8. **Idempotency and duplicate sends**: does a repeated request send a second message? Is there a request id or de-duplication window?
> 9. **Timeouts**: typical and maximum response time, and your retry recommendation after a timeout.
> 10. Is a **POST request with a header or body credential** supported? The page shows only the query string.
> 11. Your **log retention and access policy** for request URLs, which contain the key, the number and the code.
> 12. How **API keys** are issued, rotated and revoked, and whether **spend limits or balance alerts** can be set per key.
>
> Thank you.

When a reply or document arrives, store it (outside the repository if it contains anything private) and give it to the engineer; the
implementation plan in section 5 starts from it.

## 3. Credential exposure in the query string (F4)

### Finding

The only documented Renflair API (SMS) sends the **API key, the phone number and the OTP in the GET query string** (`?API=…&PHONE=…&OTP=…`).
No POST, header or body credential is documented for either product. The WhatsApp adapter uses the same shape. The request format has
not been changed, and must not be without official documentation.

### Risk assessment

| Item                           | Exposure                                                                                                                   | Mitigation in Nook today                                                                                                        | Outside Nook (owner action)                                                                |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| API key in provider/proxy logs | The full URL is in any access log along the path, and a leaked key lets anyone send messages at the account's cost.        | URL exists only inside the adapter; never logged; every error drops it (tested); the logger redacts a field named like the key. | Ask Renflair (request item 14) whether and how long URLs are logged and who can read them. |
| Phone-number exposure          | The national number is in the same logs.                                                                                   | Only a masked number is ever logged by Nook.                                                                                    | Same question to Renflair; review their privacy terms for personal data.                   |
| OTP exposure                   | The code is in the same logs. It is useful only for its five-minute life, and only with the number.                        | Codes are single-use, expire in 5 minutes, newest code only, 5 attempts, rate limits.                                           | Same question to Renflair.                                                                 |
| HTTPS transport                | In transit the URL is protected by TLS; the host is fixed and redirects are refused, so the key cannot go to another host. | Fixed `https://` host, `redirect: 'error'`, TLS verification on (tested).                                                       | None.                                                                                      |
| Application logging            | Any future code that logs the request or an error `cause` could leak all three.                                            | No logging in the adapter (a test scans its source); errors carry only a kind and a short code; tests embed the URL in errors.  | Keep the tests; review changes to this file.                                               |
| Key rotation                   | A key in a query string is more likely to leak than a header key.                                                          | The key is read from the environment only.                                                                                      | Rotate on a schedule and after any suspected exposure; keep a rotation runbook.            |
| Dedicated key                  | A shared key widens the blast radius.                                                                                      | Not enforceable in code.                                                                                                        | Issue a key used only for Nook.                                                            |
| Spend limits                   | A leaked key can run up cost.                                                                                              | Per-number and per-address rate limits and at most two attempts per request.                                                    | Set a spend or balance limit and alerts on the Renflair account (request item 15).         |
| Provider log retention/access  | Unknown (not documented).                                                                                                  | None.                                                                                                                           | Obtain the policy in writing (request item 14) before accepting Option B.                  |

### Recommendation

**Recommend Option A (POST/header/body authentication).**  
Query-string credentials are a known security anti-pattern: the full URL (key, PII, OTP) appears in provider, proxy, CDN, and load-balancer access logs outside Nook's control. A leaked key allows unauthorized message sending at the account's expense. Option A eliminates this exposure entirely by moving credentials out of the URL. The support request in `RENFLAIR_SUPPORT_REQUEST.md` item 10 explicitly asks Renflair whether a POST/header/body alternative exists.

If Renflair documents only the GET query-string method, **Option B may be accepted only with all five safeguards below in place and evidenced.**

### The decision (owner chooses one; neither is recorded as made)

**Option A: obtain and use a documented safer authentication method.** Ask Renflair (request item 2 in `RENFLAIR_SUPPORT_REQUEST.md`). If they document a POST request with a header or body credential, the adapter's request is changed to it (implementation plan, step 1), and the query-string exposure disappears. This needs the contract from section 2.

**Option B: accept the documented GET query-string risk.** Only with **all** of these in place and recorded:

1. a dedicated API key used only for Nook;
2. a spend or balance limit and an alert on the Renflair account;
3. a rotation policy (a schedule, and immediately after any suspected exposure);
4. Renflair's written statement of how long request URLs are retained and who can access them, reviewed by the owner;
5. the owner's written acceptance that the key, the number and the one-time code travel in a query string. In code this is the
   explicit switch `RESIDENT_RENFLAIR_QUERY_STRING_RISK_ACCEPTED=1`, which real requests require in every environment; it is set only
   after the owner has recorded this decision, and removed if Option A is later adopted.

### Final decision record (to be completed by the owner, not by an assistant)

**The acknowledgement variable is not the approval.** `RESIDENT_RENFLAIR_QUERY_STRING_RISK_ACCEPTED=1` is only a technical switch that
stops real requests being possible by accident. It records nothing, proves nothing and approves nothing. It may be set **only after**
every row below is completed and the owner has signed the decision. Setting it without this record is a breach of this decision, however
the start-up behaves. An assistant must never fill in this record or set the variable.

| Field                              | Value (leave blank until true) |
| ---------------------------------- | ------------------------------ |
| Option chosen (A or B)             |                                |
| Decided by (full name)             |                                |
| Date (YYYY-MM-DD)                  |                                |
| Written reference for the decision |                                |

**If Option A:** the row "Documented mechanism" below is completed and the engineer changes the request to it. The acknowledgement variable
and its configuration gate are then removed, and a new record is made for the new mechanism.

| Option A requirement                                                          | Evidence (a reference, never a secret) |
| ----------------------------------------------------------------------------- | -------------------------------------- |
| Renflair's written statement of the supported POST/header/body authentication |                                        |

**If Option B:** all five safeguards must be in place, each with evidence. Evidence is a reference (a document, a ticket, a screenshot
of a setting), **never the key itself**.

| #   | Safeguard                                                                                   | In place (yes/no) | Evidence reference | Date |
| --- | ------------------------------------------------------------------------------------------- | ----------------- | ------------------ | ---- |
| 1   | A dedicated Renflair API key used only for Nook (label or id, not the value)                |                   |                    |      |
| 2   | A spend or balance limit and an alert on the Renflair account (amount, who is alerted)      |                   |                    |      |
| 3   | A key-rotation policy (schedule, and immediately after any suspected exposure; who rotates) |                   |                    |      |
| 4   | Renflair's written statement of how long request URLs are retained and who can access them  |                   |                    |      |
| 5   | The owner's signed acceptance that the key, number and code travel in a URL query string    |                   |                    |      |

Until this record is complete, Renflair stays unactivated and `RESIDENT_SMS_PROVIDER` stays `disabled`.

## 4. Scope slice 5.4: the exact approval (F2)

### The rule being asked to change

`scripts/verify_phase_scope.py` rule S6 scans the file names under `apps/api/src` (and the schema, SQL and routes) for `forbiddenWords`.
`whatsapp` is one of them, so `resident-auth/sms/renflair-whatsapp.provider.ts` fails S6, the first gate in the `quality` CI job. The file
is not renamed, and the guard is not weakened. `scripts/ci/test-files.json` only lists unit-test files to run; it is not part of this decision.

### Two ways to approve, and the recommendation

| Variant                  | What it adds                                                                                                                                                             | Reach                                                                                                                                                                                                                                   |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Narrow (recommended)** | Slice 5.4 (empty lists, no vocabulary) **plus** the exact token `whatsapp` in `allowedIdentifiers`, the mechanism slice 5.2 used for the single token `_api_v1_me_rent`. | Only the exact standalone token `whatsapp`. Compound names such as `whatsapp_messages`, `whatsappTemplate` or `send_whatsapp_otp` stay forbidden (tested). Follows the repository's own precedent of "no general vocabulary exception". |
| Vocabulary               | Slice 5.4 with `"allowsVocabulary": ["whatsapp"]`.                                                                                                                       | The guard takes the union of approved slices' vocabulary, so any token containing the word is allowed everywhere S6 looks (files, schema, SQL, routes). Other rules (S2, S3, S8) still need their own approvals.                        |

Both variants: add **no** model, enum, table, function, extension, route, type or dependency; leave every other slice, `forbiddenWords`, the
dependency baselines and the guard's rule code byte-identical; and keep the approval load-bearing (a pending slice, a blank approver or
date, or a broken `ref` fails S11).

### Validated in throwaway copies of the repository (the real manifest and tests are untouched)

- Each variant: scope guard **18/18**; the guard's unit tests **67/67** (65 existing plus 2 new); both prettier-clean.
- Existing protections kept: `ledger`, `kyc`, `settlement` and `aadhaar` stay forbidden; `payment` and `invoice` were already approved by
  earlier slices and are unchanged; removing the exception fails S6 again.
- Three edits in each package: (1) `scripts/phase_scope.json`; (2) the new doc added to the guard tests' fixture file list (without it, 44
  tests fail, because the fixture trees cannot resolve the slice `ref`); (3) the test "words beyond the approved slices stay forbidden"
  no longer lists `whatsapp` (the approval changes exactly that premise) and two new tests keep the coverage.

### How the approval is applied (after the owner approves)

The package lives outside the repository, so that nothing is applied by accident: two patch templates with approver and date
placeholders and a script, `apply-slice-5.3-approval.sh`. The script **refuses** missing, future or
placeholder-looking approval details (the scope guard cannot tell a placeholder from a person), applies only the two scope files and this
record, runs the guard and its tests, **reverts itself on any failure**, and **never commits or pushes**.

### Approval record (to be completed by the owner)

| Field                 | Value                                                                                                                                                                                                                                                                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scope approved        | Slice 5.4: temporary `renflair-whatsapp` provider adapter for resident one-time codes, behind the existing provider-independent SMS interface. No table, route, model, dependency or general vocabulary. Fails closed until the provider's response contract is documented. Not activated.                                                                     |
| Variant               | Path-scoped, stricter than the two variants above: slice 5.4 with `allowsFileIdentifiers` limited to the two exact file names `resident-auth/sms/renflair-whatsapp.contract.ts` and `resident-auth/sms/renflair-whatsapp.provider.ts`. The token `whatsapp` stays forbidden everywhere else, and no `allowedIdentifiers` or `allowsVocabulary` entry is added. |
| Approver              | Atharva Vavhal                                                                                                                                                                                                                                                                                                                                                 |
| Approval date         | 2026-11-30                                                                                                                                                                                                                                                                                                                                                     |
| Written authorization | This record (`docs/resident-portal/RENFLAIR_OWNER_DECISIONS.md#4-scope-slice-54-the-exact-approval-f2`), entered from the owner's written approval of 2026-11-30.                                                                                                                                                                                              |

Approving this scope does **not** authorize activating the provider, configuring a credential, sending a message, real one-time-code delivery, production credentials, accepting the F4 query-string risk (section 3 stays unsigned) or deploying. Those need
the separate authorization in section 6.

## 5. Implementation plan once the contract and the decisions exist

Smallest plan. Every contract-specific step waits for the documented contract; none is guessed.

| #   | Step                                   | Change                                                                                                                                                                                                                                    | Depends on                      |
| --- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| 1   | Contract-specific request construction | Set the endpoint, method, authentication (Option A or B), parameter names and phone format in `renflair-whatsapp.provider.ts` exactly as documented; drop `COUNTRY` unless documented.                                                    | Contract items 1-4; decision F4 |
| 2   | Strict documented success parsing      | Implement `RenflairResponseContract.isAccepted` from the documented success body and status only; set `RENFLAIR_WHATSAPP_CONTRACT` in `renflair-whatsapp.contract.ts` (the isolated implementation point); anything else stays a failure. | Contract item 6                 |
| 3   | Strict error-response parsing          | Map each documented error to a permanent or transient failure code (invalid key, invalid number, balance, rate limit, server error); an unknown body stays `PROVIDER_RESPONSE_UNCONFIRMED`.                                               | Contract items 7-8              |
| 4   | Correct delivery status recording      | Keep `SENT` only when `isAccepted` is true; if the documented success means "accepted, not delivered", record that wording; do not claim delivery.                                                                                        | Contract item 9                 |
| 5   | OTP length compatibility               | If six digits are not accepted, stop (do not change Nook's six-digit policy to fit a provider) and escalate to the owner; if accepted, keep the six-digit check.                                                                          | Contract item 5                 |
| 6   | Rate-limit handling                    | Map the documented rate-limit signal to a transient failure with the documented back-off; keep Nook's own per-number and per-address limits.                                                                                              | Contract item 10                |
| 7   | Timeout and retry handling             | Keep two attempts at most and no retry after a timeout unless the provider documents idempotency (item 12); adopt a documented request-id if one exists.                                                                                  | Contract items 12-13            |
| 8   | Duplicate-delivery protection          | If an idempotency key exists, send it on both attempts; otherwise keep the documented residual risk (at most two identical-code messages).                                                                                                | Contract item 12                |
| 9   | Regression tests                       | Replace the "contract is null" test with tests built from the documented examples (a success, each documented error, empty and malformed 2xx); keep the 35 existing protections.                                                          | Steps 1-8                       |
| 10  | Updated provider documentation         | Update `RENFLAIR_WHATSAPP_ADAPTER.md` (status table, unknowns, retry policy) and the runbook; record the evidence source and date.                                                                                                        | Steps 1-9                       |

Then run the verification gates (focused and related tests, the full API suite, `scripts/ci` tests, the three TypeScript checks, ESLint,
Prettier, the scope guard and its tests, and the PG17 integration job on a pushed commit). Hosted CI counts only when it has actually run
on the pushed commit with the owner's authorization.

## 6. Gate before any controlled live test

A controlled test is eligible for **authorization** only when all of these are true, and it still needs the owner's explicit, separate
authorization for one send:

1. The contract is documented in writing and the implementation plan (section 5) is done, with tests built from the documented examples.
2. The F4 decision is recorded (section 3), any Option B conditions are in place, and `RESIDENT_RENFLAIR_QUERY_STRING_RISK_ACCEPTED=1` is set deliberately in that environment.
3. Slice 5.4 is approved (section 4, approved 2026-11-30) and a hosted CI run, including the PG17 integration job, has passed on the pushed commit.
4. A dedicated key is set only in the hosting platform of a disposable, non-production preview, with a spend limit on the account.
5. In development, `RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT=1` is set deliberately.
6. The owner holds the test number and has authorized one send, to check the six-digit code, the message wording and expiry, that real
   success and error responses match the documentation, and that a failed send is recorded as `FAILED`.

Until then Renflair stays unactivated and `RESIDENT_SMS_PROVIDER` stays `disabled`.
