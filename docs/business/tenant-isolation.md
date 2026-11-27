# Tenant isolation and private-by-default data

Status: phase 0 of the Business edition. Opt-in, per deployment. A
deployment that sets nothing runs the community edition exactly as before.

## What a tenant is

A **tenant** is one organisation running its own Holons deployment: its own
relay, its own namespace, its own members. The edition is resolved once, in
`@holons/core/tenant`:

```ts
import { tenantFactoryOptions } from '@holons/core/tenant';
createHoloSphere({ appName, ...tenantFactoryOptions({ env: process.env }), … });
```

`resolveTenant({ env, config, prefix })` reads a plain env record (and an
optional JSON tenant config) and returns a `TenantProfile`;
`tenantFactoryOptions` turns it into factory options and omits the profile
for a plain community deployment, so that instance is built the same way it
always was. The web app, kiosk, Telegram bot, bot API and MCP server all
resolve it this way. Browsers read the `VITE_`-prefixed keys.

| Key | Meaning |
| --- | --- |
| `HOLONS_EDITION` | `community` (default) or `org` |
| `HOLONS_TENANT` | tenant slug (`a-z0-9-`); required for `org` |
| `HOLOSPHERE_RELAYS` | the relay set; **required** for `org`, which never falls back to the public relays |
| `HOLONS_TENANT_RELAY` | `private` (default for `org`) or `shared`: see "The shared tier" below |
| `HOLOSPHERE_RELAY_AUTH` | NIP-42: `all` (the `org` default), `none`, or a list of relay URLs |
| `HOLONS_PUBLISH` | public channels an admin re-enables: `federation`, `h3`, `projections`, `all`, `none` |
| `HOLONS_TENANT_CONFIG` | the same keys as one JSON object (`{ edition, id, relays, relayAuth, publish }`); env keys win |
| `HOLONS_GENESIS_AUTHORITIES` | keys that found Telegram-born holons (see "Who founds a holon" below); any edition |

A misconfigured `org` tenant fails to start, with an error saying why: no
id, no relay of its own, or a relay that is not a `ws://`/`wss://` URL. It
never starts on the public network instead.

The `@holons/core/edition` feature registry (another workstream) reads the
same `HOLONS_EDITION` to choose vocabulary and modules. Setting it to `org`
also turns on everything below, so an `org` deployment needs the tenant
keys too.

## What `org` changes

| Layer | Community (default) | Organisation tenant |
| --- | --- | --- |
| Relays | `wss://relay.holons.io`, `wss://relay.commonshub.dev` | the tenant's own relay only (`deploy/relay/`) |
| Relay access | open | NIP-42 AUTH before any REQ or EVENT; member keys only (the `_members` fold, NIP-43 joins, a bootstrap list) |
| Record content | plaintext unless a holon locks a lens or card | every privatizable lens sealed (NIP-44) under a holon-wide key; a write that cannot be sealed is **refused** |
| Federation (links, partner fan-out) | as each holon configures | off (`federate` throws, `propagate` skips partners) |
| H3 scalespace (parent-hex climbs, home-hex mirrors) | on | off |
| Standard-kind projections (kind 0, 31923/31925, 30402, 30003 …) and their reverse sync | on | off |

Each channel comes back one at a time with `HOLONS_PUBLISH`. In core code,
`publicationAllowed(hs, channel)` and `assertPublicationAllowed` answer the
question; the holosphere enforces it through `config.publication`.

### Sealed by default

- The **holon-wide scope** `{ holon, lens: '*' }` (`HOLON_SCOPE`) is one
  vault, `_vault/*`, whose key covers every privatizable lens of the holon,
  including lenses created later. It uses the existing NIP-44 vault and
  NIP-17 grant machinery (`packages/holosphere/PRIVACY.md`). Members get the
  key as one grant. Seating or unseating a member runs `sync`, which hands
  the key out or rotates it as it does for a locked lens.
- `createHolon` seals every holon it founds under an `org` tenant
  (`ensureHolonSealed`).
- A holon that came into being another way (Telegram-born, a personal holon
  on first login, adopted from before the tenant) is sealed by its first
  write: the holosphere calls the factory's `autoSeal` hook, and core seals
  the holon when the writing key may `privacy.lock` it (any seated member).
