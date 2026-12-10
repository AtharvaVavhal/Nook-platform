# TRUST_PROXY_HOPS on Railway (closes the IPv4 part of G6-4)

Measured on production on 2026-12-10, with no code change.

## Why it matters
The sign-in limits (5 wrong passwords per account and address, 20 per address) key on `request.ip`. `request.ip` comes from
`X-Forwarded-For` to the depth `TRUST_PROXY_HOPS`. A wrong depth either lets one proxy address stand in for every user
(too low) or lets a caller choose their own address (too high).

## Method
Throttle keys are unsalted `sha256("ADDRESS:platform\n<address>")`, so the address the API really used can be tested by
hashing known candidates (the test machine's own address, forged marker values) and comparing with the rows written.
Each run sent wrong logins for made-up accounts, with and without a forged `X-Forwarded-For`, over IPv4 and IPv6.

## Results
| Value | IPv4 client | Forged header |
|---|---|---|
| 1 (was set) | WRONG: a few rotating Railway proxy addresses, shared by all users | ignored |
| 2 | Correct: the client's own address, one row | ignored |
| 3, 4 | Correct (the edge replaces a client-sent header, so extra depth adds nothing) | ignored |

Chosen: **2**, the smallest correct value (a larger value would trust more entries than Railway adds).

Acceptance at 2, over IPv4: five wrong passwords allowed, sixth and later answer 429 (900 s) even when every request carried a
different forged header; a second account from the same address was not blocked; one address row for all requests.

## Residual risk: IPv6
Requests from both of the test machine's IPv6 addresses landed on one single, stable address that was not the client's at
any value from 1 to 4. IPv6 clients appear to share one address, so the 20-per-address limit is shared among them and 20
wrong passwords from anyone on IPv6 can lock IPv6 sign-ins for 15 minutes. Per-account limits still hold. Not fixed by this
change. Options: find out whether Railway's `X-Real-IP` carries the IPv6 client (needs a code change and a release), or put a
CDN in front. Owner decision pending.

## Rollback
`printf 1 | railway variable set TRUST_PROXY_HOPS --stdin -s nook-api -e production --skip-deploys` then
`railway redeploy -s nook-api -e production -y`. Re-run the 27 checks (`scripts/ops/verify-api.mjs`).
