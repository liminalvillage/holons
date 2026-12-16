<!--
SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
SPDX-License-Identifier: AGPL-3.0-or-later
-->

# Holon sites

A public holon can be an organization's website. The people who run the
organization edit the holon from any Holons surface; the site shows what it
says, and two sites whose holons are linked show, and settle, what they can
do for each other.

```
 people ─► public holon A ◄── federation link (both sides agree) ──► public holon B ◄─ people
               │                                                          │
        readHolonSite (keyless)                                    readHolonSite (keyless)
               │                                                          │
   page, <holon-site>, llms.txt, JSON                        page, <holon-site>, llms.txt, JSON
               │                                                          │
          site agent ◄────────── NIP-17 negotiation, people approve ─────► site agent
```

`@holons/core/site` decides what a site says; `@holons/site-ui` serves it.

## What the site shows

| On the site | In the holon |
| --- | --- |
| who we are | its DNA (`genes`), else the settings description |
| programme | events on the `quests` lens, 120 days ahead, repeats included |
| what we need | open needs |
| what we offer | open offers, less what is already reserved |
| partners | linked holons that send us `quests`, and the sites at the same meeting place: the same three lists |
| opportunities | where a need and an offer of the two agree in category **and** unit |

Use a holon kept for the public. Tasks are never shown, nor who asked,
answered or takes part, nor handoff codes; but every event, need and offer in
the holon is.

## Who may say what

- **Content**: whoever the holon's rules accept (its members). Records of
  strangers do not show, and a holon nobody speaks for shows nothing.
- **`settings.site`** (`{ url, agent, meeting, chat }`): an ambassador only. It says where the
  website is, which key answers for the holon's records when a record names
  none (`negotiate`), which meeting place it shows itself at, and its group
  chat. It is a guarded settings field, so a member's write to it does not
  count.
- **`settings.site.chat`**: the one place people are sent to talk with the
  organization (a Telegram group, say). Core's `chatLink` takes https only,
  and on Telegram only an invite link (`t.me/+…`, `t.me/joinchat/…`) or a
  public chat's address (`t.me/name`), with nothing after it: a bot's
  `?start=` link (which can carry a claim or a login) or a members-only
  `t.me/c/…` link is refused. Every spelling of a Telegram host
  (`telegram.me`, `www.t.me`, `name.t.me`) is held to that rule and stored as
  `https://t.me/…`; `@name` and an address without `https://` are taken as
  people paste them. Every surface renders the same field: a "Talk
  with us" link on the page and in `<holon-site show="talk">`, "talk about
  this" next to each match with a partner that has one, `Talk with us:` and
  each partner's `Chat:` in `llms.txt`, the meeting place's cards, and the
  kit's `who` and `look`. Anyone with an invite link can ask to join, so make
  it one where admins approve each request.
- **A partner's records** show only when both holons linked `quests`, or both
  name the same meeting place.
- **The public reader has no key of the holon.** A seated key can open sealed
  records, which then look like any other, so `readHolonSite` refuses to run on
  an instance seated in the holon or in a partner.

## Publishing from Holons

Nothing needs to run. An ambassador opens the holon's settings (Website in
the kiosk and the web dashboard, `/website` in its Telegram group, or the
MCP tools `site_settings_get` / `site_settings_save`) and publishes it. That
sets `settings.site.url` to the page the deploy serves at
`/s/<holon>` (core `hostedSiteUrl`), with the same paths as below:
`/s/<holon>/fragment`, `/holon-site.js`, `/holons.js`, `/holon.json`,
`/llms.txt`. The
panel shows the snippet to paste (core `siteEmbed`). The address may then
be changed to the organization's own website once it embeds the sections.

The kiosk serves the holons on its relays (hubs.network) and the web app those
on its tenant's. A deploy serves `/s/<holon>` only for a holon whose
`settings.site.url` is set (core `servesSite`): any other answers 404, and is
not read again for a minute. The bot and MCP point a new site at
`SITE_ORIGIN` (default `https://hubs.network`). Publishing changes what is
readable on the relays not at all; it makes it a page.

## Running one

```sh
holons-site --holon <id> --port 4300            # read-only site
holons-site --holon <id> --key-file agent.key   # and its agent, with a desk on 127.0.0.1:8791
```

