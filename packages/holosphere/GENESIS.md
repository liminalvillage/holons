<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
# Who founds a holon: the genesis rule

A holon's membership hangs on the **genesis** of its signed `_members` log.
The genesis author is the first ambassador (the owner in an organization),
and every seat, rank, invite and sealed-holon grant comes from that key. A
fold that takes "the earliest genesis" alone can be hijacked: `created_at` is
whatever the author writes in it. Anyone who can write to a relay can publish
a genesis for an existing holon id, dated a year back, plus an `add` that
seats a friend. Every reader that folds that log would then make them the
owner. They could seat keys, mint invites and receive the holon key when it
is sealed.

A relay we run can refuse such a write (`deploy/relay/`), but a public relay
cannot. So **every reader** applies the rule in `genesis.js` before it folds
a log. The fold itself (`signing.js` `buildTimeline`) is unchanged. What
changes is that the reader drops every genesis the rule does not admit
before the fold sees it.

## The rule

The holon **id** decides who may found it:

| Class | Id | Who may found it |
| --- | --- | --- |
| `personal` | a 64-hex pubkey | that key only |
| `certified` | `holon_` + 30 symbols (`mintHolonId`) | the key the id commits to |
| `telegram` | a Telegram chat id (`-100…`, `235114395`) | the deployment's bot keys (`genesis.authorities`); with none named, it is treated as `open` |
| `open` | anything else: the first `holon_`/`hub_` ids (16 symbols), slugs, h3 cells | any key, then **pinned** on first use |

**Self-certifying ids.** `mintHolonId(founder)` draws an 8-symbol salt and
appends 22 symbols of `sha256("holons/holon-id/v1:<founder>:<salt>")`, all in
the existing id alphabet. The result is `holon_<salt><commitment>`, 36
characters, so it still fits a Telegram `/start` payload next to a link token.
`certifies(id, pubkey)` checks it from the id alone. To forge an id for
another key, an attacker has to find a 110-bit second preimage. Core mints
every new holon this way: `createHolon`, `createOrganization`, `createTeam`,
`foundNewHolon`, the kiosk's and the web's "new holon". `newHolonId(founder)`
now requires the founding key.

**Trust on first use (TOFU) for `open` ids.** The first time a reader folds
such a holon with its `_members` log fully pulled, it records the founder in its local store
(`store.getGenesisPin` / `setGenesisPin`; the pin is kept in the cursors
table, so every adapter persists it). After that:

- a genesis by any other key is ignored, however early it is dated;
- when that genesis is dated *earlier* than the pinned founder's (the
  signature of a backdated takeover), it is reported once per (holon, key)
  through `config.genesis.onConflict`, or by default with `console.warn`.

`hs.foundHolon(h)` pins the founding key on that instance when it holds no pin
yet. `hs.setGenesis(h, pubkey)` lets an operator pin a founder they know about
(for example after the residual case below).

Telegram ids with exactly one authority, personal ids and certified ids take
no pin: their founder is fixed by the id. With several authorities (an old
and a new bot key), the earliest genesis among them wins and is pinned.

## Where it applies

The rule is in one place (`genesis.js`), and every fold goes through it:

- `authority.js` `membersEvents` (and so `membersTimeline`, `holonAnchor`,
  `isAcceptedSender`, the privacy layer's `roleOf` and grant checks).
  `settingsAnchor` only accepts a `holonPubkey` declared by a key the rule
  lets found the holon. `rawMembersEvents` returns the unfiltered log for
  forensics.
- the signer's `resolveMembership` (`enforce: 'membership'`, `getMembers`).
- core: `readMembersLog`, `resolveHolonAuthority` (enforced reads,
  `writeAcceptance`, `foundingAuthority`). It also refuses to found a
  certified id minted for another key (`{ kind: 'reserved' }`).
- the tenant relay's membership fold (`deploy/relay/membership.mjs`
  `chooseFounder` with its persisted `state.genesis` as the pin). Its gateway
  also refuses, at write time, a genesis the rule forbids.
- the capability table re-exports `mayFound` / `holonIdClass`: every role
  descends from the founder this rule admits.

## Configuration

```js
new HoloSphere({ ..., genesis: { authorities: [botPubkey], onConflict: (r) => log(r) } });
```

Core surfaces read `HOLONS_GENESIS_AUTHORITIES` (`VITE_HOLONS_GENESIS_AUTHORITIES`
in a browser build), a comma- or space-separated list of 64-hex keys, through
`tenantFactoryOptions`. The tenant gateway reads the same variable. An
instance always counts its own key among the authorities once any are named,
so a bot reads its own founding. Leaving the list empty keeps Telegram ids on
TOFU, which is the behaviour before this rule. Name the bot keys
(current and former) on every deployment that knows them.

## What remains

- **Legacy (`open`) holons first seen after an attack.** A reader whose first
  fold of such a holon happens after a backdated genesis is already on the
  relay cannot tell the two apart. It takes the earliest and pins it. The fix
  is out of band: pin the known founder (`setGenesis`), or move the holon to a
  self-certifying id. Readers that folded it before the attack are safe,
  and so is the tenant gateway (its pins persist).
- **A reader's first fold of a partially synced log** does NOT pin: the pin
  is recorded only once this reader's pull of the holon's `_members` log has
  completed (`genesisPolicy.mayPin`, the relay transport's `isSynced`). Until
  then the fold names the earliest founder it holds, and remembers nothing —
  so a stranger's genesis that reaches a reader first (a live event, another
  relay, the newest page of a backfill) cannot become its permanent founder.
- **Telegram ids without named authorities** are only TOFU-protected.
- **Unfounded holons** still bootstrap from the earliest self-signed
  `settings.holonPubkey`. That declaration is backdatable for `open` ids, and
  is constrained for the others.
- A **warm** reader's catch-up asks the relay only for events newer than its
  cursor, so a backdated event usually reaches it only through a live
  subscription or another relay. Cold readers see everything, so the rule,
  not the cursor, is what protects them.
