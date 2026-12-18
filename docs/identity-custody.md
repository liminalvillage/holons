# Identity, key custody and sessions

How people sign in to the web app, how their signing key is held, and how
sessions end. Rules live in `@holons/core/auth`. The web server
(`apps/web/src/lib/server/auth/`) wires them to env, HTTP and cookies.

There are two custody modes, chosen by the auth policy (`keyCustody`):

| Mode | Default for | Where the user key lives | What the browser holds |
| --- | --- | --- | --- |
| `derived` | community | derived on the web server from `NOSTR_DERIVATION_SECRET` | the user's key, sent by the session API |
| `signer` | org (`HOLONS_EDITION=org`) | the tenant NIP-46 signer (`packages/signer`), sealed at rest | a throwaway client key that the signer authorized for this session |

`KEY_CUSTODY` overrides the default: `signer`, or a derivation adapter
(`env`, `aws-kms`, `gcp-kms`) to derive here. The community
edition behaves exactly as before. The
[org-edition custody](#org-edition-custody-the-tenant-nip-46-signer) section
below covers signer mode.

## Sign-in methods

| Method | Who holds the key | Subject | Route |
| --- | --- | --- | --- |
| Telegram | server custody | Telegram user id | `/api/auth/telegram/{login,callback}` |
| Email magic link | server custody | normalized address | `/api/auth/email/{start,verify}` |
| OIDC (Google, Microsoft, any issuer) | server custody | `oidcSubject(iss, sub/oid)` | `/api/auth/oidc/<id>/{login,callback}` |
| WhatsApp, Signal | server custody (the key the bot uses for the account) | WhatsApp LID / Signal ACI | `/api/auth/chat/{start,status}` |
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
| unset | inferred: `smtp` when `SMTP_HOST` is set, else `webhook` when `EMAIL_WEBHOOK_URL` is set, else no email sign-in |
| `console` | logs the message (dev only; refused in production builds) |
| `webhook` | POSTs `{to, subject, text, html}` as JSON to `EMAIL_WEBHOOK_URL` (https) with `Authorization: Bearer EMAIL_WEBHOOK_TOKEN` |

A notifications-domain SMTP or provider transport can replace the webhook
without touching auth.

### WhatsApp and Signal

Neither app has a login widget, so the proof is a message
(`@holons/core/auth` `chat-login.ts`, `@holons/auth-server` `chat-login.ts`):

1. `POST /api/auth/chat/start {provider, returnTo}` returns a one-time code
   (`K7QM-3XRA`, 10 minutes), a link to the bot (WhatsApp: `wa.me` with
   `login <code>` already typed; Signal: the chat) and a **ticket**. The ticket
   holds the code's HMAC id (never the code), the app and the expiry, signed
   with `AUTH_JWT_SECRET`, so only the browser that asked can finish.
2. The person sends `login <code>` to the deployment's bot from their account.
   The bot says the code back and asks: sign in with this account? Only a
   **YES** from the same account, within 3 minutes, goes on; NO cancels.
   Asked before anything is confirmed, so a person who was handed someone
   else's code reads the warning while it can still stop the sign-in.
3. The bot writes a confirmation to the relays (namespace `__chatlinks__`,
   lens `chatLogins`), keyed by HMAC(code) under the link-code secret every
   bot shares. The account id is **sealed** (AES-256-GCM under
   `wrappingKey('chat-login-seal')`). The seal keeps the LID/ACI off the relays
   and its tag makes the record unforgeable without the custody. The
   additional data binds it to its id, app and times, so it cannot be replayed
   under another code. The bot limits each account to 5 attempts in 10 minutes.
4. `POST /api/auth/chat/status {ticket}` polls. A relay keeps one record per
   author, and anyone may write one under that key, so the confirmation is
   the record whose seal opens: a stranger's record beside it neither
   confirms nor blocks. `CHAT_LOGIN_AUTHORS` (the bots' public keys) keeps
   strangers' records from being read at all. Once the confirmation is
   there it is opened, burned in the revocation store (single use), and the
   session is minted for `whatsapp:<lid>` / `signal:<aci>`. The key it
   restores is the member key the bot already uses for that account in its
   groups, so the person lands as the member their groups know. An account
   linked to a Telegram person (`/linkcode`) signs in as that person
   (`telegram:<id>`), if Telegram sign-in is allowed.

The method shows when the bot's number is set (`WHATSAPP_LOGIN_NUMBER`,
`SIGNAL_LOGIN_NUMBER`), the policy allows it (community default on, org default
off) and custody is **derived** (env or KMS). Signer custody cannot serve it,
because the signer would mint another key than the bot's. The bot must share
the web's custody. Each app needs its bot online: a logged-out WhatsApp linked
device means nobody can sign in this way.

The server half is one implementation for every server that offers it: the
web app, the kiosk and Holons ID all call `startChatSignIn` and
`chatSignInStatus`, read with the same rule (`chatLoginHolosphereReader`
over a server's own holosphere, `chatLoginRelayReader` over bare relays) and
keep the same two limits (`createChatLoginLimits`: 12 codes per caller in 10
minutes, and a poll per sign-in no faster than a page asks). They differ
only in what they do with the identity once it is proven.

Known limit: the code is phishable like any "send this code" flow. Someone
who gets a victim to send *their* code, and then to answer YES to the bot's
question, signs in as the victim. The question names the code, says what a
YES does and to answer NO to a code that came from someone else; the sign-in
pages say the same.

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

The same custody key also produces the deployment's two service keys:

- `holons-identity-v1:service:identity-provider`: the author of kind-31926
  identity attestations.
- `holons-identity-v1:service:shift-coordinator`: the author of kind-31923
  shift occurrences, which deployments pin as `SHIFTS_COORDINATOR_PUBKEY`.

The custody key lives behind `KeyCustody`, selected by `KEY_CUSTODY`:

| `KEY_CUSTODY` | Where the MAC key lives | Needs |
| --- | --- | --- |
| `env` (default) | `NOSTR_DERIVATION_SECRET` | the secret |
| `aws-kms` | an AWS KMS `HMAC_256` key (GenerateMac) | `KEY_CUSTODY_KMS_KEY_ID` + a client |
| `gcp-kms` | a Cloud KMS `HMAC_SHA256` key version (MacSign) | `KEY_CUSTODY_KMS_KEY_ID` (version name) + a client |

Core ships no cloud SDK. A deployment that selects a KMS adapter registers
its client once at server start:

```ts
// web: "$lib/server/auth/context" · kiosk: "$lib/server/telegramAuth"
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

## One key path

`custodyFromEnv` (`@holons/core/auth`) is the only code that reads
`NOSTR_DERIVATION_SECRET`. Every surface asks the custody layer for a key and
none derives one itself, so `KEY_CUSTODY` means the same thing everywhere:

| Surface | How it gets keys | `env` | `aws-kms` / `gcp-kms` | `signer` |
| --- | --- | --- | --- | --- |
| Web (`apps/web`) | `authContext()` from `@holons/auth-server` | yes | yes, with a registered client | yes |
| Kiosk (`apps/kiosk`) | the same context, `$lib/server/telegramAuth` | yes | yes, with a registered client | refused |
| wequest (`apps/wequest`) | the same context; it hands out no keys | n/a | n/a | n/a |
| Bot (`packages/telegram-ui`) | `src/custody.js` `botKeys()` | yes | refused for now | refused |

"Refused" means the surface logs the reason, turns member signing off and
answers that keys are not configured. It never falls back to the secret.

- The kiosk and the bot sign RSVPs, votes and claims as members on the
  server. The NIP-46 signer has no "sign as this member" call, so signer
  custody is for the web only.
- The bot's projection signer runs inside a synchronous holosphere write and
  cannot wait for a KMS. It uses `deriveKeySync`, which only the env-secret
  custody has. Lifting this needs an async projector in `packages/holosphere`.
- With no custody the bot and kiosk keep working without member keys: a
  Telegram login is a profile only, and entries a member would have signed
  are signed by the holon (or device) key on their behalf.

Core helpers: `createCustodyKeys(custody)` gives `memberKey(telegramId)`,
`memberPubkey(telegramId)` and `serviceKey(name)`, each derived once per
process; `createIdentityContext({ custody })` (`@holons/core/holosphere`)
wraps them as signers.

Two things keep this true:

- `packages/core/src/auth/custody-parity.test.ts` proves the custody path
  gives byte for byte the keys the old secret-taking functions gave,
  including the counter retry. `packages/core/src/auth/one-key-path.test.ts`
  fails if any other file reads the secret or calls those functions.
- Before a deploy, check the real secret:
  `node --env-file=.env scripts/check-custody-parity.mjs [telegramId …]`.
  It prints only `true`/`false`. The custody trims the secret; a secret
  stored with surrounding whitespace is the one case where a key could move,
  and the script checks for it.

Moving a deployment from `env` to a KMS with new key material changes every
key above, service keys included. Treat it as the rotation below, and
re-pin `SHIFTS_COORDINATOR_PUBKEY`. Importing the current secret as KMS key
material changes nothing.

## Rotation path

Rotating the custody key changes every custodial user's pubkey, and with it
their holon membership and authorship. Rotation is therefore a planned
migration, not a config flip.

1. Put the new key in place (`NOSTR_DERIVATION_SECRET` or a KMS key) and list
   the old secret(s) in `NOSTR_DERIVATION_SECRET_PREVIOUS`, comma-separated,
   newest first. The current generation is labelled `env:v1`, the old ones
   `env:previous-1`, `env:previous-2`, …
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

## Holons ID: one account across apps

The custody modes above belong to one deployment: a tenant, a community
server. Holons ID (`apps/id`) is the sign-in the apps share (KronOS, KairOS
first). It always uses signer custody, with two additions.

- **An account is one key; sign-ins point at it.** The signer keeps
  `account:<id>` subjects and a table of the sign-ins that open each
  (`packages/signer` README, "Accounts"). A new account gets a random key. A
  Telegram sign-in imports the key the bot derives, so those people keep
  their identity. A person who already has a key may bring it.
- **Our own apps receive the key.** After sign-in the signer seals the
  account's key (NIP-44) to a key made on that device, and the app signs
  there, offline too. Any other app gets a NIP-46 connection, as on a tenant.

When two sign-ins are the same person is one rule (`@holons/core/auth`
`joining.ts`): an emailed code proves its address; Google vouches for the
addresses it runs; Microsoft and Telegram vouch for none. A sign-in that is
not vouched for proves an address by code before it may open or join an
account. Accounts are never merged.

Email sign-in there is a six-digit code, not a link (`email-code.ts`): a
phone app signs in inside an in-app browser tab, and a link from the mail app
opens in another browser.

WhatsApp and Signal sign in there as on a community server ("WhatsApp and
Signal" above), with two differences. The ID web process never holds
`NOSTR_DERIVATION_SECRET`: the two keys the chat sign-in needs from it (the
code ids' MAC key and the seal key) come from the ID signer over its control
API (`/v1/shared-key`, `@holons/core/auth` `signer-shared.ts`), which answers
for those two contexts only and only when it holds the secret. And the
account a chat sign-in opens is the one key the bot derives for that chat
account, made by the signer's lazy import (`SIGNER_LAZY_IMPORT=…,whatsapp`).
Like Telegram, a chat account vouches for no address and joins nothing by
itself; one linked to a Telegram person arrives as that person. The wait is
held by an httpOnly cookie, not by the page, so a person who leaves for the
app and comes back carries on.

A passkey can be one more sign-in of an account (`passkey:<pubkey>`,
`@holons/core/auth` `passkey-signin.ts`). The passkey derives a key of its
own on the device (WebAuthn PRF), and that key only ever proves the passkey
is there: the account's key stays the one in the vault. Adding it takes two
signatures, the account's and the passkey's, each naming the other
(`POST /passkey/link`); signing in takes one by the passkey, naming the key
of the device the account's key is sealed to (`POST /passkey/open`). Each
proof is good for a minute and for one use. Only our own device-custody apps
may ask. A passkey that is somebody's whole identity already (a key the
vault holds as an account) cannot be linked to another, and a passkey opens
one account only. Changing the account's key removes its passkeys: one is
added on the key's word alone, so whoever else held the old key must not
keep a way in to the new one.

How it is deployed (two services, two users, the vault's backup and its
restore drill) is in [`deploy/id/README.md`](../deploy/id/README.md).

What keeps that safe:

- **Its own secrets and signer.** `ID_JWT_SECRET`, `ID_SIGNER_URL`,
  `ID_SIGNER_API_SECRET`, `ID_SIGNER_PUBKEY` and `ID_SESSION_STORE_PATH` are
  read by no other server, and the service signs nobody in while a secret
  equals the one another server uses, or (in production) while it has no
  store that survives a restart.
- **Guessing a code.** A ticket takes five guesses; an address takes 30 tries
  a day across every code sent to it (`auth-server` `email-code.ts`).
- **A key in transit** is NIP-44 ciphertext from a throwaway sender to the
  other end's key (`signer.ts` `sealReleasedKey` / `sealAdoptedKey`), so the
  account key cannot open what carries it, and the signer refuses to decrypt
  one for a connected app.
- **Joining** needs a sign-in made in the last 15 minutes: an address proved
  in an old session is proved again before it joins an account.
- **Adding a provider** to an account starts from a form posted on
  `/account`, never from a link.
- **An app is who its return address says.** The account is entered, and the
  key sealed, only when the app redeems its code with the PKCE verifier. For
  a web app the return address is an https origin the browser enforces. A
  phone app's own URL scheme (`it.rigenerativa.kronos://`) is NOT enforced:
  another app on the phone can register it and run a trip of its own as
  `kronos-app`. So an app that holds the key returns over https only
  (`clients.ts` leaves out a `custody: "device"` entry with a scheme): on a
  phone, a link the system verified as that app's. On iOS that is
  `ASWebAuthenticationSession` with an https callback (iOS 17.4+, Associated
  Domains `webcredentials`); on Android a verified App Link
  (`assetlinks.json`, `autoVerify`). `ID_DEV_APP_SCHEMES=1` lifts the rule
  outside production, for a simulator. This closes the silent route (a copy
  that opens the system browser, where the person is already signed in). It
  does not stop an app that shows the sign-in page in a web view of its own
  and reads what is typed there: no return address can, and that is
  phishing, not interception.

The person's id is unchanged: the hex pubkey. `did:nostr:<pubkey>`
(`@holons/core/identity` `did.ts`) is the same key under a standard name,
computed when something outside Holons asks for it and stored nowhere. The
method has no rotation, so a rotated key is a new DID; seats still move with
the rotation proof below.

A key that has been released to a device is out of the signer's control:
"sign out everywhere" ends sessions and signer connections, and cutting off a
lost device means rotating the key.

## Sessions

There is one HS256 cookie (`holons_session`) for every method. Its `sub` is
`telegram:<id>`, `email:<addr>`, `oidc:<iss|sub>`, `whatsapp:<lid>`,
`signal:<aci>` or `nostr:<hex>`. It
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
| org | 30 days | 90 days |

To override: `AUTH_SESSION_IDLE_TTL_S` and `AUTH_SESSION_MAX_AGE_S` (0 means
no cap).

The revocation store is in memory (default, per process), or a file when
`AUTH_SESSION_STORE_PATH` is set, which suits a single long-running node.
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

In the community edition (derived custody), hiding the nsec in the UI is a
product rule, not a security boundary: the browser receives the derived key
so it can sign. In the org edition the key never reaches the browser; see the
next section.

## Org-edition custody: the tenant NIP-46 signer

The org edition sets `keyCustody: 'signer'`. Each user's key lives in the
tenant's signer (`@holons/signer`, see `packages/signer/README.md`). Browsers
sign through it with [NIP-46](https://github.com/nostr-protocol/nips/blob/master/46.md)
(kind 24133, NIP-44 encrypted) over the tenant relay.

### Flow

1. The person signs in by email or OIDC. The web server verifies the sign-in
   and sets the session cookie, exactly as in derived mode.
2. `GET /api/auth/session` calls the signer's `ensure` for the subject
   (`email:<addr>`, `oidc:<iss|sub>`, `telegram:<id>`). The response carries
   `identity.pubkey` and `signer.pubkey` (`SIGNER_PUBKEY`). It carries **no
   `nostrPrivateKey`**.
3. The browser generates a client key for this tab and keeps it in
   `sessionStorage`, never in `localStorage`. It sends the pubkey to
   `POST /api/auth/signer`.
4. The web server calls the signer's `/v1/authorize`. The call is
   HMAC-signed with `SIGNER_API_SECRET` and carries a timestamp, a single-use
   nonce and the body hash. It authorizes exactly that client key for exactly
   this subject, until the session's absolute end. The answer is a
   `bunker://<SIGNER_PUBKEY>?relay=…&secret=…` URL whose secret works once.
5. The browser connects with nostr-tools `BunkerSigner` (core
   `remoteSignerFromBunker`, which checks that the signer answers for the
   session's pubkey). It builds HoloSphere with `signer` instead of
   `privateKey`. Every write, `_members` op, log entry, NIP-42 AUTH, vault
   seal and key grant is then signed or encrypted in the signer.
6. Logout: `DELETE /api/auth/session?client=<pubkey>` revokes that client in
   the signer. `?scope=all` (logout everywhere) revokes every client of the
   subject. The tab then deletes its client key.

On the client, HoloSphere takes any async
`{ pubkey, signEvent, nip44Encrypt, nip44Decrypt }`
(`packages/holosphere/remote-signer.js`). Self-sealed vault records are
NIP-44 to one's own pubkey, so a remote `nip44_encrypt(self)` produces the
same records as a local key, and both kinds of device read each other's
vault. NIP-17 seals are signed remotely; the gift wrap uses a throwaway key,
as NIP-59 requires. Standard-kind projections are off for a remote-signer
instance (they are off in the org edition anyway).

### What the signer enforces

- **Grants.** A client key belongs to one subject. Its `connect` secret is
  single-use. A grant ends at its expiry (capped at 7 days), on revoke, on
  NIP-46 `logout`, or when the subject is suspended.
- **Kinds per role** (`SIGNER_ROLE_KINDS` in core). The default is exactly
  what Holons writes: 30078, 1808, 13/14/1059, 22242, 24133, 0,
  31923/31925, 30402, 30003, 9021 and 5. Anything else is refused. Viewers
  get less.
- **Rate limits** per client key and per subject.
- **Audit.** An append-only, hash-chained log of every operation: subject,
  client, method, kind, event id and time, never content. Check it with
  `holons-signer verify-audit`.
- **NIP-44 only.** NIP-04 is refused.

### Keys at rest

Each user key is sealed with AES-256-GCM under a per-row data key. The data
key is sealed under a KEK from core's `KeyCustody.wrappingKey(row)`: the same
MAC oracles as before (env secret, AWS KMS `GenerateMac`, Cloud KMS
`MacSign`), under a separate domain prefix (`holons-signer-kek-v1`), so a KEK
can never equal a user key. The row id is the AAD of both layers. The signer
reads only its own keys (`SIGNER_KEY_CUSTODY`, `SIGNER_KEK_SECRET`,
`SIGNER_KMS_KEY_ID`). After migration it does not need
`NOSTR_DERIVATION_SECRET`, and neither does the web server.

KEK rotation: set the new `SIGNER_KEK_SECRET` and list the old one in
`SIGNER_KEK_SECRET_PREVIOUS`. Each row is re-wrapped on its next use, and no
user key changes.

### Threat model

| Event | Derived custody (community) | Signer custody (org) |
| --- | --- | --- |
| `NOSTR_DERIVATION_SECRET` leaks | every custodial identity, past and future | nothing, once migrated and the secret is destroyed |
| Web server compromised | every key it derives on request | it can authorize new client keys for subjects while it is compromised (it holds `SIGNER_API_SECRET`), but it cannot extract keys; every signature lands in the audit log |
| Holons ID server compromised | n/a | **every account key it can name**: the ID signer releases a key, sealed to a client key, to whoever holds `ID_SIGNER_API_SECRET` (`SIGNER_ALLOW_RELEASE=1`), and whoever holds `ID_JWT_SECRET` can mint a session for any sign-in. This is why Holons ID has its own secrets and its own signer, shared with no other server, and why its releases are audited. A Business tenant's signer never has release on |
| Browser or device compromised | the user's key, forever | a client key: bounded kinds, rate-limited, revocable, expires with the session |
| Signer state file or DB leaks | n/a | ciphertext only; useless without the KEK |
| KEK leaks (env) | n/a | combined with the state file, every key. Use a KMS so the KEK is recomputed in the HSM per row |
| Member offboarded | their browser keeps the key | `suspend` revokes every client and refuses new ones; `_members` removal stops their writes counting |
| Rotation | everyone at once | per user (`/v1/subjects/rotate`) |

Residual risks:

- The bunker key (`SIGNER_NSEC`) only encrypts the NIP-46 transport. A leak
  exposes request content in transit to someone who also sees the relay
  traffic; it cannot sign as users. Rotate it by changing `SIGNER_PUBKEY` on
  the web server and the gateway together.
- A process memory dump of the signer exposes keys opened in the last
  `SIGNER_KEY_CACHE_TTL_S` (default 300; 0 opens on every use).
- Rate limiting and nonces are per instance. A multi-instance signer needs a
  shared `SignerStore` (DB) and a shared limiter.

### Relay contract

The tenant relay (gateway workstream) must accept kind 24133 tagged
`p=<SIGNER_PUBKEY>` from authenticated connections, including fresh client
keys that are not seated members. It must accept kind 24133 authored by
`SIGNER_PUBKEY`, and let a client read 24133 tagged `p=<itself>`. The bunker
authenticates (NIP-42) as `SIGNER_PUBKEY`.

### Offboarding and per-user rotation

- **Offboarding.** `POST /v1/subjects/suspend {subject}` or `{pubkey}` (core
  `SignerControlClient.suspendPubkey`) revokes every client and refuses new
  ones. `/v1/subjects/resume` undoes it. Removing the seat from `_members`
  remains the org admin's step; the signer cannot write it. That removal is
  enough on its own on a NIP-43 tenant relay: the gateway drops the key from
  its member list and publishes kind 8001, and the signer, which follows
  8001 from the relay key, revokes every client of that key at once. On the
  shared tier (`HOLONS_TENANT_RELAY=shared`) there is no gateway and the
  follower is off: after removing the seat, the web admin calls
  `POST /api/auth/signer/offboard`, which suspends the key through this API
  after checking the caller's rank and the seat.
- **Rotation.** `POST /v1/subjects/rotate {subject}` mints a new random key,
  keeps the old one sealed under `previous`, ends the subject's sessions, and
  returns `{ from, to, proof }`. `proof` is a key-rotation proof signed by the
  old key (`keyRotationTemplate`, tag `holons-key-rotation`, `p` = successor).
  An owner, an admin or the org's server key then runs `@holons/core/org`
  `reseatRotatedKeyEverywhere(hs, holons, proof)`. In each holon where the
  old key holds a seat, this seats the new key at the same rank and removes
  the old seat. A founder stays the anchor; the successor is added as owner.
  Membership is as-of-time, so the old key's history keeps counting. Then
  `privacy.sync` re-grants the holon keys to the new key. Records sealed only
  to the old key's own vault (personal locks) need a re-lock by the new key.
  Not automated yet: calling the re-seat from the admin UI when a rotation
  happens.

### Migration runbook (derived → signer)

Existing npubs must not change. The signer imports each subject's derived key
**once**, using the FROZEN messages (`telegram:<id>`,
`holons-identity-v1:email:<addr>`, `holons-identity-v1:oidc:<iss|sub>`).

1. **Prepare the signer.** Run `holons-signer keygen` to get `SIGNER_NSEC`
   and `SIGNER_PUBKEY`. Choose the KEK (`SIGNER_KEK_SECRET`, or a KMS HMAC
   key). Generate `SIGNER_API_SECRET` (`openssl rand -hex 32`). Give the
   relay gateway `SIGNER_PUBKEY` (see the relay contract above).
2. **List the subjects.** Write one per line (`telegram:…`, `email:…`,
   `oidc:<iss|sub>`): from the session store, the auth logs, the org's
   invites, and the Telegram ids of the members.
3. **Import.** Run
   `NOSTR_DERIVATION_SECRET=… holons-signer import subjects.txt`. Re-running
   it is safe (`unchanged`). A subject that already holds a different key is
   reported as a `conflict` and left alone.
4. **Catch stragglers** (optional, time-boxed). Run `SIGNER_LAZY_IMPORT=1`
   with `NOSTR_DERIVATION_SECRET`: a subject the list missed gets its derived
   key on first sign-in instead of a random one. Turn it off afterwards. From
   then on, new subjects get random keys.
5. **Switch the web server.** Set `KEY_CUSTODY=signer` (the org
   default), `SIGNER_URL` (private), `SIGNER_API_SECRET` and
   `SIGNER_PUBKEY`. Remove `NOSTR_DERIVATION_SECRET` from the web server.
   Sign in and check that `identity.pubkey` equals the old npub.
6. **Destroy the derivation secret.** Delete it from every org deployment's
   env and secret store, once the kiosk, the bot and the shift/flow routes no
   longer read it there (see the NEEDS HUMAN list in
   `docs/business/README.md`). Until then the leak risk of the derived
   identities remains.
7. **Verify.** `holons-signer verify-audit` should report an intact chain.
   The audit should show `import` entries for every subject and `sign_event`
   entries after sign-ins.

Do not rotate the KEK and run the import in the same window. Back up the
signer's store (it holds ciphertext only) before and after the import.
