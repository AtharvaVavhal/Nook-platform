# TRUST_PROXY_HOPS on Railway (closes the IPv4 part of G6-4)

Measured on production on 2026-12-10, with no code change.

## Why it matters

The sign-in limits (5 wrong passwords per account and address, 20 per address) key on `request.ip`. `request.ip` comes from
`X-Forwarded-For` to the depth `TRUST_PROXY_HOPS`. A wrong depth either lets one proxy address stand in for every user
(too low) or lets a caller choose their own address (too high).

## Method

Throttle keys are unsalted `sha256("ADDRESS:platform\n<address>")`, so the address the API really used can be tested by
hashing known candidates (the test machine's own address, forged marker values) and comparing with the rows written.
Each run sent wrong logins for made-up accounts, with and without a forged `X-Forwarded-For`.

## Results

| Value       | IPv4 client                                                                   | Forged header |
| ----------- | ----------------------------------------------------------------------------- | ------------- |
| 1 (was set) | WRONG: a few rotating Railway proxy addresses, shared by all users            | ignored       |
| 2           | Correct: the client's own address, one row                                    | ignored       |
| 3, 4        | Correct (the edge replaces a client-sent header, so extra depth adds nothing) | ignored       |

Chosen: **2**, the smallest correct value (a larger value would trust more entries than Railway adds).

Acceptance at 2, over IPv4: five wrong passwords allowed, sixth and later answer 429 (900 s) even when every request carried a
different forged header; a second account from the same address was not blocked; one address row for all requests.

## IPv6 (corrected 2026-12-10, later the same day)

An earlier version of this page said IPv6 clients shared one address. **That was a measurement error.**

- `api.trynook.in` publishes no AAAA record (checked on two public resolvers), so no client connects to it over IPv6.
- `curl -6` and Node `family: 6` connected to `::ffff:<IPv4>`: IPv4 on the wire. Railway's request log showed the test
  machine's public IPv4 for them.
- The earlier test compared the stored address only with the machine's IPv6 addresses, so none could match.
- Railway's request logs for the current deployment held 386 requests, all from IPv4 sources.

IPv6-only mobile networks reach the API through their carrier's translator and appear as a shared carrier IPv4 address,
like any carrier-grade NAT. The 20-per-address limit is shared among users behind one such address.

Preventive change (`apps/api/src/auth/client-address.ts`): if IPv6 is ever served, per-address limits count the /64
network, so a client cannot reset them by changing address. IPv4-mapped addresses count as IPv4. IPv4 keys are
unchanged, no header is read, and account-wide and MFA limits are untouched. If an AAAA record is ever added, measure
again what `request.ip` resolves to over IPv6 before relying on it.

## Rollback

`printf 1 | railway variable set TRUST_PROXY_HOPS --stdin -s nook-api -e production --skip-deploys` then
`railway redeploy -s nook-api -e production -y`. Re-run the 27 checks (`scripts/ops/verify-api.mjs`).
