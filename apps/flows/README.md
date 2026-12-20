# Flows

Resource projects directly. Money is a detour — you pay a project, it goes to
market for what it actually needed — so Flows lets anyone give the thing
itself: space, tools, seeds, skills, time, at any level (the Pot, a fund, a
project, a person). Each gift is one of the eight forms of capital the
CapitalGame plays with; financial is one stream among eight. `/story` walks
the whole idea, scene by scene, into the screens that do it.

A mobile-first account for everyone under a Pot. `/me` opens on **you**: your
name, what you can take out, and what you can do — claim it, see which funds
it comes through, apply to others. A project, a fund and the Pot open as the
same kind of account, and every row and every bar is a way on to the next.

|                  |                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| **Claim**        | to a web3 wallet, or — through the fund's OpenCollective — as an expense, by PayPal or by bank transfer |
| **Fund**         | the account's Pot address and its collective's contribute page; a steward links the collective          |
| **Redistribute** | `/h/<holon>/split`: what stays, the rings, who sits on which. Stewards edit; everyone else reads        |
| **Resource**     | give any of the eight capitals; it counts once the recipient's steward receives it, with its proof      |
| **Offer**        | a steward lists what the account offers, each with its terms (when, for whom, how), public to all       |
| **Trace**        | follow an amount from the Pot down to the account, path by path, beside every resource that reached it  |
| **Apply**        | ask a fund for a seat; its stewards approve (which seats you) or decline with a reason                  |

No bank detail or PayPal address is entered here: OpenCollective holds them
and pays. See "The account" in
[`docs/flows-artisan-fork.md`](../../docs/flows-artisan-fork.md).

```
/              the navigator: the Pot in 3D, a tap goes in (?at=<id>); signed out,
               a first-visit card offers sign in and the story. Without WebGL the
               level is listed instead
/me            Me (signed in) — or the way in: sign in, paste an address, explore
/explore       the same descent with the level described in words below the scene
/quests        the quest deck of the funds you follow
/p/<party>     a person, or a seat nobody has claimed yet
/h/<holon>     a fund, a project, the Pot
/h/<holon>/split   how it divides what reaches it (editable by its stewards)
/a/<0x…>       whoever is paid at an address
/eco           the whole map: every party in a space that slowly turns, each
               line as wide as the share of the Pot it carries
               (?view=diagram: the Pot, its funds, who they pay, as a Sankey)
/rise          the most resourced: ranked by resource base, one block per gift, the top two starred
/story         the storyline, each scene opening onto the live screen
/search?q=     by name, id or address
```

Every address is public and shareable; nothing needs an account to be read.
`?unit=<code>` shows amounts instead of shares once the Pot holds something;
`?up=2` draws one more column of provenance.

### Links, the home Pot and the Pots you've opened

A steward's invite link is `/h/<holon>?pot=<root>&ask=1`: it always carries
the Pot the pot is in (core `potAbove` — up through whoever seats it, to the
top; the Pot's own link has no `pot=`) and opens on "Ask to join" while the
pot takes requests. Signed out, a newcomer makes their key right there, and
everyone who signs in has a name saved in their own Nostr kind 0 (core
`identity/own-name.ts`).

`?pot=` **navigates, it does not switch**:

- The **home Pot** is the one this device opens on (`localStorage`
  `flows_pot`, else `VITE_FLOWS_POT`). A device with no home Pot takes the
  first one it meets as home: the pot it starts, or the Pot a link names.
- The **Pot on screen** is home unless a link — or the list below — shows
  another. That lasts for the tab (`sessionStorage` `flows_pot_shown`, so it
  survives in-app navigation, a reload and the PIN sheet); a fresh open is
  home again. Once read, `pot=` is taken off the address.
- While the Pot on screen is not home, the bar names it and shows a one-tap
  way back home. With a single Pot known the bar says nothing about Pots.
- **Pots you've opened** (`localStorage` `flows_pots_visited`, this device
  only, nothing written to a relay): home first, then the ones kept, then
  the most recent, thirty at most. One tap on the Pot's name in the bar
  opens the list; the same list is a section of My pots. A row reopens that
  Pot's map; behind its "more" button: **Keep** (never dropped by the cap),
  **Make this my home Pot** (the one lasting switch) and **Remove**. Home
  cannot be removed, only replaced.