- A write that still finds no scope (the key is not a member) **throws**.
  Plaintext never goes out silently. Tombstones and `local` writes are exempt.

## The shared tier

`HOLONS_TENANT_RELAY=shared` keeps everything `org` means except the relay:
the tenant uses the configured community relays (`HOLOSPHERE_RELAYS`, or the
public defaults) instead of its own.

| Layer | Shared tier |
| --- | --- |
| Record content | sealed by default under the holon key (NIP-44); a write that cannot be sealed is refused |
| Federation, H3, public projections | off unless `HOLONS_PUBLISH` enables them |
| NIP-42 | answered when the relay challenges, never required |
| NIP-43 | skipped (`nostr.nip43 = false`): no join, no claim request, no leave |
| Signer | NIP-46 over the shared relay; the signer's NIP-43 removal follower is off (`HOLONS_TENANT_RELAY=shared` or `SIGNER_TENANT_RELAY=shared`) |
| Offboarding | admin flow: after `removeFromOrg`, the web admin calls `POST /api/auth/signer/offboard`; the server re-checks that the caller is an owner/admin/manager of the org (from its `_members` fold) and that the key is unseated, then `suspendPubkey` |
| Invites | no relay claim; the invitee redeems over the open relay, an admin seats them |
| Where it is visible | `/api/auth/config` -> `tenant` (`tier`, `disclosure`); the admin page shows the panel |

Threat model for a shared tenant (adversary reads the shared relay):

| Adversary | What they get |
| --- | --- |
| Anyone on the internet, relay operator, other tenants | **Metadata**: for every kind-30078 record the `h` (holon), `l` (lens), `d` (holon/lens/item id), `n` tags, the signing pubkey and timestamps; the never-private lenses in clear (`settings`, `_members` with roles, `_vault` wrapped keys, `users` profiles, `federation`, kind-1808 logs); NIP-29 group state, join requests and gift-wrap recipients; sizes and timing. They can also write to the relay, but a stranger's records are not accepted by the holon's read authority. |
| The same adversary | **No content** of sealed lenses; no member signing keys (they stay in the signer). |
| Public Nostr clients | nothing projected unless `HOLONS_PUBLISH` enables it |
| A removed member | as on the private tier (what they read; forward-only revocation), plus: their signer key is suspended by the admin flow. Without that call their open tabs keep signing until the grant expires (`SIGNER_MAX_CLIENT_TTL_S`), because no relay-side removal exists |
| A current member | everything in their holons, as on the private tier |
| Relay write availability | the shared relay may rate-limit, drop or reorder; local-first stores and the outbox absorb it; a relay that rejects large events or whole kinds can break sync |

What the customer must be told: the content is encrypted, **the organisation
graph is not hidden** (who is in it, who wrote when, which lenses exist).
Organisations that cannot accept that use the private tier. The statement
lives in one place, `@holons/core/tenant` `sharedTierDisclosure`, and is
mirrored in `legal/business/security-overview.md`.

Not covered on the shared tier: relay-side access control (anyone can read
the metadata), per-tenant relay rate limits, and the removal-event path for
the signer.

## Threat model

Assets: the content of an organisation's records (tasks, events, expenses,
notes, inventory, roles …), its membership, and its activity patterns.

| Adversary | Before (community) | With an `org` tenant |
| --- | --- | --- |
| Anyone on the internet | reads every record on the public relays | cannot connect usefully: REQ/EVENT need AUTH by a member key. A non-member key may only talk NIP-46 to the tenant signer, or join with a claim |
| Another tenant / community holon | reads everything; may federate | not on the relay; federation off |
| Public Nostr clients | see projected events (profiles, calendars, listings) | nothing is projected |
| Relay operator (us, if we host) | everything | ciphertext of sealed lenses, plus the metadata listed below |
| A removed member | everything | what they already read; new writes use a rotated key (revocation is forward-only). Once the `_members` log unseats them the relay drops them from its member set within a moment and closes their open connections |
| A current member | everything in their holons | everything in their holons. The tenant relay does not partition between teams; holon keys do |
| A compromised member device | everything that key can read | a revocable, expiring NIP-46 client key: the user key stays in the tenant signer (`docs/identity-custody.md`), and the signer enforces kinds, rate limits and an audit log |

