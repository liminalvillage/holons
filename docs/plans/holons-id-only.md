# Plan: Holons ID is the only sign-in (dashboard, kiosk, MCP)

Status: steps 0 to 3 done 2026-12-19 (Holons ID client, the button, MCP, the dashboard stripped), each run end to end against a local Holons ID. Left: the kiosk (4), shared packages (5), docs and env (6), the phone apps. Builds on `e1f69af28`.

## Why

The only identities people actually use are Telegram-derived keys
(`HMAC(NOSTR_DERIVATION_SECRET, "telegram:<id>")`). Nobody has an account by
email, OIDC, WhatsApp/Signal, Ethereum or in the Business tenant signer. So
nothing needs to move: the dashboard and the kiosk become Holons ID clients
(`custody: "device"`), as KronOS already is, and their own sign-ins go.

Each app keeps locally: passkey, own Nostr key, signer app (NIP-46). The
kiosk also keeps the Telegram Mini App login (`api/auth/telegram/webapp`).
Email, OIDC, chat sign-in and the Telegram widget live only in `apps/id`. The
tenant-signer custody leaves the web; the MCP OAuth goes through Holons ID.
Telegram keys stay the same bytes everywhere.

## What stays shared

`apps/id` itself uses `buildAuthContext` with `KEY_CUSTODY=signer`, the signer
client, email codes, OIDC, Telegram OIDC, chat sign-in and passkeys. wequest
uses Telegram OIDC. So `@holons/core/auth` `signer.ts`, `custody*`,
`derive.ts`, `chat-login*` and `policy.ts`, and most of `@holons/auth-server`,
stay. holons-premium imports `custodyFromEnv`, `openSecretKey`,
`sealSecretKey`, `deriveNostrKeyFromEntropy`, `PASSKEY_PRF_SALT`, `isPin` and
`AuthProvider`: keep them, and do not narrow the `AuthProvider` union. KronOS
uses `openReleasedKey` and `sealAdoptedKey`.

## How the server knows the person

After a Holons ID sign-in the browser holds the key. Then `POST /token` sends
`sealed_key`, `openReleasedKey` opens it, the key goes to
`nostrStore.setSessionKey`, and `completeLogin` calls `/api/auth/key`. That
route checks a NIP-98 proof and mints the normal session cookie for
`nostr:<pubkey>`, or a bearer token for native apps. It becomes the only way a
server session starts. `authStore.restore()` must also mint a new cookie
whenever it has expired.

The web pins edition org. Org's policy sets `custodialOnly` and
`keyCustody: signer`, which would refuse every key session and would leave
`custody` null, the custody that premium's `billingSigner` uses. The web's
context therefore overrides that: methods `passkey,nostr`, custodialOnly off,
`KEY_CUSTODY=env`. The tenant settings and session lifetimes stay org.

## Phases (typecheck and tests green after each)

0. **Client in core.** `packages/core/src/auth/holons-id.ts` (PKCE, trip,
   authorize URL, `/token` answer, open the key), with no DOM code. Browser
   glue in `apps/web/src/lib/auth/holonsId.ts` and
   `apps/kiosk/src/lib/login/holonsId.ts`, ported from KronOS
   `packages/shared/src/auth/holonsId.ts`. Clients in `HOLONS_APP_CLIENTS`:
   `business`, `business-app`, `kiosk`, `kiosk-app` (device) and `mcp`
   (signer).
1. **Web and kiosk sign in with Holons ID** (nothing removed yet). Web
   `LoginCard`/`Splash`: Holons ID, passkey, own key, signer app
   (nostrconnect, as in KronOS `remoteSigner.ts`). Kiosk `LoginCard` and
   `providers.ts`: `holons-id`, `nostr`; the Mini App stays automatic. The
   policy override above. `/api/auth/config` returns
   `["holons-id","passkey","nostr"]` and keeps `tenant`.