Everything about the map — the invite card's `pot=`, search, an account's
Pot line — speaks of the Pot on screen. The bookkeeping of the list is
`src/lib/visitedPots.ts` (pure, with its spec); which Pot is shown and which
is home is `config.ts` and `graph.ts` (`openPot`, `goHome`, `choosePot`,
`makeHome`).

## Where the data comes from

The app draws one document: the Pot's **flow graph**, published as a snapshot
on the Pot holon's `flow_graph` lens and loaded in one read (then cached, so
the app opens offline). The snapshot is made by walking the Pot's cascade:

```bash
# dry run: prints what it found, writes nothing
node --env-file=.env scripts/publish-flow-graph.mjs --pot <pot holon>
# publish (the key must be one the Pot holon accepts writes from)
node --env-file=.env scripts/publish-flow-graph.mjs --pot <pot holon> --write
```

or with the MCP tools `flow_graph_publish` / `flow_graph_get`. Publish again
after the split changes; the app says how old the map on screen is.

When a holon's page is opened its own split is read afresh and the diagram
redrawn from it, with a line saying so if the snapshot had drifted. What the
Pot holds, the table it pays from and a seat's collected / collectable /
accruing amounts are read live from the chain and the rights log.

A balance is read live too: the seat in the Pot off the chain, and a right
in each fund above the party that holds money of its own (mints, a linked
collective), judged by that fund's claims log. A collective's balance comes
through `/api/opencollective` (set `OPENCOLLECTIVE_TOKEN` only to raise the
rate limit).

All of the meaning — the graph, how it is stored, the views, what a seat or a
right is worth, the ways out, applications, the split draft — is
`@holons/core/flows`. This app only renders it.

## Run it

```bash
pnpm -F @holons/core build      # the app consumes core's compiled dist
pnpm dev:flows                  # http://localhost:5473
```

Configure in the root `.env` (see `.env.example`): `VITE_FLOWS_POT` (the Pot
holon), `VITE_FLOWS_APP` (namespace; an unconfigured dev run uses
`HolonsDebug`), `VITE_FLOWS_RELAYS`, `VITE_FLOWS_LOGIN`. `?app=` overrides
per device and persists; `?pot=` shows another Pot for the visit (see "Links,
the home Pot and the Pots you've opened" above). Sign-in uses the same server variables as
the kiosk (`TELEGRAM_OIDC_*`, `AUTH_JWT_SECRET`); `VITE_DEV_TELEGRAM_USER_ID`
signs a dev session in.

In dev the app draws `dev/graph.json` — the Artizen funds and projects with
made-up people under them — instead of the published snapshot, so no relay
and no publish is needed to work on it. `?graph=<url>` draws another graph
file (the `--out` of the publish script) and `?graph=live` reads the relays
as production does:

```
http://localhost:5473/?graph=/@fs/abs/path/to/flow-graph.json
http://localhost:5473/?graph=live
```

## Wallets on a phone

Reading works in any browser. Signing in with a wallet, setting the payout
wallet from a wallet and collecting need an injected wallet
(`window.ethereum`), which a phone's ordinary browser does not have: the app
then says to open the page inside the wallet app's own browser, and a payout
address can be pasted instead. There is no WalletConnect yet.

## Verify

`pnpm -F flows typecheck && pnpm -F flows test && pnpm -F flows lint`. The
specs are pure logic (hit-testing a tap on the diagram, the URL grammar,
formatting, the catalogs). For the screen itself, drive a 390×844 touch
viewport with `playwright-core` from a scratch directory, as
`apps/kiosk/.claude/skills/verify/SKILL.md` describes.