The holon is read in the namespace `--app` names, else `HOLONS_APP` from the
environment, else the live `Holons`; from the relays `--relays` names, else
`HOLOSPHERE_RELAYS`, else the public community relays. Both are printed at
start, and a holon with nothing in it is said there too: a wrong id or
namespace otherwise looks like a blank page. A bad port or key file is one
line before anything listens.
The agent's key must be linked to the holon as a member and named in
`settings.site.agent`. The desk lists opportunities and conversations; every
message is written or approved there ([negotiation](./second-brain-bridge.md#negotiation-between-agents)).

Embedding in a website that exists:

```html
<script src="https://holon.example.org/holon-site.js"></script>
<holon-site show="programme,needs">Shown until it loads.</holon-site>
```

`show` takes `about`, `talk`, `programme`, `needs`, `yields`, `opportunities`,
`partners`, shown in the order given. The markup is plain and unstyled (`hs-…` class names; every link
to a group chat is `a.hs-chat`). The element finds its server from its own
`<script>` tag; a page that loads it as a module or bundles it gives each
element `src="https://holon.example.org"`. In a server of your own, mount the
same thing without a second process (see the package's
[README](../packages/site-ui/README.md) for a whole one):

```ts
const reader = createSiteReader();
const site = createSiteService({ read: () => readHolonSite(reader, holon), base: '/holon' });
const response = await site.handle(request); // null: not ours
```

Paths: `/` the page, `/fragment`, `/holon-site.js`, `/holons.js`, `/holon.json`, `/llms.txt`.
A partner's link for language models assumes `llms.txt` sits at
`<settings.site.url>/llms.txt`.

## Your own rendering: holons.js

`<holon-site>` brings ready markup. A website that wants to draw the holon its
own way takes the data instead, kept up to date:

```html
<script src="https://hubs.network/s/<holon>/holons.js"></script>
<script>
  const site = Holons.site();            // the site this script came from
  site.subscribe((s) => draw(s));        // now, and again on every change
</script>
```

- `Holons.site(src?, { every })` gives the site at `src` (its base address,
  as in `https://hubs.network/s/<holon>`). Without `src` it is the site the
  script came from; a bundled copy, or one loaded as a module, needs `src`.
  One watch per site, however many subscribe.
- `subscribe(fn)` calls `fn` at once with what it has and again whenever the
  site changes; it returns the function that stops it. `get()` resolves to the
  site once, `refresh()` reads it now.
- It asks every `every` seconds (default 60, at least 10) while someone listens
  and the tab is visible, and once more when the tab comes back. An unchanged
  site costs a `304`: `/holon.json` has an ETag that ignores the time of the
  read. When a read fails, subscribers keep what they had.

What `fn` gets is `/holon.json`, the `HolonSite` of `@holons/core/site`
(`packages/core/src/site/types.ts` documents every field):

| Field | What |
| --- | --- |
| `schema` | the version of this shape, now `1`; it goes up when a reader must change |
| `holon`, `name`, `about`, `picture`, `color`, `timezone` | who we are |
| `url`, `chat`, `meeting`, `agent` | its website, its group chat, its meeting place, its agent's key |
| `genes` | its DNA: `{ kind, title, blurb, cards[] }` |
| `programme` | events: `{ id, title, description, location, when, start, ends, allDay, repeats }` |
| `needs` | `{ id, title, description, category, quantity, unit, expires, urgent }` |
| `yields` | offers: the same, with `mode` (`give`, `lend`, `sell`), `price`, `currency` |
| `partners` | linked holons and those at the same meeting place: name, links and their three lists |
| `opportunities` | `{ direction, partner, need, yield, category, quantity, unit }` |
| `unread`, `read` | partners that could not be read this time; when this was read |

Every text in it is the holon's members' own words: escape it before putting
it in a page (`textContent`, not `innerHTML`). Fields can be added under the
same `schema`; a removed or changed field raises it, and holons.js warns when
the site speaks a newer one.

## A meeting place: sites that find each other

People who do not know each other yet (a workshop, a fair) need no links: each
site names the same meeting place in `settings.site.meeting`, an ambassador's
signed word that means "show us to whoever is here, and show them to us".
`sitesAt(hs, meeting)` lists who is there. The global registry only says where
to look; each holon's own settings decide, so nobody can be put there by
someone else. Leaving is clearing the field.

`holons-meeting` serves one on the web. Its address is all a participant gets:

> Read https://meet.example.org and help me put my website there.

| Path | What |
| --- | --- |
| `/` | in a browser, who is here and what they can do for each other; for Claude (or curl), the guide |
| `/guide.md` | what Claude is told: ask, join, build the page, meet the others, publish |
| `/kit.mjs` | the program it uses: one file, Node 22, nothing to install |
| `/sites.json`, `/meeting.json` | who is here; the place's namespace and relays |
| `/s/<holon>/…` | each site's public endpoints, so a static page on any host can embed it |

```sh
holons-meeting --meeting winter-fair --title "Winter Fair" \
  --url https://meet.example.org --relays wss://relay.example.org \
  --chat https://t.me/+AbCd… --block-file hidden.txt
```

`--chat` is the meeting's own group chat: its page links it and the guide
tells every Claude about it. `--block <id,id>` and `--block-file` (one id per
line, read again on every refresh) hide sites from this meeting place: from
its page, `/sites.json`, `/s/<holon>`, and the partners and matches of every
other site served here. That is the host's filter only;
nothing is written, and the site still exists elsewhere.

It holds no key and writes nothing. It has to keep running for as long as the
websites embed it: without it their `<holon-site>` sections show only their
fallback text. Records go to a namespace of their own (`HolonsWorkshop`,
`--app`), apart from the live one. Each participant's key is made on their
computer, in `~/.holons-site/<holon>/`, outside the website's folder; a lost
computer is a site nobody can edit any more.

To rehearse with no real relay: `pnpm -F @holons/site-ui build`, then
`pnpm -F @holons/site-ui workshop`, and give a Claude http://127.0.0.1:4400.

### Hosting a meeting place

- **Relays.** Without `--relays` (or `HOLOSPHERE_RELAYS`) it uses the public
  community relays, and says so at start: what the sites write there is
  public and stays. For a workshop, a relay of your own that keeps its data
  (a strfry, say) is better. The workshop demo's relay is in memory and
  loses everything when it stops.
- **https.** Put it behind a reverse proxy that terminates TLS (Caddy:
  `meet.example.org { reverse_proxy 127.0.0.1:4400 }`), and pass the public
  address as `--url`: the guide and the kit tell people that address.
- **Keep it running** for as long as the websites embed it, with pm2
  (`pm2 start dist/meeting-cli.js --name meeting -- --meeting … --url …`) or
  a systemd unit:

  ```ini
  [Service]
  ExecStart=/usr/bin/node /srv/holons/packages/site-ui/dist/meeting-cli.js --meeting winter-fair --url https://meet.example.org --relays wss://relay.example.org
  Restart=always
  ```

- **A restart changes nothing.** It keeps no state: each answer is read from
  the relays and serves everyone for 5 seconds.
- **Moderation.** `--block-file` hides a site without a restart, for spam or
  for a site whose key was lost (it cannot leave by itself).

## Trying it

`pnpm -F @holons/core build && pnpm -F @holons/notes-ui build && pnpm -F @holons/site-ui build`,
then `pnpm -F @holons/site-ui demo`: two fictional organizations on an
in-memory relay, sites on 4301 and 4302, desks on 4311 and 4312. Change a
holon with `demo/steer.mjs` and watch both.

## Known limits

- Two proposals made from one offer can together exceed it. The first agreed
  reserves; the other's agreement stands in the requester's holon, and the
  giver's desk says that nothing was reserved.
- The agent must run as a long-lived process. The read-only site does not.
- Section titles and dates are in English, or Italian inside a page whose
  `lang` is `it`. Whole pages served here are in English.
- A site's key lives on one computer (`~/.holons-site/<holon>/`). Copy that
  folder to use the kit elsewhere; without it the site can no longer be
  changed or leave, and a host can only hide it (`--block`).
- Taking up an offer settles as a need of its own. A need already listed for the
  same thing stays until its people remove it; the kit points it out.
