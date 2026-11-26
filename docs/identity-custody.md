# Identity, key custody and sessions

How people sign in to the web app, how their signing key is held, and how
sessions end. Rules live in `@holons/core/auth`. The web server
(`apps/web/src/lib/server/auth/`) wires them to env, HTTP and cookies.

## Sign-in methods

| Method | Who holds the key | Subject | Route |
| --- | --- | --- | --- |
| Telegram | server custody | Telegram user id | `/api/auth/telegram/{login,callback}` |
| Email magic link | server custody | normalized address | `/api/auth/email/{start,verify}` |
| OIDC (Google, Microsoft, any issuer) | server custody | `oidcSubject(iss, sub/oid)` | `/api/auth/oidc/<id>/{login,callback}` |
| Passkey PRF, own Nostr key, Ethereum wallet | the browser | pubkey | `/api/auth/key` (NIP-98 proof) |

`GET /api/auth/config` tells the sign-in screen which methods are on. It is
public and returns provider ids and labels only, never client ids or secrets.
A method shows only when the policy allows it **and** the server is
configured for it, so an unconfigured community server looks the same as
before.

### Email magic links

`POST /api/auth/email/start {email, returnTo}` sends a single-use link that
lasts 15 minutes. It is rate limited per address and per client. The token
rides in the URL fragment (`/#magic=…`), so it never appears in server logs or
Referer headers. The app redeems it only after the person clicks "Sign in",
which means a mail scanner that prefetches links cannot use it up. The verify
route burns the token's nonce in the revocation store.

Mail goes through core's minimal `EmailTransport` (`{ send(message) }`):

| `EMAIL_TRANSPORT` | Behaviour |
| --- | --- |
| unset | no email sign-in |
| `console` | logs the message (dev only; refused in production builds) |
| `webhook` | POSTs `{to, subject, text, html}` as JSON to `EMAIL_WEBHOOK_URL` (https) with `Authorization: Bearer EMAIL_WEBHOOK_TOKEN` |

A notifications-domain SMTP or provider transport can replace the webhook
without touching auth.

### OIDC

Set `AUTH_OIDC_PROVIDERS=google,microsoft,…`, then for each id:
`AUTH_OIDC_<ID>_CLIENT_ID`, `AUTH_OIDC_<ID>_CLIENT_SECRET`, and
`AUTH_OIDC_<ID>_ISSUER` for anything other than Google or Microsoft. Microsoft
also takes `_TENANT` (a tenant id, `organizations` or `common`) and
`_ALLOWED_TENANTS`. The redirect URI to register with the provider is
`https://<host>/api/auth/oidc/<id>/callback`.

The flow is Authorization Code with PKCE and a nonce. The id_token is
verified against the provider's JWKS (audience, expiry, nonce), and then
core's `acceptIdTokenClaims` checks the issuer, the stable subject claim and
the org's email domains.

**Frozen:** the subject claim per provider. Google uses `sub`. Microsoft uses
`oid`, because `sub` is pairwise per app registration. Changing it rotates
every user of that provider.

## Key custody

Every custodial sign-in ends in one rule:
`key = HMAC(custody key, derivation message)`. The derivation messages are
**frozen**:

- `telegram:<id>`: the original spelling, so existing Telegram users keep
  their keys byte for byte.
- `holons-identity-v1:email:<address>`
- `holons-identity-v1:oidc:<iss|sub>`

The custody key lives behind `KeyCustody`, selected by `KEY_CUSTODY`:

| `KEY_CUSTODY` | Where the MAC key lives | Needs |
| --- | --- | --- |
| `env` (default) | `NOSTR_DERIVATION_SECRET` | the secret |
| `aws-kms` | an AWS KMS `HMAC_256` key (GenerateMac) | `KEY_CUSTODY_KMS_KEY_ID` + a client |
| `gcp-kms` | a Cloud KMS `HMAC_SHA256` key version (MacSign) | `KEY_CUSTODY_KMS_KEY_ID` (version name) + a client |

Core ships no cloud SDK. A deployment that selects a KMS adapter registers
its client once at server start:

```ts
import { registerKmsClients } from "$lib/server/auth/context";
import { KMSClient, GenerateMacCommand } from "@aws-sdk/client-kms";

const kms = new KMSClient({ region: "eu-west-1" });
registerKmsClients({
  aws: { generateMac: (input) => kms.send(new GenerateMacCommand(input)) },
});
```

