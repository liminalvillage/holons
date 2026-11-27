# Tenant relay: one organisation's own Nostr relay

A members-only relay for a Holons organisation tenant (`HOLONS_EDITION=org`).
strfry stores the events. A small NIP-42 / NIP-43 gateway in front of it is
the only public listener. Read [docs/business/tenant-isolation.md](../../docs/business/tenant-isolation.md)
first for the threat model.

```
client ──wss──▶ TLS proxy ──▶ auth-gateway.mjs :7778 ──ws──▶ strfry :7777
                               (NIP-11, AUTH, NIP-43,        (write-policy.mjs)
                                membership fold)
                                      │ own REQ for `_members`
                                      └────────────────────────▶ strfry
```

**Nothing here is deployed by the repo.** Pin image tags before production.

## Files

| File | Role |
| --- | --- |
| `strfry.conf` | strfry: 64 KB events, 20 REQs per connection, negentropy off, write-policy plugin on |
| `auth-gateway.mjs` | the gateway: NIP-11 document, NIP-42 AUTH, NIP-43 (13534 / 8000 / 8001, join 28934, claims 28935, leave 28936), NIP-70, the per-message membership rule |
| `membership.mjs` | who is a member: bootstrap ∪ the `_members` fold ∪ NIP-43 joins − leaves; persisted to `state/membership.json` |
| `policy.mjs` | the shared write rule (members write; the signer's NIP-46 traffic; gift wraps to members; the relay's own kinds from the relay key only) and what a non-member may read |
| `write-policy.mjs` | strfry plugin: the same rule again on every stored event, over the bootstrap list plus the gateway's state file |
| `bootstrap.example.txt` | template for `bootstrap.txt` (gitignored): the first owner and the server/bot keys |
| `Dockerfile`, `Dockerfile.strfry`, `docker-compose.yml` | gateway image (built from the repo root: it imports `packages/holosphere`), strfry plus Node for the plugin, and the two together |

The gateway reuses holosphere's own modules instead of copies:
`signing.js` `buildTimeline` (the `_members` fold every reader runs),
`capabilities.js` (which ranks may invite) and `relay-access.js` (NIP-43
claims and proofs, shared with the client transport).

## Run

```sh
cp bootstrap.example.txt bootstrap.txt     # the first owner's key, the bot/server key
RELAY_URL=wss://relay.acme.example \
RELAY_SECRET=<64 hex, the relay's own key> \
SIGNER_PUBKEY=<hex, the tenant's NIP-46 signer> \
docker compose up -d
# TLS proxy: wss://relay.acme.example → 127.0.0.1:7778
```

| Env | Meaning |
| --- | --- |
| `RELAY_URL` | the exact public URL clients connect to. The AUTH event's `relay` tag is checked against it, ignoring case, default ports and trailing slashes |
| `RELAY_SECRET` | the relay key. Its pubkey is NIP-11 `self` and signs 13534, 8000, 8001 and 28935. Claims are signed with it, so rotating it voids every outstanding claim |
| `SIGNER_PUBKEY` | the tenant signer (NIP-46). Its kind-24133 traffic passes for non-members; it is a member itself |
| `BOOTSTRAP_FILE` | `./bootstrap.txt`, re-read on change |
| `MEMBERSHIP_FILE` | `./state/membership.json`: written by the gateway, read by the write policy (shared volume) |
| `MEMBER_HOLONS` | comma list of holon ids whose `_members` logs seat relay members. Default: every holon whose log was founded by a bootstrap key |
| `HOLONS_NAMESPACE` | only `_members` envelopes with this `n` tag count (set it when several namespaces share the relay) |
| `HOLONS_GENESIS_AUTHORITIES` | comma list of keys that found Telegram-born holons (the genesis rule, `packages/holosphere/GENESIS.md`). Default none |
| `CLAIM_TTL_DAYS` | lifetime of a minted claim (30) |
| `RELAY_NAME` | NIP-11 `name` |

Point the deployment at it:

```sh
HOLONS_EDITION=org
HOLONS_TENANT=acme
HOLOSPHERE_RELAYS=wss://relay.acme.example
# VITE_ twins for the web app and the kiosk
```

## NIP-46 signer traffic

The org edition's key custody is a NIP-46 signer (`packages/signer`). Its
bunker pubkey is **`SIGNER_PUBKEY`**. Browsers talk to it with throwaway
client keys that are not seated members, so the relay must carry:

- kind 24133 tagged `p=<SIGNER_PUBKEY>`, from any authenticated connection;
- kind 24133 authored by `SIGNER_PUBKEY` (tagged `p=<client>`);
- REQs for kind 24133 tagged `p=<the authenticated key>`.

The signer authenticates (NIP-42) as `SIGNER_PUBKEY`. This rule belongs to
the gateway and the allow-list job.

## Membership

The member set is computed, not edited:

