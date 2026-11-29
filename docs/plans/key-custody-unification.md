# Plan: one key path (custody unification)

Status: all six phases done 2026-11-29, uncommitted and not deployed. See "What is left".

## Why

Holons has two separate questions about a member's key:

1. **Who are you?** The identity provider: Telegram, email or OIDC. Core
   reduces each to one shape, `CustodialSubject = { provider, subject }`.
2. **Where does your key come from?** The custody, set by `KEY_CUSTODY`:
   - `env` / `aws-kms` / `gcp-kms`: derived, `HMAC(master secret,
     "<provider>:<subject>")`. The master secret is `NOSTR_DERIVATION_SECRET`
     or lives inside a KMS. Same person, same key, nothing stored.
   - `signer`: the tenant NIP-46 signer holds a random key per person
     (`packages/signer`). No master secret is used, except the one-off
     `SIGNER_LAZY_IMPORT` migration.

Passkey, own-Nostr-key and Ethereum sign-in are self-custody and never touch
the master secret.

The web already resolves keys through `custodyFromEnv` (see
[identity-custody.md](../identity-custody.md)). The kiosk, wequest, the bot
and two core modules do not: they read `NOSTR_DERIVATION_SECRET` themselves and
call `deriveTelegramNostrKey` and friends directly. They produce the same
bytes, so pubkeys agree. But on those surfaces `KEY_CUSTODY`, KMS, rotation
(`NOSTR_DERIVATION_SECRET_PREVIOUS`) and the signer simply don't apply.

**Goal:** `custodyFromEnv` is the only reader of the master secret. Every
surface asks the custody layer for a key, so one setting means the same thing
everywhere. The signer's import tooling (`packages/signer/src/main.ts`,
`config.ts` lazy import) keeps reading the old secret on purpose.

**Invariant:** no pubkey changes. Every key the master secret produces is
`HMAC(secret, message)`, so the custody layer can produce all of them
byte-for-byte:

| Key | Message |
| --- | --- |
| member (Telegram) | `telegram:<id>` |
| member (email) | `holons-identity-v1:email:<address>` |
| member (OIDC) | `holons-identity-v1:oidc:<issuer+sub>` |
| identity provider | `holons-identity-v1:service:identity-provider` |
| shift coordinator | `holons-identity-v1:service:shift-coordinator` |

Each message gets a `:<n>` counter suffix on an out-of-range scalar.

## Call sites today

| Where | What it does |
| --- | --- |
| `apps/kiosk/src/lib/server/telegramAuth.ts` (`authConfig`, `derivedKeyFor`), `routes/api/auth/{session,telegram/webapp}` | Returns the member key to the browser |
| `apps/kiosk/src/routes/api/shifts/{occurrence,rsvp}`, `routes/api/flows/log` (6 reads) | Signs as the member or coordinator |
| `apps/wequest/src/lib/server/telegramAuth.ts` | Own copy of the Telegram config + OIDC flow |
| `packages/telegram-ui/src/`: `Keys`, `GovernanceVotes`, `Shifts`, `FundClaims`, `JoinRequests`, `protocolContext`, `createHoloSphere` | Signs as members; computes member pubkeys to check authorship |
| `packages/core/src/holosphere/signers.ts` (`createIdentityContext`) | Member, identity-provider and coordinator signers |
| `packages/core/src/holons/requests.ts` | Verifies Telegram join claims |
| `apps/web/src/lib/server/auth/context.ts` | Already uses `custodyFromEnv` |

## Phases

### 1. Core: the custody layer produces every key (done)

- A `service` subject (`ServiceSubject`, `KeySubject = CustodialSubject |
  ServiceSubject`). `custodialDerivationMessage` maps it to
  `holons-identity-v1:service:<name>` for the two named keys only. It is kept
  out of `CustodialSubject` and `CUSTODIAL_PROVIDERS` on purpose, so no
  session or signer row can name a service key.
- `createCustodyKeys(custody)` in `core/auth/custody-keys.ts`: memoized
  `memberKey(telegramId)`, `memberPubkey(telegramId)` and
  `serviceKey('identity-provider' | 'shift-coordinator')`. Derived keys never
  change, so an in-process cache is safe. Under KMS that is one call per
  subject per process. Failures are not cached; the cache holds 10 000 keys.
