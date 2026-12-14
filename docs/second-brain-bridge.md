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

## Phases

1. **Core domain** (done): sources, Markdown adapter, frontmatter and inline
   extraction, redacted records, staging.
2. **Local daemon** (done): `@holons/notes-ui` (`holons-notes` CLI) watches
   the vault, serves a loopback review page, and publishes approved records
   to the personal holon, its partners and optionally its map cell. See
   [its README](../packages/notes-ui/README.md).
3. Agent-to-agent negotiation, open message format: a typed `holons/a2a`
   schema in NIP-17 DMs (`inquire` → `propose` → `counter` → `agree` |
   `decline`), a pure reducer, commits through `respondToNeed` /
   `requestOffer` / `acceptMatch`. Every reply is drafted for the person to
   approve; a drafter hook lets an optional layer draft replies instead.
4. Model extraction from free text via `@holons/core/ai`, the personal-holon
   source, and status written back into notes.
