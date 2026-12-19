<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# kiosk

A minimal, touch-first **kiosk PWA** for the entrance of the hub. One vertical
screen with a tab strip, auto-rotating between tabs unless someone is
interacting:

- **Tasks** — the backlog, as a wall of sticky notes (list, swipe and graph
  layouts), and the board's resting view. Beside the wall and list a small
  day rail shows today's hours: drop a note on an hour (or on its all-day
  strip) to schedule it, drag a card on the rail to move it, drag its bottom
  edge to change how long it lasts, and step through the days with ‹ › (hold
  a dragged card on them to carry it to another day).
- **Calendar** — the month at a glance, with post-it notes for what's coming up.
- **Shifts** — community shifts in the Elinor format, read live from the relay.
- **Library** — the library of things, and what's available to borrow.
- **Lists** — the holon's checklists and shopping lists.
- **Roles** — who holds which role.
- **Status** — the holon's standing (opt-in, behind a framing modal).
- **Flows** — expenses, REA events and the collective's summary as Sankeys;
  its **Balances** layout reads the same expenses as mutual credit — who is
  owed, who owes, the fewest transfers that square everyone — and lets a
  logged-in member add an expense or mark a debt paid. The Allocation
  section's ⚙ edits the split, the rings and the OpenCollective slug in place.

The strip is the caretaker's: drag a tab to reorder it, hold to hide (✕) or
add (+) tabs, pin one — all remembered per device. Closing the board shrinks
it into the **dock**: one circle per holon this device has opened, plus a "+"
that adds a board by id, label, npub, Ethereum address or pasted link.

_Less is more._ Just the holon's life, served read-only and local-first from
Holosphere (signed Nostr events on the relays, mirrored into the browser's
IndexedDB) — with a small caretaker **Settings** panel for the few knobs that
matter.

## How it works

- **Fully independent** SvelteKit SPA (`@sveltejs/adapter-static`, served as
  plain files from anywhere). It depends only on `holosphere` and `@holons/core`
  — it reuses the shared HoloSphere factory and library domain helpers, and
  re-implements no domain rules of its own (core owns meaning).
- **Live data:** the browser is the Nostr client. `src/lib/holosphere.ts`
  builds one HoloSphere through the shared core factory — the production
  relays as the wire, an IndexedDB store as the cache, a per-device signing
  key — and the layout subscribes to the holon's `quests` (calendar events +
  task backlog), `library`, `roles` and `checklists` lenses through
  `subscribeFederated`, plus the per-device `hidden` lens. Every write is
  signed and published as a kind-30078 event and, by default, also as its
  standard Nostr kind (NIP-52 / NIP-99 / NIP-51 / NIP-58 / NIP-29) so any
  Nostr client can read it. Shifts come straight from the relay via
  `@holons/core/shifts` (see [`docs/shifts-elinor.md`](../../docs/shifts-elinor.md)).
- **Filters & Layout pills:** one global pills band under the tabs adapts to
  the active tab. Its **Filters** button (pinned left, counting the choices
  that differ from the defaults) opens one sheet with everything that decides
  what the board shows and in which order: **Federated** (this holon plus its
  federation partners, folded in live; partner items carry a source chip) on
  every tab, and on Tasks also **Done** (completed tasks too) and **Sort by**
  (Loved / New / Manual). Where a tab has more than one layout the band adds
  its **Layout** pill on the right. Pills shrink to small tap-to-cycle toggles
  right-to-left as the row runs out of room; only when even those outgrow the
  row do the full segmented pills appear, centred and wrapping. The band hides
  together with the header chrome when the screen goes idle; all choices are
  remembered on the device.
