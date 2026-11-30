# Renflair WhatsApp OTP adapter (temporary): status, evidence, risks and what is still needed

Written 2026-11-25. Scope: the `renflair-whatsapp` resident OTP delivery adapter
(`apps/api/src/resident-auth/sms/renflair-whatsapp.provider.ts`). This document does **not** authorize activating the provider,
configuring credentials, sending a message, deploying or going live. Those need separate, explicit owner authorization.

## 1. Status: four different facts

| Fact                   | State   | Meaning                                                                                                                                    |
| ---------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Adapter implemented    | **Yes** | The request, timeout, redirect, response-reading and error-mapping code exists and is tested with fake network calls only.                 |
| Provider configured    | **No**  | No credential is set anywhere. Selecting it needs `RESIDENT_SMS_PROVIDER=renflair-whatsapp` plus a key (section 8).                        |
| Provider activated     | **No**  | Nothing has been deployed or switched on.                                                                                                  |
| Live delivery verified | **No**  | No request has ever been sent to Renflair from this project. The response contract is implemented from **observed evidence (2026-11-27)**. |

**Contract implemented from observed evidence (2026-11-27):** Two owner-captured replies from `whatsapp.renflair.in/V1.php` (capture tool revision 3):

- Valid key: HTTP 200 `{"message":"Message Successfully Delivered","status":"SUCCESS"}`
- Invalid key: HTTP 200 `{"message":"INCORRECT API KEY","status":"FAILED"}`

The contract accepts **only HTTP 200 + JSON with `status === "SUCCESS"`**. Everything else is rejected. This is **observed evidence, not Renflair's written contract** — it is ONE observation per case. Success means Renflair ACCEPTED the request; it does NOT prove WhatsApp delivery. The owner separately reported `messageArrivedOnWhatsApp=true` for the valid case.

The adapter **fails closed** when the contract is not satisfied: with an unconfirmed response it refuses to send and reports `PROVIDER_RESPONSE_UNCONFIRMED` (or `PROVIDER_CONTRACT_UNVERIFIED` if the contract is explicitly set to `null`). Selecting it without owner authorization delivers nothing.

## 2. What Renflair documents (evidence, read 2026-11-25)

Public, static pages and owner-provided material were read. No API endpoint of Renflair was called.

| Source                                                       | What it contains                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `https://renflair.in/OTP_API_DOCUMENTATION.pdf` (2023)       | **SMS** OTP API only. Request URI `https://sms.renflair.in/V1.php`, a cURL/PHP GET. Parameters `API` (the key, "provided in the Profile Section"), `PHONE` ("10 Digits Valid Indian Phone Number Without country Code +91") and `OTP` ("the OTP massage as **4 Digits** number"). The PHP example decodes a JSON reply and reads `status` and `message`, **but never states what those fields contain on success or on error.** No POST, header or body credentials. |
| `https://renflair.in/` (home page)                           | Marketing only: a "WhatsApp OTP API" at "₹0.12 / MSG", "No Meta Registration Needed", "OTP & Utility Messages". No endpoint, parameter, authentication or response format.                                                                                                                                                                                                                                                                                           |
| `https://renflair.in/wp-otp.php` (the WhatsApp product page) | Returned an empty page when fetched.                                                                                                                                                                                                                                                                                                                                                                                                                                 |

### Owner-provided Renflair material (received 2026-11-25)

The owner supplied two screenshots of Renflair's own documentation page `renflair.in/wp-otp.php` (the "API DOCUMENTATION" panel for the
WhatsApp OTP API, with "Test Your API" and "Download Sample Code") and the vendor's sample archive `TEST-WHATSAPP-OTP-PHP-SCRIPT (2).zip`
(four PHP files and a readme, dated 2024-12-14). The archive was extracted into a new directory and only read: no PHP was run and no
request was made. A key-like token in it was masked and is not copied anywhere in this repository. If either the screenshots or the
archive hold a real account key, treat that key as exposed and rotate it.