- **The gate for every later phase:** `core/auth/custody-parity.test.ts`. The
  custody path equals `deriveTelegramNostrKey`, `deriveIdentityProviderKey`
  and `deriveShiftCoordinatorKey`, including the counter retry (forced, since
  a real one has probability ~2^-128).
- `scripts/check-custody-parity.mjs` is the local check against the real
  secret (see "Checks before each deploy").
- Found on the way: the custody trims the secret, and so do most call sites,
  but the bot's `Shifts` and `protocolContext.memberNames` do not. A secret
  with surrounding whitespace would move those two in phase 5. The script
  checks for it.

### 2. Core: callers take custody, not a secret (done)

- `createIdentityContext({ custody })` replaces `{ derivationSecret }`. Its
  resolvers (`memberSigner`, `memberPubkey`, `providerSigner`, …) are async;
  the `NostrSigner` they resolve to still signs synchronously.
- No custody resolves to null ("signing unavailable", as before). A custody
  that fails (a KMS outage) rejects instead, so a member-signed vote or claim
  never silently becomes one the holon key signs on their behalf.
- `holons/requests.ts` `describeApplicant` takes a `memberPubkey(id)` function
  instead of `opts.secret`.
- **Changed from the first draft:** the callers had to move in the same step.
  The bot is plain JS, so an un-awaited `!identity.memberSigner(id)` would
  have typechecked and turned every vote and claim into a member-signed one.
  So the 6 kiosk reads (`api/shifts/{occurrence,rsvp}`, `api/flows/log`) and
  the bot's `GovernanceVotes`, `FundClaims`, `Shifts`, `protocolContext` and
  `JoinRequests` now await the context. They still build their custody from
  the secret they read themselves (`custodyFromEnv({ NOSTR_DERIVATION_SECRET })`;
  the bot through `packages/telegram-ui/src/custody.js`), so `KEY_CUSTODY`
  does not reach them yet. Phases 4 and 5 swap that one argument.
- **Moved to phase 5:** `derive.ts` stays exported from `@holons/core/auth`
  until the last direct callers are gone (kiosk `telegramAuth.ts`, bot `Keys`,
  `JoinRequests`, `createHoloSphere`, `protocolContext.memberNames`).

Phases 1–2 change no behaviour, with one exception: the bot's `Shifts` now
trims the secret like every other surface.

### 3. One auth config, in `@holons/auth-server` (done)

A new source-only package, `packages/auth-server`, holds the server half of
sign-in for the three SvelteKit apps (decision 3). It needs no build step:
the apps bundle it through Vite, so no deploy command changed.

- `telegram-oidc.ts`: the Telegram OIDC round trip (PKCE, authorization URL,
  code exchange, id_token check). There were three copies (web, kiosk,
  wequest); now there is one.
- `session.ts`: the web's session code (lifetimes from the auth policy,
  revocation), now taking a per-app realm (JWT issuer + audience). The apps
  share `AUTH_JWT_SECRET`, so the realm is what keeps their sessions apart;
  a context without one is refused.
- `context.ts`: `buildAuthContext(env, { realm, edition, … })`, moved from
  the web. It returns the JWT secret, policy, session context, custody,
  memoized `keys`, the signer client and the Telegram client (with
  `TELEGRAM_OIDC_CALLBACK_ORIGIN`). `signerCustody: false` makes
  `KEY_CUSTODY=signer` a reported error (decision 1).
- `session-response.ts`: the web's `buildSessionResponse`.
- The web keeps thin `auth/session.ts` (cookie name + realm) and
  `auth/context.ts` (edition pin, mail transport, KMS clients, memo).

### 4. Kiosk and wequest adopt it (done)

- Both `telegramAuth.ts` files are rebuilt over the shared context. Their
  own `authConfig()`, session minting and the kiosk's `derivedKeyFor` are
  gone. Both pin the community edition, since in dev they share one root
  `.env` with the Business dashboard.
- The kiosk's 6 shifts/flows reads use `authContext().identity`, built once
  per process from the shared custody.
