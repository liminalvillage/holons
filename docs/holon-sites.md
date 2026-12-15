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
- **`settings.site`** (`{ url, agent, meeting }`): an ambassador only. It says where the
  website is and which key answers for the holon's records when a record names
  none (`negotiate`). It is a guarded settings field, so a member's write to it
  does not count.
- **A partner's records** show only when both holons linked `quests`, or both
  name the same meeting place.
- **The public reader has no key of the holon.** A seated key can open sealed
  records, which then look like any other, so `readHolonSite` refuses to run on
  an instance seated in the holon or in a partner.

## Running one

```sh
holons-site --holon <id> --port 4300            # read-only site
holons-site --holon <id> --key-file agent.key   # and its agent, with a desk on 127.0.0.1:8791
```

The agent's key must be linked to the holon as a member and named in
`settings.site.agent`. The desk lists opportunities and conversations; every
message is written or approved there ([negotiation](./second-brain-bridge.md#negotiation-between-agents)).

Embedding in a website that exists:

```html
<script src="https://holon.example.org/holon-site.js"></script>
<holon-site show="programme,needs">Shown until it loads.</holon-site>
```

`show` takes `about`, `programme`, `needs`, `yields`, `opportunities`,
`partners`. The markup is plain and unstyled (`hs-…` class names). In a server
of your own, mount the same thing without a second process:

```ts
const reader = createSiteReader();
const site = createSiteService({ read: () => readHolonSite(reader, holon), base: '/holon' });
const response = await site.handle(request); // null: not ours
```

Paths: `/` the page, `/fragment`, `/holon-site.js`, `/holon.json`, `/llms.txt`.
A partner's link for language models assumes `llms.txt` sits at
`<settings.site.url>/llms.txt`.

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
  --url https://meet.example.org --relays wss://relay.example.org
```

It holds no key and writes nothing. It has to keep running for as long as the
websites embed it: without it their `<holon-site>` sections show only their
fallback text. Records go to a namespace of their own (`HolonsWorkshop`,
`--app`), apart from the live one. Each participant's key is made on their
computer, in `~/.holons-site/<holon>/`, outside the website's folder; a lost
computer is a site nobody can edit any more.

To rehearse with no real relay: `pnpm -F @holons/site-ui build`, then
`pnpm -F @holons/site-ui workshop`, and give a Claude http://127.0.0.1:4400.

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
- Taking up an offer settles as a need of its own. A need already listed for the
  same thing stays until its people remove it; the kit points it out.