| Item                     | What the material shows                                                                                                                                                                                                             |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Endpoint and method      | `https://whatsapp.renflair.in/V1.php`, a plain GET through cURL (page and sample `send-otp.php`).                                                                                                                                   |
| Parameters               | `API`, `PHONE`, `OTP` and `COUNTRY`, in that order, all in the query string (page and sample).                                                                                                                                      |
| Phone                    | A 10-digit national number with `COUNTRY='91'` (the page's example is `9876543210`). The sample forwards the raw form input without validating it.                                                                                  |
| OTP length               | The sample generates its code with `rand(111111,999999)`: **six digits**. The page's examples show `$OTP=1234` and the message "OTP Code : 12345": inconsistent, and no limit is stated. This is evidence, not a written guarantee. |
| Authentication           | The API key as the `API` query parameter. No POST, header or body credential is shown.                                                                                                                                              |
| Message                  | "OTP Code : 12345. This is your OTP code for appname. For Security, do not share the code." No expiry wording. The app name is not a request parameter.                                                                             |
| Response                 | The sample runs `json_decode($resp)` and `echo $resp`, but never reads a field and redirects whatever the outcome. **The success and error bodies are not documented.**                                                             |
| Other endpoints (unused) | `recharge-successful.php` and `payment_reminder.php` (utility templates).                                                                                                                                                           |

Searched again on 2026-11-25 (blocker-resolution pass): web searches from several angles, `https://renflair.in/sms-gateway.php` (SMS only;
response format, errors, limits and OTP length "not stated") and `https://renflair.in/ai-bot/` (its API document is for an AI chat product).
**No Renflair WhatsApp API documentation was found anywhere.** The support request to send is in `RENFLAIR_OWNER_DECISIONS.md`, section 2.

## 3. What is now evidenced, and what is still unknown

**Now evidenced** by the owner-provided material (section 2). This is static evidence from Renflair's own page and sample, not a live
test and not a written contract:

1. The host and path `https://whatsapp.renflair.in/V1.php`, called with a GET.
2. The parameters `API`, `PHONE`, `OTP` and `COUNTRY`, and `COUNTRY=91` with a 10-digit national number. The adapter's request construction
   matches the official sample's URL exactly, parameter order included (a test pins the whole query string).
3. The key travels in the query string; no safer method is shown (section 6).
4. Six-digit codes are what the vendor's own sample sends. The earlier worry that only four digits are accepted is **not supported** for
   the WhatsApp endpoint, but a written confirmation is still wanted.

**Still unknown** (not documented in anything we have, so not assumed):

1. **The success response** and **every error response** (what the reply body contains, and the HTTP status semantics). This is what
   keeps F1 blocked: without it, "the provider accepted the message" cannot be told from "the provider answered".
2. **Rate limits, balance handling, delivery acknowledgement** (does success mean accepted by Renflair, by WhatsApp, or delivered?).
3. **The message wording.** It is Renflair's template ("OTP Code : … This is your OTP code for appname. For Security, do not share the
   code."). It states no expiry, so the portal's "expires in 5 minutes" is not conveyed by the message; where "appname" is set is unknown.
4. **Idempotency.** There is no documented way to make a repeated request safe.
5. **Timeouts and retry guidance**, **log retention and access**, and **key issue, rotation and spend limits**.
6. **A written statement** that six-digit codes and the query-string authentication are supported and intended.

## 4. How the adapter behaves now

- **Phone**: only `+91` followed by a 10-digit mobile starting 6-9 is accepted; the national number is sent. Anything else is
  `MESSAGE_INVALID`, with no request.
- **Code**: the message must contain exactly one standalone six-digit number; five, seven or eight digits, two numbers, or none are
  `MESSAGE_INVALID`. Leading zeros are accepted.
- **Contract implemented from observed evidence (2026-11-27)**: accepts **only HTTP 200 + JSON with `status === "SUCCESS"`**.
  - With a valid capture response: `send` returns `SENT`.
  - With an invalid capture response (`status: "FAILED"`): `send` throws permanent `PROVIDER_RESPONSE_UNCONFIRMED`.
  - With non-200, empty, malformed, or wrong status: `send` throws permanent `PROVIDER_RESPONSE_UNCONFIRMED`.
  - With the contract explicitly set to `null`: `send` throws `PROVIDER_CONTRACT_UNVERIFIED` before any request.
- **One GET**, redirects refused, a bounded read of the 2xx body (4 KiB), and acceptance only if the contract says so.
- **HTTP statuses**: 4xx permanent; 429 and 5xx transient; all `PROVIDER_REJECTED`. Response bodies of failures are cancelled unread.
- **Errors** carry only a kind and a short code. The key, the number, the code and the URL never appear in an error, a stack, a cause,
  a delivery result or a log line (tested against errors that embed the whole URL).
- **No fallback**: a failure never calls another provider. An unknown provider name is rejected at start-up; the factory's own default is
  the disabled adapter, which fails permanently.

## 5. Contract status (F1)

**Implemented from observed evidence (2026-11-27):**

- `RenflairResponseContract.isAccepted` implemented in `renflair-whatsapp.contract.ts:31-43`.
- **Documented success contract (reconciled with implementation):**
  1. HTTP status **must be 200** (not just any 2xx).
  2. Response **must be valid JSON**.
  3. `status` field **must equal exactly `SUCCESS`** (case-sensitive exact match).
  4. **HTTP 2xx alone is insufficient** — only 200 with the exact JSON structure is accepted.
  5. **Provider acceptance does not guarantee handset delivery** — `status: "SUCCESS"` means Renflair accepted the request; delivery is not confirmed.
- Rejects: non-200, non-JSON, empty, `status !== "SUCCESS"` (including `"FAILED"`, `"success"`, missing, etc.).
- Tests built from the two captured replies (valid and invalid-key) in `resident-renflair-whatsapp.rules.test.ts`.

**Still blocked for production:** This is observed evidence (ONE real request per case), not Renflair's written contract. A written contract from Renflair is still preferred for production use. The owner-provided capture files are stored outside the repository. If a written contract arrives, it replaces the observed evidence implementation.

## 6. Credentials in the query string (F4): risk and the decision needed

The only documented Renflair API (SMS) takes the **API key, the phone number and the OTP in the GET query string**. For WhatsApp the
adapter does the same. No POST, header or body alternative is documented, so the request format was **not** changed.

Exposure while this holds:

- The full URL (key, number, one-time code) exists in Renflair's and any intermediary's access logs, and in proxy or CDN logs on the
  path to them. Nook cannot control or see those.
- In Nook, the URL exists only inside the adapter. It is never logged; every error drops it; the logger redacts a field named like the
  key; the runtime configuration is never logged. These are covered by tests.
- The host is fixed HTTPS and redirects are refused, so the key cannot be sent to another host through a redirect.
- A leaked key lets anyone send messages at the account's cost until it is rotated. A leaked one-time code is useful only inside its
  five-minute life and only to someone who also knows the number.

**Owner decision required (do not treat as accepted):** the owner either (a) obtains a documented POST/header option from Renflair and
the adapter is changed to use it, or (b) explicitly accepts, in writing, that the key, number and code travel in a query string, with
these mitigations: a dedicated key used only for Nook; a spend or balance limit on the account; rotation after any suspected exposure and
on a schedule; and a review of Renflair's logging and data-handling terms. The risk assessment and the decision record are in
`RENFLAIR_OWNER_DECISIONS.md`, section 3.

## 7. Retries and duplicate delivery (F7)

- Revalidated 2026-11-27: this adapter permits **one attempt only**. Both `retryOnTimeout` and `retryOnTransient` are false.
- A timeout, dropped connection, 5xx or 429 cannot establish that the request was never accepted. No verified idempotency or safe retry
  contract exists, so repeating a request automatically could cause a duplicate message or charge.
- Other providers retain the dispatcher's existing bounded retry policy. Changing Renflair's policy needs provider evidence and tests.
- An uncertain result invalidates the challenge and returns the existing generic response. A message may still arrive with an unusable
  code; acceptance and delivery remain unknown. A resident can request another code after the 30-second cooldown, subject to throttles.
- Tests that inject a response contract must also inject a transport distinct from global `fetch`; a fixture cannot select the default
  network transport accidentally. The production factory supplies neither override and the real contract remains `null`.

## 8. Environment policy (F7)

| `APP_ENV`     | `renflair-whatsapp`                                                                                  | `mock`                               |
| ------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------ |
| `test`        | **Refused** at configuration and again in the factory: automated runs never use a live provider.     | Allowed (silent; no code is logged). |
| `development` | Refused unless `RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT` is exactly `1`, plus the key.           | Allowed (logs the preview line).     |
| `production`  | Intentional: `RESIDENT_SMS_PROVIDER=renflair-whatsapp` **and** `RESIDENT_RENFLAIR_WHATSAPP_API_KEY`. | **Refused.**                         |

**Owner acceptance of the query-string risk.** In **every** environment that allows it, `renflair-whatsapp` also needs
`RESIDENT_RENFLAIR_QUERY_STRING_RISK_ACCEPTED` set to exactly `1`. It is the code-level form of the owner's Option B decision
(`RENFLAIR_OWNER_DECISIONS.md`, section 3): the documented request puts the key, the number and the code in a URL query string, so real
requests must not be possible without that acknowledgement. It is checked after the key, is not read for any other provider, and must
never be set just to make a failing start-up pass. If the owner instead obtains a documented safer method (Option A), the request
changes and this gate is removed with it.

The opt-in follows the repository's existing convention for explicit switches (a variable that must equal exactly `1`, as with
`NOOK_ALLOW_DISPOSABLE_INTEGRATION_DB`). There is no silent fallback to a real provider: an unset or unknown provider is `disabled`.
Variable names only are listed here and in `.env.example`; values live in the hosting platform.