- Kiosk and wequest gain session revocation and the `AUTH_SESSION_*`
  lifetimes. Sessions people already hold stay valid (tested with a token
  minted the old way).
- `KEY_CUSTODY=signer` on the kiosk: logged, signing routes answer 501 with
  the reason, logins become profile-only. It never derives from the secret.

### 5. Bot adopts it (done)

- `packages/telegram-ui/src/custody.js` `botKeys()` is the bot's one custody,
  built once from the env. `Keys`, `JoinRequests`, `GovernanceVotes`,
  `FundClaims`, `Shifts`, `protocolContext` and `createHoloSphere` ask it;
  none reads the secret or derives a key itself.
- `KEY_CUSTODY=signer` is refused with an error in the log, and member
  signing is off (decision 1).
- **Not in the first draft:** a KMS is refused on the bot too. holosphere's
  projector signs inside a synchronous write, so the bot needs keys at once.
  The env-secret custody got `deriveKeySync` for that; a KMS custody has
  none.
- **Changed from the first draft:** `derive.ts` stays exported from
  `@holons/core/auth`. Some 15 test files across five packages use the three
  functions as the reference the custody path is compared with. Instead,
  `core/auth/one-key-path.test.ts` fails if any non-test file calls them or
  reads `NOSTR_DERIVATION_SECRET`.

### 6. Env and docs (done)

- `.env.example`: `KEY_CUSTODY` is described as one switch for every surface,
  with what the kiosk and bot refuse.
- `docs/identity-custody.md` has a "One key path" section and lists the
  service-key messages.

## What is left

- **Nothing is committed or deployed.** The prod bot (pm2 on the droplet) and
  the Netlify sites pick this up only on a redeploy; run the checks below
  with each deployment's own secret first.
- **KMS on the bot** needs an async projector in `packages/holosphere`
  (`projections.js` `eventsForWrite` and its callers). Until then the bot
  runs on `KEY_CUSTODY=env` only.
- **Kiosk and wequest keep their own session response shape**
  (`{ user, nostrPublicKey, nostrPrivateKey }` / `{ key }`), not the web's
  `buildSessionResponse`. Adopting it means changing both clients and
  deciding what a profile-only login looks like in that shape.
- **Kiosk login methods (`VITE_KIOSK_LOGIN`)** still come from the kiosk's
  own setting, not the shared `AUTH_METHODS` policy.
- **Found on the way, not fixed:** the bot's `notifyNostr` (NIP-17 DMs to
  members) reads `projectionHost.notifier`, which nothing ever sets, so it
  always returns false.

## Checks before each deploy

- The phase 1 equality tests pass.
- **Local check against the real secret:** the old and new paths give the same
  pubkey for a known Telegram id, for the provider key and for the coordinator
  key. `node --env-file=.env scripts/check-custody-parity.mjs [telegramId …]`
  prints only `true`/`false`, never keys. Run it with each deployment's own
  secret (dev, the droplet, each Netlify site).
- `pnpm -r typecheck && pnpm test && pnpm lint` pass, and core `dist/` is
  rebuilt. Apps import `@holons/core` from `dist/`, so a stale build hides
  the change.
- Prod bot (pm2 on the DO droplet) and kiosk Netlify sites redeploy only after
  these checks pass; confirm before touching the droplet.

## Decisions (Roberto, 2026-11-29)

1. **Signer mode stays web-only.** The bot and kiosk fail loudly on
   `KEY_CUSTODY=signer`: the signer's control API has no "sign as this
   member" endpoint, and Business turns Telegram off by default.
2. **Service keys under KMS are a planned rotation**, like member keys. No
   special case in code. Importing the current secret as KMS key material
   keeps every key, including the pinned `SHIFTS_COORDINATOR_PUBKEY`.
3. **The shared server-side auth code lives in a new package,
   `packages/auth-server` (`@holons/auth-server`)**, not in core. It needs
   `jose`, `node:crypto`, a file store and mail wiring; core has none of
   those and browsers import `@holons/core/auth`. Wherever phase 3 below says
   "core", read this package.

## Estimate

About 5–6 days was the estimate for the first draft.
