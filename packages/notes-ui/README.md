# @holons/notes-ui — the second-brain bridge

A local daemon beside your Markdown or Obsidian vault. It reads what your
notes declare you need or could give, proposes each as a need or offer, and
publishes only the ones you approve on a review page. Your notes never leave
your machine: only the approved records do, with the title, category and
amount (the note text and tags only if you allow them). The one exception
is opt-in: with `--ai`, notes you mark `holons: suggest` are sent to
Anthropic to be read (see below).

The rules are `@holons/core/notes`; this package is the runner. Concept and
note syntax: [docs/second-brain-bridge.md](../../docs/second-brain-bridge.md).

## Try it without touching any relay

```sh
pnpm --filter @holons/core build && pnpm --filter @holons/notes-ui build
node packages/notes-ui/dist/cli.js --vault ~/Notes --holon my-test-holon --local --once
```

`--local` uses a throwaway key and a local store only. `--once` prints the
proposals and exits; leave it out to start the review page at
http://127.0.0.1:8790/.

## Run it for real

```sh
HOLONS_NOTES_KEY=nsec1… node packages/notes-ui/dist/cli.js \
  --vault ~/Notes --holon <your personal holon id> [--to-hex]
```

- **Key:** your own Nostr secret key, as `HOLONS_NOTES_KEY` or `--key-file`.
  It must be a key your holon accepts (linked to you), or your holon's
  readers will not see what it writes. On Telegram, `/key` in a private chat
  with the bot exports or links one.
- **Where it goes:** records are written to your holon's `quests` lens and
  copied to its federation partners (`--no-partners` to keep them home).
  `--to-hex` also puts them on the map at your holon's `settings.hex`.
- **Relays:** the deployment's, from the environment (`HOLONS_APP`,
  relays), or `--relays wss://…`. Both sides of an exchange must use the same
  namespace.
- **Disclosure:** `--share-description`, `--share-tags a,b|all`,
  `--max-hex-res <n>` (map publishing is refused when your holon's cell is
  finer).

## Optional: a model, your profile, status in your notes

- `--ai` lets Claude suggest needs and offers from notes that say
  `holons: suggest` in their frontmatter. It needs `ANTHROPIC_API_KEY`, and
  those notes' text goes to Anthropic; no other note does. Suggestions are
  marked on the review page and publish nothing until you approve them.
- `--profile-needs` also reads the needs on your personal holon's profile.
- `--write-back` writes each record's status into its note
  (`[holons-status:: claimed]` on the line, or `holons-status:` in the
  frontmatter), and ticks a line once it is fulfilled. Without it, the
  daemon never writes to your vault.

## Conversations

Every record the bridge publishes names your agent's key (`negotiate`), so
another person's agent can write to it about that need or offer. The review
page lists those conversations: what is on the table, every message, and a
form to ask, propose terms, agree or decline. Nothing is sent until you
press Send. When the two of you agree, each daemon writes its own side into
its own holon (the need claimed, the offer reserved); nobody writes to the
other's holon.

To start one yourself, open "Start a conversation" with the holon and the
id of someone's need or offer. It works only if that record names an agent.

The daemon prints the key it listens on at start. `--local` has no relays,
so nothing reaches another agent there.

## State

Kept outside the vault in `~/.holons-notes/<vault id>/state.json` (mode
600): the salt that keeps published refs unguessable, the last scan time,
what waits for review, what you turned down ("Not this" is never
proposed again), which note each published record came from (for
write-back), the model's last suggestions per note, and your conversations
(rebuildable from relays). Do not delete it: a new salt makes every note propose a
new record.

## Review page safety

It listens on 127.0.0.1 only, refuses requests with a non-loopback `Host`
(DNS rebinding), and every write needs an `x-holons-notes` header, which a
web page on another site cannot send without a preflight the server never
answers.
