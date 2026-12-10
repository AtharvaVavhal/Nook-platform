# Super Admin V2.5 production release plan

V2.5a (read-only console) and V2.5b (customer management) are released together. Nothing here has been done. Each step
needs the owner's explicit approval, and `PLATFORM_MANAGEMENT_ENABLED` stays unset (off) until the final, separate step.

Placeholders below (`<...>`) are filled in by the owner at release time. No secret, password or e-mail belongs in this file.

## Order of work

1. **Deploy the API** from the merged commit (`release.mjs api <sha> --confirm`). `PLATFORM_WEB_ORIGIN` and
   `PLATFORM_MFA_KEY` are still unset, so every platform route answers 404. Check `/health` and a staff and a resident
   sign-in.
2. **Create the Vercel project `nook-platform`** (new, no Git connection). Put its id in
   `~/nook-ops/release-settings.json` as `vercelProjectIds.platform`. Do not use or change `abc-superadmin`.
3. **Deploy the admin app** (`release.mjs platform <sha> --confirm`). On the `*.vercel.app` address, check the sign-in
   page loads and `curl -I` shows the CSP, HSTS and frame headers.
4. **Domain and ownership.** Add `admin.trynook.in` to `nook-platform` only. Add the verification or DNS record Vercel
   asks for, confirm the certificate is issued, and confirm no other project holds the name.
5. **Generate `PLATFORM_MFA_KEY`** on the owner's own machine (`openssl rand -base64 32`). Keep two offline copies in
   different places. Never paste it into chat, a ticket or the repo. Losing it resets every administrator.
6. **Set on the API (Railway):** `PLATFORM_MFA_KEY`, then `PLATFORM_WEB_ORIGIN=https://admin.trynook.in`, then redeploy.
   Leave `PLATFORM_MANAGEMENT_ENABLED` unset.
7. **Primary administrator.** From the owner's machine run `scripts/ops/platform-admin.ts create` with the explicit
   target check, email and name. The temporary password prints once; deliver it out of band. It is valid 24 hours.
8. **First sign-in.** Temporary password, then TOTP enrolment, then save the recovery codes (shown once), then choose a
   new password. Check the Overview, Organizations, Properties, System health and Audit pages.
9. **Emergency administrator.** Repeat 7 and 8 with a different e-mail and device. Seal its password and recovery codes
   offline. Check it signs in each quarter.
10. **Verify with management off.** `/platform/hostels` and `/platform/accounts` and every new management route return
    404, even when signed in. Staff and resident cookies do nothing on platform routes. No resident name, phone or
    amount appears anywhere. A wrong password and a wrong code are rate limited and audited. Sign-out ends the session.
11. **Turn management on (separate approval).** Set `PLATFORM_MANAGEMENT_ENABLED=true`, redeploy, and repeat the checks
    with a synthetic customer first. Create a real customer only when told to.

## Rollback and emergency revocation

- **Hide the whole console:** unset `PLATFORM_WEB_ORIGIN` and redeploy; every platform route answers 404.
- **Turn management off but keep the read-only console:** unset `PLATFORM_MANAGEMENT_ENABLED` (or set `false`) and redeploy.
- **Remove the admin site:** remove `admin.trynook.in` from `nook-platform`.
- **Stop one administrator:** `platform-admin.ts disable --email <e>` ends their sessions. A lost authenticator is reset
  with `platform-admin.ts reset`.
- **Stop all administrators:** rotate `PLATFORM_MFA_KEY`; everyone must re-enrol.
- No database change needs undoing: V2.5 adds no migration.