- **Settings:** the ⚙ button opens a panel to choose which holon the screen
  shows, set a **display name** and **logo** for the header (logo uploaded and
  stored on the device), and jump to the full dashboard. Choices are
  remembered on the device; the live subscriptions re-point without a reload.
  A **Federation** section manages the holon's partners in place: link/unlink
  a partner holon and set, per lens, whether this screen **receives** their
  items, **sends** its own, or both (via `@holons/core/federation`'s
  `setFederationPartner` / `removeFederationPartner`). These edits write the
  shared federation record and apply immediately.
- **Production by default:** the entrance display reads the production `Holons`
  namespace from the production relays — independent of the shared dev
  `VITE_HOLONS_APP`. Override per-screen with `VITE_KIOSK_APP` / `VITE_KIOSK_RELAYS`.
- **Holon button:** the ⬡ button opens the holon's full web dashboard at
  `https://dashboard.holons.io/<holon-id>` in a new tab.
- **Tap to zoom:** any post-it or card comes forward into a detail card showing
  everything about it. Viewing is open to all.
- **Edit when logged in:** sign in with Telegram (Login Widget on the web, or the
  native WebApp identity inside Telegram) to edit events/tasks, mark them
  complete, and borrow / return library things. Not logged in → a friendly
  "log in to edit" prompt. The kiosk holds its own device key to _sign_ writes;
  the acting identity recorded on each write is the logged-in user (`actingAs`),
  exactly as the bot writes on behalf of chat members. Borrowing/lending meaning
  comes from `@holons/core/library` — no domain rules are re-implemented here.
- **Auto-rotation:** advances one tab every 16s; any touch/scroll/key pauses it
  and it resumes after 30s of stillness. A thin bar under the active tab shows
  time to the next flip. Rotation freezes while a detail card is open.
- **PWA:** installable, fullscreen, portrait-locked, with an offline app shell.
- **Front door:** a screen with no holon (the bare domain, an unboxed display)
  shows the map — the dock with the earth beneath it and every hub this
  device has opened on it — instead of a board. A hub brings its federation
  partners onto the dock with it (tagged `via` in `kiosk_dock`); removing it
  asks whether they go too. There is no separate landing page. See below.

## The front door

The map is the front door: with no holon resolved the layout renders the dock
(`DockView`, map mode by default) in place of the board. A `/<id>` link from
the bot, or a pinned display, opens that board directly and
docks it; closing the board lands on the map. Starting a hub from the dock's
**+** is a round trip that leaves the web entirely:

1. **Out.** **Start a new hub** deep-links to `t.me/<bot>?startgroup=claim_<token>`
   (Telegram's own group chooser, with "create a new group" right there) or
   `t.me/<bot>?start=claim_<token>` (a private chat: a personal hub). The
   group _is_ the holon, so there is nothing to sign up for. The token is a
   one-time claim minted by the screen (`@holons/core/claims`).
2. **Over.** Telegram delivers the payload to the bot as the chat's first
   `/start claim_<token>`. The bot records `<token> → this chat` on the relay
   (namespace `hubclaims`, lens `claims`) and posts its welcome, carrying an
   **Open this holon's board** button pointing at `KIOSK_ADDRESS/<holon id>`
   (`packages/telegram-ui/src/Settings.ts`).
3. **Back.** Telegram can't hand anything to the tab that was left behind, so
   the screen keeps the pending token and the hand-off note in `localStorage`
   and watches the relay for the claim (`src/lib/hubclaim.ts`): the moment
   the bot redeems it, the new hub docks and opens by itself. Should the loop
   not close — an older bot, a relay hiccup — a paste line still takes
   whatever they happen to have copied: a holon id, a `t.me/c/…` message
   link, a `/dashboard` link, a hub address (`parseHolonRef` in
   `src/lib/holons.ts`, spec'd in `holons.test.ts`).

Opening a board from that paste line navigates to `/<holon id>` and is deliberately
**not** remembered on the device — the URL is the shareable thing, and only
the **star** makes a screen open a holon by itself.

## Configuration

The kiosk shares the monorepo-root `.env` (see [`.env.example`](./.env.example)
for every variable it reads). The data-layer vars, each overridable per device
via a URL query param or the in-app **Settings** panel and then remembered in
`localStorage`:

| What          | Env var                  | URL param / Settings   | Default                                            |
| ------------- | ------------------------ | ---------------------- | -------------------------------------------------- |
| Holon to show | `VITE_KIOSK_HOLON`       | `/<id>`, `?holon=<id>` | _(none)_                                           |
| App namespace | `VITE_KIOSK_APP`         | `?app=<name>`          | `Holons` (production)                              |
| Relays        | `VITE_KIOSK_RELAYS`      | —                      | `wss://relay.holons.io,wss://relay.commonshub.dev` |
| Projections   | `VITE_KIOSK_PROJECTIONS` | —                      | every lens (`off` or a comma list narrows it)      |

The kiosk-scoped vars win; the shared `VITE_HOLOSPHERE_RELAYS` /
`VITE_HOLOSPHERE_PROJECTIONS` are the fallback.

A device opens one holon by itself: the **starred** one (`src/lib/star.ts`).
Open the holon, then the account menu → **Star this holon**; from then on a
bare visit (`https://…/`) opens it directly. A direct link — `/<holon-id>`,
`/<registered label>` (e.g. `/liminal`), a hub's own address, `?holon=<id>` —
always wins for that visit and never moves the star. There is one star per
device: starring another holon takes it from the last, and tapping the row
again (or removing the hub's circle from the dock) takes it off, so a bare
visit shows the map. **Settings** shows the holon's id but never edits it;
what it edits is the holon's **name** (`saveHolonName` in
`@holons/core/settings`). The kiosk reads production data by default.

Every holon is reachable by **subdomain without a code change**: an undeclared
label is read as the holon id itself. Because a hostname can't start with `-`,
a Telegram group id is written without it and the sign is restored —
`1003864542239.hubs.network` shows holon `-1003864542239`. A label declared in
`SUBDOMAIN_HOLONS` (`src/lib/holons.ts`) takes precedence, which is how a hub
gets a name (`liminal.hubs.network`) instead of a number; `www`, `api`,
`staging` and friends are reserved and always serve the map.

**Editing** is optional and off until configured. Set
`VITE_TELEGRAM_BOT_USERNAME` to the hub's bot to enable the Telegram Login
Widget. The bot's login domain must be registered as **`hubs.network`** via
`@BotFather` `/setdomain` — Telegram honours that domain and all its subdomains,
so a single `/setdomain hubs.network` authorises every `*.hubs.network` kiosk.
In dev, `DEV_TELEGRAM_USER=<id>:<first name>` auto-signs-in so you can exercise editing
without the widget.

`VITE_KIOSK_LOGIN` picks which logins the card offers — `telegram`, `nostr`,
`ethereum`, comma-separated; unset means all. `VITE_KIOSK_LOGIN=telegram` is
the Telegram-only switch. A Telegram login signs with the member's derived key
when the server has `NOSTR_DERIVATION_SECRET` (the bot's value), so the person
is linked to every hub their chat is in with no further step; the key lives in
memory only and is re-derived from the session cookie on each load.

## Screens from outside this repository

A deployment can add tabs that live in another repository: name their modules
in `HOLONS_VIEW_EXTENSIONS` (comma-separated package specifiers or absolute
paths) when the kiosk is built or started. Each module exports a `view` —
`{ id, label, icon?, load, available? }`, see `@holons/core/extensions` —
whose component is given the holon on screen, the kiosk's HoloSphere, the
language and who is signed in. The tab is offered where `available` says the
holon has it, sits on the strip like any other (reorder, pin, hide, `/<id>`
in the address), and draws with the palette tokens of `src/app.css`. With
nothing named the kiosk is exactly what this repository holds. The web
dashboard takes the same modules as pages under `/<holon>/x/<id>`.

## Voice

The voice widget (hold-to-talk + typed transcripts) runs one of two pipelines
behind the same UI:

| Mode     | Pipeline                                                                                                                                                                    | Enable with                                                     |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `ws`     | A [`@holons/voice-ui`](../../packages/voice-ui) server owns STT → agent → TTS (local models or hosted APIs)                                                                 | `VITE_VOICE_WS_URL` (defaults to probing `ws://localhost:8787`) |
| `direct` | The browser drives the OpenAI pipeline through the deploy's `/api/ai/voice` relay: Whisper STT → chat-completions agent loop with in-page tools over Holosphere → tts-1 TTS | `OPENAI_API_KEY` in the deploy's server env                     |

Direct mode needs no companion server — a deployed kiosk speaks on its own,
through its session-gated `/api/ai/voice` relay, so the key never leaves the
server. (A key an earlier build stored on a device is still honoured.)

Text AI — task breakdown and drafting a record from a description — runs on
Claude through `/api/ai/breakdown` and `/api/ai/draft`, with
`ANTHROPIC_API_KEY` (and optionally `HOLONS_AI_MODEL`, default
`claude-opus-5-5`) in the deploy's server env. Without it those buttons stay
hidden.

`VITE_VOICE_MODE=ws|direct` picks the mode explicitly; otherwise an explicit
`VITE_VOICE_WS_URL` keeps `ws`, else an available key enables `direct`. With
neither, the buttons stay hidden. There is no build-time key — anything baked
into the bundle is public. Optional model overrides:
`VITE_VOICE_LLM_MODEL` (`gpt-4o-mini`), `VITE_VOICE_STT_MODEL` (`whisper-1`),
`VITE_VOICE_TTS_MODEL` (`tts-1`), `VITE_VOICE_TTS_VOICE` (`alloy`).

## Develop

```bash
pnpm -F @holons/core build   # the kiosk consumes core's compiled dist
pnpm -F kiosk dev            # http://localhost:5273 — open /<holon id> or /<label>
pnpm -F kiosk test           # vitest specs next to the modules in src/lib
pnpm -F kiosk typecheck      # svelte-check
pnpm -F kiosk lint           # prettier --check
pnpm -F kiosk build          # static build → ./build
pnpm -F kiosk preview        # serve the production build
```

In dev the HoloSphere instance is exposed as `window.__kiosk` for poking from
the console (`__kiosk.nostrRelays()`, `await __kiosk.listHolons()`).

## Deploy (Netlify, multi-tenant)

**One deploy serves every registered holon.** Point a wildcard domain
(`*.hubs.network`) at a single Netlify site; the app reads the host's subdomain
at runtime and looks up the holon in [`src/lib/holons.ts`](./src/lib/holons.ts):

```ts
// src/lib/holons.ts
export const SUBDOMAIN_HOLONS: Record<string, string> = {
  liminal: "-1001234567890", // liminal.hubs.network → this holon
  // …one line per registered holon
};
```

Resolution order is `?holon=<id>` → URL path `/<id|label>` → subdomain →
the starred holon → `VITE_KIOSK_HOLON`, so a registered subdomain is
authoritative for its host while `/<id>` deep-links any holon and `?holon=`
still works for testing.

- **Git deploy:** [`netlify.toml`](./netlify.toml) builds `@holons/core` then the
  kiosk and publishes `apps/kiosk/build` as a static SPA. In the Netlify site
  settings, set the **base directory** to `apps/kiosk`.
- **Manual deploy:** [`deploy.sh`](./deploy.sh) (needs the Netlify CLI + a linked
  site):

  ```bash
  pnpm -F kiosk deploy:preview   # draft preview URL
  pnpm -F kiosk deploy           # production
  ```

> The apps consume core's **compiled `dist`**, so every deploy rebuilds
> `@holons/core` first — a change to `packages/core` won't take effect otherwise.

## License

AGPL-3.0-or-later — see [`LICENSING.md`](../../LICENSING.md).
