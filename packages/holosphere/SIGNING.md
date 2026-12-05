# Signing (Phase 1) — sign-on-write + relay persistence

Opt-in NIP-01 signing for HoloSphere. When enabled, every `put` also publishes a
**signed Nostr event** to your relay(s), so your data is durable beyond one device
and portable across relays. Since 2.0 the constructor's `relays` do this for every
write; `enableSigning` remains for the read-side modes (shadow / enforce) and for
instances built without relays.

Requires the optional `nostr-tools` dependency (loaded lazily, only when enabled).

## Quick start

```js
import HoloSphere from 'holosphere';
import { generateSecretKey } from 'holosphere/nostr-events.js';

const sphere = new HoloSphere({
  appName: 'my-app',
  privateKey: generateSecretKey(),            // your actor key
  store: { adapter: 'memory' },
});

await sphere.enableSigning({
  relays: ['wss://relay.example.com'],         // one or more Nostr relays
});

// Writes as usual — now also signed + published to the relay(s):
await sphere.put('89283082803ffff', 'tasks', { id: 'task-1', title: 'Repair the well' });
```

Without `enableSigning()` nothing changes — signing is strictly opt-in.

**Transparent once enabled.** Domains keep calling `put` / `get` / `getAll` / `delete` /
`subscribe` exactly as before — holosphere does the rest:
- `put` is signed automatically; `delete` writes a signed tombstone (an unauthorized
  key can't drop your data, and a per-actor record can be retracted by its owner).
  Writes are **race-free**: the signed envelope is issued *before* the raw write, so a
  read (or subscriber) immediately after `await put` already resolves the new value.
- `get` / `getAll` / `subscribe` resolve through verify → read-list filter → collapse
  (singleton) or per-author aggregate. Resolution reads the **signed envelope store**,
  so scribbling or deleting a raw slot can't change what you see. `subscribe` also
  **notifies on deletes** — `callback(null, key)` when an item is removed.

The only things the app declares are *that* signing is on (`enableSigning`) and *which*
lenses are per-author (`perActorLenses`). Note: a per-author collection must be its own
lens of records (write `id` = subject) — an array embedded inside another item is still
one blob and can't be merged transparently.

**Globals are just holon-less get/put.** `getGlobal`/`putGlobal`/`getAllGlobal`/
`deleteGlobal` are thin aliases for `get`/`put`/`getAll`/`delete` with `holon = null`
(data at `appname/table/key`). Global tables hold infrastructure (e.g. the federation
config) and skip signing/resolution.

## Recover after data loss

If the local store is lost, every read of a lens rebuilds it from the relay
(signatures are re-verified; forgeries dropped); a store can also be moved with
`exportEvents()` / `importEvents()`:

```js
const events = await sphere.exportEvents({ holon: '89283082803ffff', lens: 'tasks' });
await other.importEvents(events);
```

## Switching relays — taking your data with you

**This is the answer to "how do I move all my data when I switch relays."** Because
every record is a *signed, content-addressed* event, moving relays is just **copy**:
read your events from the old relay and republish the **same** events to the new one.
Signatures stay valid (nothing is re-signed) and ids dedup, so it is idempotent and
trustless — the new relay can verify everything without trusting the old one.

```js
// Move EVERYTHING you've authored (across every holon & lens) to a new relay,
// then switch to it:
const { total, moved, switched } = await sphere.migrateRelays({
  to: ['wss://new-relay.example.com'],
  switch: true,                 // start using the new relay after the move
});

// Or mirror to several relays for redundancy instead of moving:
sphere.setSigningRelays([
  'wss://relay-a.example.com',
  'wss://relay-b.example.com',
]);
// subsequent writes fan out to all of them
```

How it works under the hood (`migrateRelays`):
1. `querySync(from, { authors: [you] })` — fetch **all** your signed events from the
   old relay(s) in one query (no per-holon bookkeeping needed; your pubkey is the
   index).
2. Re-`publish(to, event)` each event **verbatim** to the new relay(s).
3. Optionally `switch` your active relay set to the new ones.

Because the relay never holds your key, it can serve or withhold but never forge —
so your identity and history are yours, independent of any single relay. Running >1
relay (mirror) means no relay is a single point of failure; losing one costs nothing.

### Narrower moves

```js
// move just one holon/lens:
await sphere.migrateRelays({ to: ['wss://new'], filter: { '#h': ['<holon>'], '#l': ['tasks'] } });
```

## Shadow mode — measure the forgery surface before enforcing

Before Phase 2 turns on *authorized read* (where only signed, authorized data is
displayed), shadow mode lets you measure how much existing data would be affected —
**without changing anything that's returned**. With `shadow: true`, each `put` also
keeps its signed event in the store's events table (invisible to normal reads), and reads classify every item as **accounted** (backed by a valid signature)
or **would-drop** (unsigned / mismatched / invalid signature).

```js
await sphere.enableSigning({ relays: ['wss://relay'], shadow: true });

// ... app runs normally; getAll output is identical to before ...

// audit a lens on demand:
const r = await sphere.auditLens('89283082803ffff', 'tasks');
// { items: 1200, accounted: 1187, wouldDrop: 13, unsigned: 13, invalidSig: 0, mismatch: 0 }

// or read the cumulative report across all reads:
const report = sphere.getShadowReport();
// report.byPubkey shows which keys account for which volume of data
```

`wouldDrop` is exactly what Phase 2's authorized-read would hide. Watching it go to
~0 as clients adopt signing is the green light to flip enforcement on.

## Authorized read — your federation read-list (default)

With `enforce: true`, reads no longer return raw store items — they return the
**authorized view**: for each item, the latest claim from a key **you trust** wins;
everything else (unsigned, invalid, or from a key you don't read) drops to a
**pending** view. The raw store is untouched (open graph); enforcement happens
entirely at read time.

"Keys you trust" = **your saved federation list** — your own key (always) plus the
keys you've federated with. On `enableSigning` the read-set is **hydrated from your
saved federation** (under your read space — your own key by default), and
`addReadKey`/`removeReadKey` **write through** to that federation list. The allow-list
and the federation list are one and the same. Nostr follow model: truth is relative
to whose keys you read, **current-list** — removing a key hides its writes.

```js
await sphere.enableSigning({
  relays: ['wss://relay'],
  enforce: true,
  // readKeys: ['npub1…'],          // optional in-memory seed
  // federationSpace: myHomeHolon,  // whose saved federation = my read-list (default: my key)
});

await sphere.addReadKey('npub1…');    // trust a key (npub/hex) -> saved to federation
await sphere.removeReadKey('npub1…'); // stop reading it       -> removed from federation
await sphere.refreshReadKeys();       // reload from saved federation
sphere.getReadKeys();                 // [yourKey, ...savedFederation]

const tasks   = await sphere.getAll(holon, 'tasks');    // only keys you trust
const dropped = await sphere.getPending(holon, 'tasks');// unsigned / untrusted / invalid
```

No genesis, no ambassadors, no per-holon setup — each reader curates their own trust.

### Holon-defined authority (`enforce: 'authority'`) — what the apps run

Every Holons surface builds its instance through `@holons/core/holosphere`,
which turns this mode ON by default (`enforce: false`, or
`HOLOSPHERE_ENFORCE=off` / `VITE_HOLOSPHERE_ENFORCE=off`, reads the open
graph). The signer asks a hook, per holon, who counts:

```js
new HoloSphere({ ..., signing: { enforce: 'authority', authority: async (holo, holon) => predicate | null } });
```

The hook returns `(pubkey, created_at) => boolean`, or **null when nothing
signed says who speaks for the holon** — such a holon reads unenforced, every
claim as before, so a legacy holon keeps its data while its bot founds it.
Core's rule (`createReadAuthority`, `resolveHolonAuthority`):

- a **pubkey holon** is its key, plus the keys that person linked in a `users`
  record they signed themselves;
- a **founded holon** is its signed `_members` log, folded as-of-time, from
  the genesis the genesis rule admits (GENESIS.md: a self-certifying id names
  its founder, a Telegram id its bot keys, any other id is pinned on first
  use);
- an **unfounded holon** is bootstrapped from its own records — only those its
  *anchor* signed: the earliest `settings` envelope that declares a
  `holonPubkey` **and is signed by that key** (the current settings record is
  last-writer-wins and never decides), its `nostrTrustedPubkeys`, its members'
  `linkedKeys`, plus the provider-signed identity directory (kind 31926);
- an **h3 cell** (an aggregate of many holons) has nobody defined.

The same rule answers the privacy layer's "may this key hand out keys of the
holon" (`config.privacy.acceptGrantFrom`, see PRIVACY.md). Answers are cached
ten seconds per holon and read straight from envelopes, never through `get`.
A re-login (`login()`) keeps the configured mode.

Consequences worth knowing: a write signed by a key the holon does not accept
(a kiosk's device key, an MCP key that is not a member, a member whose derived
key the bot has not yet attested or synced into `_members`) is visible to its
author and waits in `getPending` for everyone else until the bot founds the
holon and syncs the roster. Membership is as-of-time, so a record signed
BEFORE its author was seated never counts — a person's profile in a
key-founded holon is written after the ambassador's approval, and a link offer is
judged by the author's role at the envelope's time (`@holons/core/holons`,
`@holons/core/linking`, `docs/identity-linking.md`).

### Who may do what — one table (`capabilities.js`)

Nothing is refused at write time; what a write is *worth* is decided on
read, by everyone, with one table (`capabilities.js`, re-exported by
`@holons/core/holosphere`). The ambassador role is stored as `admin` in
the `_members` log (kept on the wire for existing signed logs):

| action | role whose signature counts |
| --- | --- |
| content, ordinary settings fields | member |
| making a lens or card private (the locker owns its vault) | member |
| seating keys (`_members`) | ambassador |
| the guarded settings fields: `holonPubkey`, `admin`, `nostrTrustedPubkeys`, `identityProviders`, `valueEquation`/`equation`, `allocation`, `pot`, `payout`, `bundle`, `treasury` | ambassador |
| the holon's DNA: every record of a guarded lens (`GUARDED_LENSES`: `genes`) | ambassador |
| a log's rule (`_policy`) | ambassador |
| the federation record — partners, and which lenses flow each way | ambassador |
| unlocking or taking over a scope another key locked | ambassador |

The signer applies it three times (`guardRecord`). On `settings`, each
guarded field is taken from the newest envelope an **ambassador** (as of its
time) signed; a member's settings write still counts for every other field
(`GUARDED_SETTINGS_FIELDS`). On a guarded lens (`GUARDED_LENSES`, today only
`genes`) a record is taken **whole** from the envelopes ambassadors (as of
their time) signed: a member's write, a vouched pointer or federated copy,
even an ambassador's hologram, never counts, and with no ambassador envelope
the record is absent (pending). Clocked records fold field by field across
those ambassador envelopes only. Each author keeps one claim per address, so
an ambassador who later rewrites a gene (after being demoted, or by pointing
it elsewhere) replaces their own earlier, valid version: if no other
ambassador signed it, the gene becomes absent until an ambassador writes it
again. A guarded lens is also never private (`NEVER_PRIVATE`). On the
global `federation` table — keyed by the holon a record describes — the
record is the newest an ambassador of *that holon* signed
(`signer.resolveOwned`, `getFederation` / `getFederationStanding`); a holon
nobody speaks for keeps the plain record, and a legacy record no ambassador ever
signed is adopted by the first ambassador write. The privacy layer applies it to
the vault (PRIVACY.md). Every surface asks the same question before a write
— `may(await writeAcceptance(hs, holon), action)` — and greys the control out
with the reason instead of saving into silence.

### Optional: holon-owned authority (`enforce: 'membership'`)

When the *space* should define who may write (a shared treasury, a formal org) rather
than each reader choosing, use the signed `_members` log: a genesis key founds the
holon and ambassadors add/remove members, folded **as-of-time** (a key's past writes stay
valid after it's removed).

```js
await sphere.enableSigning({ relays: ['wss://relay'], enforce: 'membership' });
await sphere.foundHolon(holon);                 // your key becomes genesis ambassador
await sphere.addMember(holon, theirPubkey);     // or role 'admin' (the ambassador)
await sphere.removeMember(holon, theirPubkey);
await sphere.getMembers(holon);                 // Map(pubkey -> 'admin' | 'member')
// await sphere.setGenesis(holon, pubkey) to pin the founder of a legacy id you were given (else TOFU; see GENESIS.md)
```

### The chained log — what a removed key can still sign

A timestamp is the signer's own word. The fold is as-of-time, so a key that
was an admin once could sign, long after its removal, a seat for a puppet or
a payout address **dated the day before the removal** — and it counted.

The log is therefore chained, and what a removed key signed counts only if
its removal had it behind it:

- **Every op names what its writer had in front of it**: `e` tags marked
  `prev`, pointing at the head(s) of the log (the genesis while nothing is
  chained yet). `addMember` / `removeMember` write them.
- **An op that removes or re-seats a key says what it looked through**: a
  `seen` list in its body (`_members`, `settings`, the guarded lenses, the
  `federation` table), and names in `prev` every op and admin-only record of
  that key the chain does not already reach. A lens goes into `seen` only
  when this instance holds a relay's answer for it — an op written offline
  or past a dead relay says nothing, and voids nothing.
- **Readers void the rest**: once a removal or a demotion of key X stands,
  every `_members` op X dates before it that the removal does not have behind
  it is void at every instant — and so is every admin-only record of X
  (guarded settings fields, guarded lenses, the federation record) in a lens
  the removal looked through. What the removal saw keeps counting, as before:
  the people X seated stay seated.
- **Two keys that sever each other unseen** — honestly, both offline, or a
  removed key pretending it never saw its removal: nothing in the log tells
  those apart, so seniority decides. The stronger rank, then the earlier
  seat, is judged first, as if what it did not see were not there; once it
  stands the junior's op cannot void it. The founder is senior to everyone.
- **Nobody changes the founder's seat but the founder** — not an admin, not
  another owner. The founder leaves by their own op, and still speaks for the
  holon afterwards (the anchor is not a seat).

Limits, plainly:

- An **unchained** removal (every one written before this, and any written by
  an older client) voids nothing: such a log folds exactly as it always did.
  Signing the removal again with a current client closes it.
- **Ordinary records** are not covered: a removed member can still date a
  task before their removal. A removal cannot name every record a key ever
  signed; only the membership log and the admin-only records are.
- `_members` ops are replaceable events: a key can still overwrite its own
  op (which then no longer has its removal's reference, and is void).
- Between two admins of the same rank, the one seated later cannot make the
  removal of the other final. An owner's or the founder's removal is.
- A removal names each op and admin-only record of the removed key that the
  chain does not already reach, about 80 bytes apiece. Relays that cap an
  event at 64 KB bound that at roughly 800 — only a key that wrote most of a
  large log (a bot) comes near it.

## Per-author aggregate — signed, filterable collaborative state

Collaborative state where many actors each assert their own status — **participation,
reactions, votes, RSVPs** — must NOT be a shared mutable array (one item everyone
overwrites): under signing, concurrent writes last-writer-win and clobber each other.

Instead, store **one signed record per actor**: write with `id` = the *subject* (e.g.
the quest id). Each actor's record lives under their own key (the signer IS the
owner), so:
- it **can't be forged** across keys (B's write lands in B's slot, not A's),
- it's **filtered** by your read-list,
- a **toggle** is just a newer record from that actor replacing only their own.

`aggregate()` returns each trusted actor's latest record (tagged `_owner`, `_subject`):

```js
await sphere.enableSigning({ enforce: true, perActorLenses: ['participation'] });

// each client signs its own record for quest 'q1' (concurrent-safe, no read-modify-write):
await sphere.put(holon, 'participation', { id: 'q1', user: 'alice', status: 'in' });
// … alice toggles off later — a newer record from her key:
await sphere.put(holon, 'participation', { id: 'q1', user: 'alice', status: 'out' });

const recs  = await sphere.aggregate(holon, 'participation', 'q1');  // [{...,_owner,_subject}]
const going = recs.filter((r) => r.status === 'in').map((r) => r._owner);
```

Registering a lens via `perActorLenses` (or `setPerActorLens`) makes enforce-mode
`getAll(holon, lens)` aggregate it automatically. Trust each record's `_owner` (the
signer), not its self-reported fields.

## API

| Method | Purpose |
|---|---|
| `await sphere.enableSigning({ privateKey?, relays?, readKeys?, shadow?, enforce?, authority?, storeEnvelope?, verbose? })` | Turn on signing; `shadow` = measure, `enforce: true` = federation read-list, `enforce: 'membership'` = holon log, `enforce: 'authority'` = the `authority` hook decides per holon (the apps' default; unset options fall back to the constructor's `signing`) |
| `sphere.addReadKey(npubOrHex)` / `removeReadKey(...)` / `getReadKeys()` | Manage your federation read-list (default `enforce`) |
| `await sphere.aggregate(holon, lens, subject?)` | Per-author records (latest per trusted actor; `_owner`/`_subject`) for signed collaborative state |
| `sphere.setPerActorLens(lens)` (or `enableSigning({ perActorLenses })`) | Mark a lens per-author → enforce `getAll` aggregates it |
| `await sphere.getPending(holon, lens)` | Items hidden by enforce-mode (unsigned/untrusted/invalid) |
| `await sphere.foundHolon(holon)` | *(membership mode)* Self-sign the genesis event (you become ambassador) |
| `await sphere.addMember(holon, pubkey, role?)` / `removeMember(...)` / `getMembers(holon)` / `setGenesis(holon, pubkey)` | *(membership mode)* Manage the signed `_members` log |
| `sphere.disableSigning()` | Stop signing: writes become raw, local-only records, and the relay transport stops signing and publishing them too (connections stay open for reads) |
| `sphere.signingEnabled` | Boolean |
| `sphere.getSigningRelays()` / `sphere.setSigningRelays(list)` | Read / replace relay set |
| `await sphere.exportEvents(filter?)` / `importEvents(events, { publish? })` | Move/mirror signed data across stores and relays |
| `await sphere.auditLens(holon, lens)` | Shadow-audit a lens (accounted vs would-drop); output unchanged |
| `sphere.getShadowReport()` / `sphere.resetShadowReport()` | Cumulative shadow stats |

## Using it in the holons dashboard

The web dashboard (`apps/web`) wires signing onto the instance it builds, controlled
by env (default **off** — no behavior change):

```bash
# apps/web/.env
VITE_HOLOSPHERE_RELAYS=wss://relay.example.com,wss://relay2.example.com   # optional
VITE_HOLOSPHERE_ENFORCE=off               # default on: holon-defined authority (see above)
```

(`VITE_HOLOSPHERE_SIGNING` / `VITE_HOLOSPHERE_READ_KEYS` belong to the earlier
reader-curated mode and are no longer read by the apps.)

- `shadow` — every write is signed + published to the relay(s) and a forgery-surface
  report is collected; **what's displayed is unchanged**. Inspect from the browser
  console: `__signingReport()`. Use this first to watch coverage.
- `enforce` — reads return only your own signed writes plus writes from keys in your
  federation read-list (`VITE_HOLOSPHERE_READ_KEYS` / `addReadKey`). With an empty
  read-list you'll see only your own data — add the keys you trust. Turn on after
  `shadow` coverage is high.

The wiring is guarded (`typeof holosphere.enableSigning === 'function'`), so it is a
no-op against a holosphere build without signing.

## Scope & limits (Phase 1)

- **Durability + portability** for signed data. ✅
- **Shadow measurement** of the forgery surface (`shadow: true`). ✅
- **Authorized read** with a signed membership log + revocation-as-of-time
  (`enforce: true`). ✅
- **Content encryption** (NIP-44) lives beside signing: a private scope (a
  lens or one item) seals `content` and hands its key to the readers of its
  audience (`PRIVACY.md`). A sealed claim nobody here can open is neither
  shown nor pending under enforce.
- **Not yet** (see the plan): relay write-policy/NIP-42; lens-scoped roles;
  hard (retroactive) revocation tombstones; cross-holon/federated
  authorization import.

Note: standard-kind projections (`projections.js`, see `NOSTR-BACKEND.md`)
are published beside each envelope but NEVER stored in the `_events`
sidecar — envelopes stay kind-30078 only, so `aggregate`/`authorizedView`
always parse `content` as the JSON record.

With relays configured the signer also runs the **reverse sync** (`reverse-sync.js`):
external edits of projected kinds by trusted keys are merged and re-signed as your
own 30078 write, so relay-backup mode gets mutual updates without switching wires.