2. **MCP through Holons ID.** `packages/mcp-ui/src/oauth/provider.ts`:
   `{ idUrl, clientId }` replaces `webUrl`; PKCE goes on `Pending`; a new
   `/oauth/connect/callback` calls `POST <id>/token` server to server and puts
   the bunker into the existing completion path. Env `HOLONS_ID_URL`,
   `HOLONS_ID_CLIENT=mcp`. Then delete from the web `routes/mcp/connect`,
   `api/auth/mcp`, `lib/server/auth/mcp.ts` and the `/mcp/` branch in
   `hooks.server.ts`.
3. **Strip the web.** Delete:
   - the email routes, `email.ts` and `routes/auth/app`
   - the OIDC routes and `oidc.ts`
   - the Telegram login and callback routes
   - the chat routes, `chatLogin.ts` and `ChatSignIn.svelte`
   - `ethereum.ts`
   - `api/auth/signer` and `signer/offboard`, `signer.ts` and `offboard.ts`,
     and the offboard call in `OrgAdmin.svelte`
   - `native/exchange` and `native.ts`

   Change:
   - `session` GET: key sessions only.
   - `key`: `passkey` and `nostr` only.
   - `stores/auth.ts`: drop the custodial adopt step.
   - `notifications/test`.
   - The disclosure text in `core/tenant/disclosure.ts`.
   - `lib/native/login.ts`: move it to the `business-app` client.
4. **Strip the kiosk.** Delete:
   - the Telegram login and callback routes
   - `chat*`, `chatLogin.ts` and `ChatSignIn.svelte`
   - `native/exchange`
   - `login/ethereum.ts`

   Keep `telegram/webapp`, `key` and `session`. Slim down `telegramAuth.ts`
   and move native login to `kiosk-app`.
5. **Shared packages.** Remove from auth-server:
   - `session-response.ts`
   - the native magic hand-off in `native.ts`
   - `chatLoginHolosphereReader`

   In core, optionally remove the magic-link token helpers (first move
   `EmailTransport`, `normalizeEmail` and `safeReturnTo` out of that file) and
   `ETH_IDENTITY_MESSAGE`.
6. **Scripts, deploy, env, docs.**
   - `scripts/dev-business.mjs`: no tenant signer; it starts or points to
     `dev-id.mjs`, and the first owner comes from `BUSINESS_ADMIN_PUBKEY`.
   - `.env.example`: no `KEY_CUSTODY` or `SIGNER_*` for the web; the sign-in
     methods' settings move under Holons ID.
   - Docs: `identity-custody.md`, `key-custody-unification.md`, `editions.md`,
     `docs/business/README.md`, `apps/id/README.md` and
     `deploy/mcp/README.md`.

## Open questions

1. **Kiosk server routes that sign as the member.** `api/shifts/rsvp`,
   `api/flows/log` and `api/shifts/occurrence` accept Telegram sessions only.
   After a Holons ID sign-in the person has a key session with the same
   pubkey, so these routes would answer 401. Either the browser signs (it
   holds the key now), or the routes accept a key session whose pubkey is on
   the roster.
2. **Offboarding.** With device custody the key is the person's, so removing
   them can only take away their relay seat (NIP-43 `_members`). The key can
   no longer be suspended.
3. **Many subdomains.** Holons ID matches redirect URIs exactly, and Business
   tenants and kiosk hubs run on many subdomains. Either list every one, or
   give each app one return page that forwards `?code&state` to the tab that
   started. The code is useless without that tab's PKCE verifier and client
   key.
4. **The same derivation secret.** Holons ID's signer and every kiosk must
   share the bots' `NOSTR_DERIVATION_SECRET`. Run
   `scripts/check-custody-parity.mjs` before each deploy.
5. **The MCP grant ends with the ID signer.** "Sign out everywhere" on
   `/account` also cuts off MCP clients.
6. **wequest.** It keeps its own Telegram OIDC sign-in. Should it become a
   Holons ID client too?
