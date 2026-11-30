# Renflair WhatsApp OTP API — Official Support Request

**Date:** 2026-11-27  
**Status:** DRAFT — Not sent. For owner review and authorization before sending.  
**Related:** `RENFLAIR_WHATSAPP_ADAPTER.md`, `RENFLAIR_OWNER_DECISIONS.md`

---

## Subject

**Written API Specification Needed for Renflair WhatsApp OTP API (V1.php)**

---

## Request Body

> Hello Renflair team,
>
> We are integrating your WhatsApp OTP API (`https://whatsapp.renflair.in/V1.php`, parameters `API`, `PHONE`, `OTP`, `COUNTRY`) using the documentation page and sample code on `renflair.in`. To handle results correctly in our resident portal, we need the **official written specification** (a document or a written reply from support) for the points the page does not state.
>
> Please do not send a live API key or test messages; we only need documentation.
>
> ### 1. Exact Successful Response
> - HTTP status code and full response body
> - A concrete example (e.g., what `status` and `message` fields contain on success)
>
> ### 2. Exact Error Responses
> HTTP status and body for each of the following:
> - Invalid API key
> - Invalid phone number format
> - Insufficient balance / credit
> - Rate limit exceeded
> - Unsupported OTP value (length, format)
> - Internal server error
>
> ### 3. HTTP Status Semantics
> What do the following mean for this API?
> - `2xx` — Success? Accepted? Delivered?
> - `4xx` — Client errors (which codes?)
> - `429` — Rate limit (retry-after header?)
> - `5xx` — Server errors (retryable?)
>
> ### 4. Success Acknowledgement Scope
> What does a successful response acknowledge?
> - Accepted by Renflair only?
> - Handed to WhatsApp / Meta?
> - Delivered to the handset (DLR)?
> - Are there delivery receipts or a status polling endpoint?
>
> ### 5. OTP Length Confirmation
> Your sample script generates six digits (`rand(111111,999999)`), while the page's examples show four and five digits. Please **confirm in writing that a six-digit numeric code is supported and intended** for the WhatsApp endpoint.
>
> ### 6. Message Template
> - Can the template wording include an expiry (e.g., "expires in 5 minutes")?
> - Where is the "appname" placeholder configured?
>
> ### 7. Rate Limits & Request Limits
> - Requests per second / minute / day per key
> - How are limits signalled (headers, body, status 429)?
> - Is there a `Retry-After` header on 429?
>
> ### 8. Idempotency & Duplicate Sends
> - Does a repeated request with the same parameters send a second message?
> - Is there a request ID or de-duplication window parameter?
> - Any guidance on safe retry after timeout?
>
> ### 9. Timeouts & Retry Guidance
> - Typical response time
> - Maximum response time
> - Your retry recommendation after a timeout or network failure
>
> ### 10. Authentication Alternatives
> The page shows only the GET query string (`?API=…&PHONE=…&OTP=…&COUNTRY=91`).  
> Is a **POST request with header or body credential** supported? If so, what is the endpoint, method, and parameter format?
>
> ### 11. Log Retention & Access Policy
> Request URLs contain the API key, the phone number, and the one-time code.  
> - How long are request URLs retained in your access logs?
> - Who can access those logs?
> - Is there a data-processing agreement or privacy policy covering this?
>
> ### 12. API Key Lifecycle
> - How are keys issued, rotated, and revoked?
> - Can spend limits or balance alerts be set per key?
> - Is there a dashboard or API for key management?
>
> ---
>
> Thank you for your time. We will implement the integration strictly from your written specification and will not send live traffic until the contract is documented.
>
> **Nook Engineering Team**  
> `engineering@trynook.in`

---

## Notes for Owner

- **Do not send this request automatically.** Review the content, add any internal reference numbers, and send from an authorized company email address.
- **Do not include any API keys** in the request or follow-up correspondence.
- When a reply or document arrives, store it securely (outside the repository if it contains anything private) and provide it to the engineering team.
- The implementation plan in `RENFLAIR_OWNER_DECISIONS.md` section 5 starts from the documented contract.
- Until the contract is documented, the adapter remains fail-closed (`PROVIDER_CONTRACT_UNVERIFIED`).

---

## Evidence Rules (from `RENFLAIR_OWNER_DECISIONS.md` section 2)

The response validator will be built only from one of these:

1. **Renflair's written official API contract** (a document or written reply from Renflair), OR
2. **Redacted, owner-captured replies** labelled as observed evidence (using `capture-renflair-response.mjs`).

Rules:
- A success capture and an error capture are separate evidence. If only one is supplied, only that one is implemented; the other stays "unverified".
- An observed reply is one observation, not a guarantee. Where it differs from a later written contract, the contract wins.
- Provider acceptance is not WhatsApp delivery. A reply can at most show that Renflair accepted the request.
- Without real evidence the slot stays `null`, the adapter stays fail-closed, and `SENT` is never recorded.