## 9. Prerequisites before a controlled test (all need owner action)

1. Contract implemented from observed evidence (2026-11-27), with tests built from it (section 5).
2. Owner approval of the scope change in section 10, then a green hosted CI run including the PG17 integration job.
3. The owner's written decision on credentials in the query string (section 6).
4. A dedicated key, set **only** in the hosting platform of a disposable, non-production preview; never in the repository or a chat.
5. For `APP_ENV=development`, `RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT=1` set deliberately.
6. A number the owner holds, a spend limit on the Renflair account, and the owner's explicit authorization for **one** send.
7. The controlled test checks: the six-digit code is accepted, the message wording is recorded (and whether it states an expiry: the sample message does not), the real success and error
   responses match the observed evidence contract (HTTP 200 + `status: "SUCCESS"`), and a failed send is reported as `FAILED` (not `SENT`).
8. Monitoring for `FAILED` deliveries and provider balance before any wider use.

## 10. Scope governance (F2): the exact approval required

**The rule.** `scripts/verify_phase_scope.py` rule **S6** ("no forbidden domain vocabulary in schema, SQL, files or routes") scans the
names of files under `apps/api/src` for the words in `forbiddenWords` in `scripts/phase_scope.json`. `whatsapp` is one of them, so
`resident-auth/sms/renflair-whatsapp.provider.ts` fails S6. A forbidden word is allowed only if an **approved** slice lists it in
`allowsVocabulary`. CI runs this first in the `quality` job, so a failure there also skips the PG17 integration job. The file must not be
renamed to avoid the rule, and the manifest must not be edited without the owner.

