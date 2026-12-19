# Second brain bridge

A person keeps a private second brain: an Obsidian vault, a folder of
Markdown, their own sealed holon. The bridge is an agent beside it that finds
what the person needs and what they could give, proposes each as a need or
offer on the [needs and offers network](./needs-offers-network.md), and —
once the person approves — publishes it. When another person's need or
offer matches, the two agents negotiate privately over NIP-17 DMs and commit
the deal as an ordinary need response or offer acceptance, which every
Holons surface shows.

```
 private notes ─► NoteSource ─► extractCandidates ─► stageCandidates ─► review ─► applyChangeset
                  (vault, …)     (what notes declare)  (redacted records)  (person)   (personal holon,
                                                                                       then hex / partners)
```

The rules live in `@holons/core/notes`; the local daemon that holds the key
and watches the vault is a thin runner over them.

## Declaring needs and offers in notes

A whole note is one item when its frontmatter says so:

```markdown
---
holons: need          # or: offer
category: tools
quantity: 1
unit: one             # kg, l, hour, day, …
type: good            # or: service (inferred from a time unit)
expires: 2027-01-31
urgent: true
mode: lend            # offers: give | lend | sell
---
# Ladder
For fixing the roof gutter.
```

Or a list line anywhere in any note is one item:

```markdown
- [ ] #need 2 kg flour #baking [category:: food]
- #offer 3 hours guitar lessons [mode:: give]
```

A ticked box (`- [x]`) is done and never proposed. A note with
`holons: false` (or `private`), or tagged `private`, yields nothing at all.

### Letting a model read a note

A note with `holons: suggest` in its frontmatter may also be read by a model
(Claude, through `@holons/core/ai`), which lists the needs and offers the
text states in passing ("we ran out of flour, I need 2 kg before Friday").
Reading a note this way sends its text to the model's provider, so:

- only notes marked `holons: suggest` are sent, never a private one, and the
  daemon must be started with `--ai`;
- every suggestion must quote the note, and one whose quote is not in the
  note is dropped;
- each suggestion is staged like any other, marked "Suggested by AI", and
  publishes nothing until approved;
- a note is read again only when its text changes.

### Your holon's profile

With `--profile-needs` the daemon also reads the needs on the profile in
your personal holon (the list `/needs` edits on Telegram), each one as if it
were a `- #need …` line.

### Status in your notes

With `--write-back`, what became of each published record is written back
into the note it came from, so the note stays the one place to look:

```markdown
- [ ] #need 2 kg flour [holons-status:: claimed]
- [x] #offer 3 hours guitar lessons [holons-status:: fulfilled]
```

A whole-note declaration gets `holons-status:` in its frontmatter, and a
`holons: suggest` note a frontmatter list (`"flour: claimed"`). The status
field is not a declaration, so it never changes a record. A note edited
while the daemon updates it is left alone and tried again later.

## What leaves your notes

Nothing is written without the person's approval: every candidate is a
staged creation in an `@holons/core/actions` changeset, the same review flow
the kiosk uses for voice changes, and only `applyChangeset` writes.

The staged record is already redacted by the `DisclosurePolicy`, so the
preview is exactly what becomes public:

| Field | Default | Policy |
| --- | --- | --- |
| title, category, quantity, unit | shared | — (a match needs them) |
| note text (description) | **kept private** | `shareDescription: true` |
| tags | **kept private** | `shareTags: true` or an allowlist |
| location | the H3 cell given | `maxHexResolution` coarsens it |
| note path, line | never shared | — |

A record's id is `note-<kind>-<noteRef>`, where `noteRef` is a salted
hash of the note's path and the item's title. Rescanning never duplicates a
record, and the published ref cannot be traced back to a guessed path
without the bridge's salt. Renaming a note or retitling an item proposes a
new record.

## Self-hosting and layers

The whole pipeline is open core (AGPL-3.0-or-later): two people need only
`@holons/core`, the local bridge, their own Nostr keys and relays both can
reach, under the same app namespace (`HOLONS_APP`). Matching runs on core's
three paths (inside a shared holon, across federation partners, by hex
cell), and deals commit through core's needs and offers.

A group's knowledge graph, with questions asked of it and topic discovery
across a federation, is a separate optional layer on top. The bridge does
not depend on it.

## Negotiation between agents

When a match appears, the two people's agents settle it over NIP-17 private
messages (subject `holons/negotiation`), in an open format any agent can
speak. A record says where to write about it: its `negotiate` field holds
the key its agent listens on (the bridge sets it on every record it
publishes). For a record without one, the agent its holon
names in `settings.site.agent` answers ([holon sites](./holon-sites.md)); with
neither, it is not negotiated in this format: nobody guesses a key from a
user id. An agent refuses to propose or agree to more than the offer it gives
from has left. Four moves:

| Move | Means |
| --- | --- |
| `inquire` | ask or answer something; the table does not change |
| `propose` | put terms on the table: quantity, unit, when, where, price, return date. A counter is a `propose` from the other side |
| `agree` | accept the terms on the table, as the party who did not put them |
| `decline` | end the thread |

Each message names the one it answers (`prev`), and `foldThread` takes
messages in that causal order, so both sides reach the same state whatever
order relays deliver them in; two counters sent at once resolve the same
way on both sides. A thread's id binds both keys and the record, so a third
key cannot join or replay it. Every message is also wrapped to its sender,
so a thread rebuilds from relays on any device.

An agreement settles through the records every surface reads, each side
writing only its own holon, with ids both derive from the agreement:

- **About a need:** its owner answers it with the provider's response and
  claims it (handoff code included). The provider reserves the amount on the
  standing offer their messages named (`offer`), or, when they named none,
  raises an offer for exactly this need, already reserved. Need and offer name
  each other, so the handoff settles the reservation.
- **About an offer:** the requester publishes a need for it, answered and
  claimed; the offer's owner reserves the offer for that need.

`settleAgreement` runs a side's step against a store. It is idempotent and
order-free: the requester still settles when the owner has already reserved
the offer for them, and a record that cannot be read yet settles on a later
pass.

One thread per pair of keys per record: after a decline, that pair does not
reopen talk about the same record.

Open core ships no drafter: the person writes or approves every reply. A
`Drafter` interface lets an optional layer suggest replies without changing
the format.

## Phases

1. **Core domain** (done): sources, Markdown adapter, frontmatter and inline
   extraction, redacted records, staging.
2. **Local daemon** (done): `@holons/notes-ui` (`holons-notes` CLI) watches
   the vault, serves a loopback review page, and publishes approved records
   to the personal holon, its partners and optionally its map cell. See
   [its README](../packages/notes-ui/README.md).
3. **Negotiation** (done): the format is `@holons/core/negotiation` (see
   above). The daemon listens for messages to its key (one live REQ), keeps
   only threads about the person's records or ones they opened, shows them
   on the review page, sends only what the person writes there, and settles
   every agreement into their holon.
4. **Model reading, profile, write-back** (done): `suggestCandidates`
   (opt-in per note), `createHolonSource`, `setLineStatus` /
   `setFrontmatterStatus`; the daemon flags `--ai`, `--profile-needs`,
   `--write-back`.