### What is still exposed, and why

On the tenant's own relay these are visible to the **relay operator** and to
any **authenticated member key**, not to the public:

- **Event tags of every kind-30078 record**: `h` (holon id), `l` (lens
  name), `d` (`holon/lens/item-id`), `n` (namespace), plus `pubkey` and
  `created_at`. Relays need them to filter (`#h`, `#l`, `#d`), and every read
  path, catch-up cursor and live subscription relies on them. Hashing them
  would need a keyed mapping that every member and every surface shares, and
  a different read path. That is deferred (see "Not yet" below). Exposure is
  therefore limited to the tenant boundary. Item ids are random or slugs;
  they carry no content unless a surface puts content in an id.
- **Never-private lenses**, which stay plaintext: `settings`, `_members`,
  `_vault` (holds only wrapped keys), `users` (member profiles: names,
  avatars), `federation`, the global tables, and other machinery listed in
  `NEVER_PRIVATE_LENSES`. Membership and authority are checked from these,
  so they cannot be sealed under keys they define.
- **Append-only protocol logs** (kind 1808: fund claims, mints, rights,
  votes, membership): the read authority verifies them, so they stay
  plaintext.
- **Lenses carried on standard kinds** (shifts: NIP-52 / 31926): a sealed
  NIP-52 event is no longer NIP-52.
- **Explicit protocol events** published straight to the relays: NIP-29 group
  state (39000–39002, including the holon name), join requests (9021),
  kind-0 profiles written by `publishProfile`, and NIP-17 gift wraps (the
  recipient `p` tag is visible, the content is not).
- **Traffic analysis**: event sizes, timing, the authenticated pubkey per
  connection.

Off the relay: the local store (IndexedDB or file) holds decrypted records
on each device. The bot or server key (`HOLOSPHERE_NSEC`) is a member and
reads everything its holons hold.

## The tenant relay

`deploy/relay/` (not deployed by the repo):

- `strfry.conf`: strfry with 64 KB events, 20 REQs per connection, and
  negentropy off (negentropy would bypass the read gate).
- `auth-gateway.mjs`: the only public listener. It serves the NIP-11
  document (`self` = the relay key, NIPs 42 and 43), sends a NIP-42
  challenge on connect and verifies the AUTH event (kind 22242, challenge,
  relay URL, ±10 minutes, signature). Any key may authenticate; membership
  decides each message. Members read and write; a non-member may only send
  NIP-46 (kind 24133) to the tenant signer and read the replies addressed to
  it, and send NIP-43 join/leave requests. It enforces NIP-70 (a `-`-tagged
  event only from the key that authenticated).
- NIP-43 in the gateway (strfry has none): the 13534 member list and
  8000/8001 changes, signed by the relay key; claims (28935) minted for
  members whose rank may invite; joins (28934) with a claim; leaves (28936).
- `membership.mjs`: the member set is bootstrap (`bootstrap.txt`, the relay
  key, the signer) plus the seats of the tenant's holons' signed `_members`
  logs plus NIP-43 joins, minus leaves. The gateway reads `_members` over its
  own connection to strfry and folds it with holosphere's `buildTimeline`.
  The holons that count are `MEMBER_HOLONS`, or those founded by a bootstrap
  key, so a member cannot widen the relay by founding a holon. It fails
  closed until the first fold completes, and persists to
  `state/membership.json`.
- `write-policy.mjs` + `policy.mjs`: strfry's write-policy plugin applying the
  same rule a second time over the bootstrap list and the state file. NIP-17
  gift wraps (signed by throwaway keys) are accepted only when every
  recipient is a member. The relay's own NIP-43 kinds are accepted only from
  the relay key.

**Invites reach a members-only relay.** An org invite carries a NIP-43
claim that the relay minted for the invite's one-off key
(`@holons/core/org` `createInvite`). The invitee joins with it before
anything else (`joinWithInvite`, `redeemInvite`). The invite token signs the
claim proof for their key, so the claim is useless without the token and
admits one key. The invitee can then read the invite and write the
redemption before an admin seats them; the seat itself is still the
admin's `acceptRedemptions`.