**Two ways to approve** (full comparison, validation results and the approval record are in `RENFLAIR_OWNER_DECISIONS.md`, section 4):

- **Narrow (recommended):** a new slice `5.4` with every list empty and **no** vocabulary, plus the exact token `whatsapp` in
  `allowedIdentifiers`. This is the mechanism slice 5.2 used for the single token `_api_v1_me_rent` ("no general vocabulary
  exception"). It allows only the exact standalone token; `whatsapp_messages`, `whatsappTemplate` and `send_whatsapp_otp` stay forbidden.
- **Vocabulary:** slice `5.4` with `"allowsVocabulary": ["whatsapp"]`. Broader: the guard takes the union of approved slices' vocabulary,
  so any token containing the word is allowed everywhere S6 looks.

Either way no model, enum, table, function, extension, route, type or dependency is added, and every other slice, `forbiddenWords`, the
baselines and the guard's rule code stay byte-identical. The approval stays load-bearing: a pending slice, a blank approver or date, or a
broken `ref` fails S11. Both packages were validated in throwaway copies of the repository (scope guard 18/18, the guard's tests 67/67);
the real manifest and tests are untouched. Until the owner approves, F2 is **BLOCKED: OWNER SCOPE APPROVAL REQUIRED** and CI will fail at
the scope gate.

### Scope slice 5.4 Renflair WhatsApp OTP adapter

The approved scope (2026-11-30): a temporary provider adapter, `renflair-whatsapp`, for resident one-time codes, behind the existing
provider-independent SMS interface. It adds no data, route or dependency, fails closed until the provider's response contract is
documented, and is not activated. Production use needs the separate authorization described in section 9.

**Approved variant (path-scoped):** slice 5.4 with `allowsFileIdentifiers` limited to the two exact file names
`resident-auth/sms/renflair-whatsapp.contract.ts` and `resident-auth/sms/renflair-whatsapp.provider.ts`. The token `whatsapp`
stays forbidden everywhere else, and no `allowedIdentifiers` or `allowsVocabulary` entry is added.
