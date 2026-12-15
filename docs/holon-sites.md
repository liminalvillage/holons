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
| partners | linked holons that send us `quests`: the same three lists |
| opportunities | where a need and an offer of the two agree in category **and** unit |

Use a holon kept for the public. Tasks are never shown, nor who asked,
answered or takes part, nor handoff codes; but every event, need and offer in
the holon is.

## Who may say what

- **Content**: whoever the holon's rules accept (its members). Records of
  strangers do not show, and a holon nobody speaks for shows nothing.
- **`settings.site`** (`{ url, agent }`): an ambassador only. It says where the
  website is and which key answers for the holon's records when a record names
  none (`negotiate`). It is a guarded settings field, so a member's write to it
  does not count.
- **A partner's records** show only when both holons linked `quests`.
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
- Section titles and dates are in English.