If a KMS adapter is selected without a registered client, the server reports
it in its startup warnings and hides the custodial methods. It does not fall
back to another key.

**To move to a KMS without changing anyone's key,** import key material equal
to the current `NOSTR_DERIVATION_SECRET` UTF-8 bytes into the KMS HMAC key
(both AWS and GCP support imported HMAC keys). Then delete the env secret.
Otherwise the move is a rotation.

## Rotation path

Rotating the custody key changes every custodial user's pubkey, and with it
their holon membership and authorship. Rotation is therefore a planned
migration, not a config flip.

1. Put the new key in place (`NOSTR_DERIVATION_SECRET` or a KMS key) and list
   the old secret(s) in `NOSTR_DERIVATION_SECRET_PREVIOUS`, comma-separated,
   newest first. Set `NOSTR_DERIVATION_KEY_ID` to label the generation
   (default `env:v1`).
2. `custodyFromEnv` returns a `RotatingCustody`. The session response then
   carries `rotation: { keyId, previous: [{keyId, publicKey}] }` for any
   subject whose key changed. `planKeyRotation` returns the same plan; it
   holds public keys only, so it is safe to log.
3. **Scaffolded, not automatic yet:** on sign-in, the server can derive both
   keys and have the old key sign a member-key link to the new one (see
   `docs/identity-linking.md`), which re-seats the person in `_members`. Until
   that re-seat step ships, rotate only on a deployment with no custodial
   users, or run a re-seat script per holon.
4. When every active subject is re-seated, drop the old secret from
   `NOSTR_DERIVATION_SECRET_PREVIOUS`.

The web app no longer reads `NOSTR_DERIVATION_SECRET` ad hoc. Everything goes
through `authContext()`. The kiosk, the Telegram bot and the shift/flow
server routes still read it directly and should move to `custodyFromEnv` next.

## Sessions

There is one HS256 cookie (`holons_session`) for every method. Its `sub` is
`telegram:<id>`, `email:<addr>`, `oidc:<iss|sub>` or `nostr:<hex>`. It
carries:

- `jti`: denylisted on logout (`DELETE /api/auth/session`).
- `sv`: the subject's session version. `DELETE /api/auth/session?scope=all`
  bumps it, which ends every session of that identity on every device ("Log
  out on all devices" in the Identity panel).
- `auth_time`: sliding renewals copy it forward, so the absolute lifetime
  keeps counting from the real sign-in.

Tokens minted before these claims existed still work.

| Policy | Idle (sliding) | Absolute |
| --- | --- | --- |
| community | 30 days | none (unchanged) |
| org | 12 hours | 7 days |

To override: `AUTH_SESSION_IDLE_TTL_S` and `AUTH_SESSION_MAX_AGE_S` (0 means
no cap).

The revocation store is `AUTH_SESSION_STORE=memory` (default, per process) or
`file` with `AUTH_SESSION_STORE_PATH`, which suits a single long-running node.
Serverless or multi-instance deployments need a shared store (Redis or a DB
table) behind core's `SessionRevocationStore`. Until then, logout-everywhere
and magic-link single use hold only within one instance.

## Edition policy

`HOLONS_EDITION=org` (or `VITE_HOLONS_EDITION=org`) makes sign-in
custodial-only:

- Email and OIDC are on. Telegram, passkey, raw Nostr key and wallet sign-in
  are off, and `/api/auth/key` refuses them.
- The UI hides "Export key" (nsec) and "Switch identity". The server also
  reports `allowKeyExport: false`.
- Sessions use the org lifetimes above.

To override: `AUTH_METHODS` (an explicit allow-list such as
`email,oidc,telegram`), `AUTH_CUSTODIAL_ONLY`, `AUTH_ALLOW_KEY_EXPORT`, and
`AUTH_EMAIL_DOMAINS` (`acme.coop,acme.it`, which restricts email and OIDC
sign-in to the org's own domains).

Hiding the nsec in the UI is a product rule, not a hard security boundary.
In custodial mode the browser still receives the derived key so it can sign.
Keeping the key off the client entirely needs server-side signing, which is
future work.