The client side is `nostr.auth` in the relay transport
(`packages/holosphere/relay-transport.js`). It answers a challenge only from
a relay it is configured for, because authenticating to a public relay would
hand it our pubkey. It answers with the instance key or `nostr.authSigner`.
It retries a REQ that was CLOSED or an EVENT that was refused with
`auth-required:`. `restricted:` and `blocked:` are terminal and are not
retried. NIP-43 is there too: with `nostr.claim` the transport joins every
relay it authenticates to that advertises NIP-43 on first connect, before
any read or write; `joinRelays`, `leaveRelays` and `requestRelayClaim` do
the same at runtime (`packages/holosphere/relay-access.js` holds the claim
format).

Tests: `packages/holosphere/test/relay-auth.test.js` (transport against a
mock AUTH relay), `test/tenant-relay-gateway.test.js` (the real gateway in
front of a plain relay: membership fold, NIP-43 join/leave/claims, 13534,
NIP-46 to the signer), `test/relay-access.test.js`, `test/privacy-holon-scope.test.js`, and the core
specs in `src/tenant/`, `src/holosphere/factory.test.ts` and
`src/holons/index.test.ts`.

## Who founds a holon: reader-side genesis pinning

The tenant gateway refuses a `_members` genesis for a holon it already knows
a founder of. A public relay refuses nothing. This matters for the shared
tier, where an org runs on the community relay with sealed content. There,
anyone could publish a backdated genesis for an org holon. A fold that takes
the earliest genesis would then make that stranger the owner: they could
seat keys, mint invites and receive the holon key. So the rule is also
applied on the **reader** side, by every reader, from the holon id
(`packages/holosphere/genesis.js`; full text in
`packages/holosphere/GENESIS.md`):

| Id | Founder |
| --- | --- |
| self-certifying `holon_` + 30 symbols | the key the id commits to (a salt plus a hash of the founder's pubkey with it). Every holon `createHolon`, `createOrganization` and `createTeam` mint is one |
| a 64-hex pubkey (personal holon) | that key |
| a Telegram chat id | the bot keys in `HOLONS_GENESIS_AUTHORITIES`; trust on first use when none are named |
| anything else (legacy `holon_`/`hub_`, slugs) | any key, pinned in the reader's local store the first time it folds the holon (trust on first use) |

A genesis by any other key is ignored whatever its `created_at`. On a pinned
holon, one dated earlier than the pinned founder's is reported once
(`genesis.onConflict`, default `console.warn`). Holosphere's fold, core's
read enforcement (`readMembersLog`, `resolveHolonAuthority`,
`writeAcceptance`), the privacy layer, the capability table (`mayFound`) and
the gateway's membership fold (`deploy/relay/membership.mjs`, whose
persisted pins are the same rule's) all use this one function. The gateway
also refuses at write time a genesis the id forbids, even for a holon it has
never seen. Holons that exist today keep their ids and read as before. No
data migrates.

What remains: a reader that first meets a **legacy** holon after a backdated
genesis is already on the relay cannot tell which one is real. An operator
pins the known founder (`setGenesis`), or the holon moves to a
self-certifying id. Telegram holons are only protected by trust on first use
until the deployment names its bot keys. Org holons created by this edition
have self-certifying ids, so on the shared tier neither of these applies to
them.

## Not yet (follow-ups)

- **Tag minimisation** (hashed `h`/`l`/`d` under a tenant key) needs a
  read-path redesign. It is a phase-1 decision.
- **Per-team relay partitioning**: today the relay boundary is the tenant,
  and inside it holon keys are the boundary.
- **Crypto-shredding / erasure**: dropping a holon key does not erase
  ciphertext already on the relay or on devices. A GDPR erasure procedure
  needs relay-side deletion plus key destruction.
- **Re-enabling a channel** is deployment-wide (`HOLONS_PUBLISH`). There is no
  per-holon admin toggle yet.
- The kiosk's server-side calendar feed (`apps/kiosk/src/lib/server/feedEnv.ts`)
  still resolves relays on its own. A sealed holon's feed would be empty
  there anyway, because a public ICS URL cannot carry a key.