```
members = bootstrap (bootstrap.txt + relay key + signer)
        ∪ seats of the tenant's holons' signed `_members` logs
        ∪ keys that joined with a valid NIP-43 claim
        − keys that sent a NIP-43 leave (until seated again, or a new join)
```

- **`_members` fold.** The gateway keeps its own REQ open on strfry for
  every kind-30078 `_members` envelope, verifies each, and folds them with
  holosphere's `buildTimeline` (genesis, as-of-time add/remove, rank
  checks), after holosphere's genesis rule (`genesis.js` `chooseFounder`)
  has picked the founder: a self-certifying `holon_` id names its founder,
  any other id is pinned in the state file on first fold. A genesis the rule
  refuses, or one for a holon that already has a founder here, is refused
  at write time too. Seating someone in the organization (an admin in `/admin`, an
  accepted invite) admits them to the relay within a moment; unseating
  removes them and closes their open connections.
- **Which holons count.** `MEMBER_HOLONS`, else holons founded by a
  bootstrap key: the organization the first owner founded (every invited
  person is seated there, team invites included). A member who founds a
  holon of their own cannot widen the relay with it.
- **Fail closed.** Until the first fold has completed after a start, only
  bootstrap keys and recorded joins are members. A missing or torn state file
  reads as empty.
- **Changing the bootstrap list** needs no restart: both processes re-read
  it.

## NIP-43

- **NIP-11** (`GET` with `Accept: application/nostr+json`) lists
  `supported_nips` `[1, 11, 42, 43, 70]` and `self` (the relay key), with
  CORS open so browsers can read it.
- **13534** (the member list: `-` tag and one `member` tag per key) is signed
  by the relay key and re-signed on every change, together with an **8000**
  (added) or **8001** (removed) event per key. The gateway answers REQs for
  these kinds itself, both stored results and live, so they never depend on
  strfry's handling of NIP-70 protected events. Members only.
- **28935 claims.** A member whose rank may invite (an org owner or admin,
  or a team manager in a folded holon) sends `REQ` for `kinds: [28935]`,
  optionally with `#p: [<target>]`. The gateway answers with one
  relay-signed claim (`claim`, `p`, NIP-40 `expiration` tags) and EOSE.
  Claims are self-verifying (`h43.1.<nonce>.<exp>.<target>.<sig>`), recorded
  in the state file, and used by one key only.
- **28934 join.** Sent by the authenticated key (NIP-70), `created_at`
  within ±5 minutes, with a `claim` tag. A claim targeted at another key
  also needs a `proof` tag: that key's signature that this joiner may use it
  (see `packages/holosphere/relay-access.js`). Answers:
  `info: welcome to <url>!`, `duplicate: you are already a member of this
  relay.`, or `restricted: that invite code is expired.` / `… is an invalid
  invite code.` / `… has already been used.` / `… is for another key.`
- **28936 leave.** Needs the NIP-70 `-` tag and `created_at` within ±5
  minutes, from the authenticated key. Access is revoked and the connection
  closed. A bootstrap key cannot leave; the operator removes it from
  `bootstrap.txt`.

**Org invites ride on claims.** `@holons/core/org` `createInvite` asks the
relay for a claim targeted at the invite's one-off key and puts it in the
link fragment next to the token. The invitee's browser joins with it before
anything else (`joinWithInvite`, also run by `redeemInvite`): the token signs
the claim proof for their key. A newly invited person can therefore read the
invite and write their redemption before an admin seats them. A leaked link
without the token is useless, and the claim admits one key.

## NIP-46 (the tenant signer)

A browser's NIP-46 client key is not a member. The gateway lets it do
exactly one thing: talk to `SIGNER_PUBKEY`.

- `EVENT` kind 24133 authored by the signer or `p`-tagging it passes, even
  before AUTH (the event authenticates itself). Any other event from a
  non-member is refused (`auth-required:` before AUTH, `restricted:` after).
- `REQ` from an authenticated non-member is allowed only when every filter
  asks for kind 24133 alone with `#p` set to the authenticated key. Before
  AUTH, it must also name `authors: [<signer>]`.

## Local check

`packages/holosphere/test/tenant-relay-gateway.test.js` runs the gateway in
front of a plain relay (mini-relay standing in for strfry): policy unit tests,
the membership fold and state file, the NIP-11 document, a member round-trip,
anonymous and stranger reads, join with a claim (including the transport's
first-connect join), invalid, expired, foreign and spent claims, leave, 13534
and 8001 following a `_members` removal, NIP-46 to the signer from a
non-member, and NIP-70. `test/relay-access.test.js` covers the claim format.
To try the write policy by hand:

```sh
echo '{"type":"new","event":{"id":"1","kind":1,"pubkey":"<hex>","tags":[]},"sourceType":"IP4"}' \
  | BOOTSTRAP_FILE=./bootstrap.txt MEMBERSHIP_FILE=./state/membership.json node write-policy.mjs
```
