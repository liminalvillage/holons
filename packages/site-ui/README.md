# @holons/site-ui

A holon as a public website: a page, an embeddable `<holon-site>` element,
JSON and `llms.txt`, plus the agent that talks to other sites. All meaning is
in `@holons/core/site`; the agent is the one in `@holons/notes-ui`.

See [docs/holon-sites.md](../../docs/holon-sites.md).

## Quickstart for a developer

The package is not published yet: use it from this repository
(`pnpm -F @holons/core build && pnpm -F @holons/notes-ui build && pnpm -F @holons/site-ui build`).

The quickest way is the program: `node packages/site-ui/dist/cli.js --holon <id> --app <namespace>`
(`--help` lists the rest). To serve a holon from a Node server of your own:

```ts
import { createServer } from 'node:http';
import { readHolonSite } from '@holons/core/site';
import { createSiteReader, createSiteService, nodeHandler } from '@holons/site-ui';

const holon = '<the holon id>';
// A throwaway key, memory only: never a key seated in the holon.
const reader = createSiteReader({ relays: ['wss://relay.example.org'], appName: 'Holons' });
const site = createSiteService({ read: () => readHolonSite(reader, holon), base: '/holon' });
const answer = nodeHandler(site);

createServer((req, res) => answer(req, res, () => res.writeHead(404).end())).listen(4300);
// http://127.0.0.1:4300/holon  /holon/fragment  /holon/holon-site.js  /holon/holons.js  /holon/holon.json  /holon/llms.txt
```

- `appName` is the namespace the holon lives in; leave it out to take
  `HOLONS_APP` from the environment, else the live `Holons`. A wrong one
  serves an empty, valid page, so check `/holon/holon.json` first.
- The agent (answering other sites) needs a key linked to the holon and named
  in `settings.site.agent`; an ambassador sets it with core's
  `saveSiteSettings(hs, holon, { agent: <hex pubkey> }, settings)`, and
  `holons-site --key-file` runs it. The same call sets `url` and `chat` (the
  organization's group chat, checked by `chatLink`).
- A page that embeds the sections from another origin needs
  `script-src` and `connect-src` for the site's address in its
  Content-Security-Policy. Loaded as a module or bundled, the element needs
  `src="<site address>"`.
- To draw the holon your own way, load `<site>/holons.js` and call
  `Holons.site().subscribe(draw)`: `draw` gets `/holon.json` now and on every
  change ([holons.js](../../docs/holon-sites.md#your-own-rendering-holonsjs)).
- To have data to look at, `demo/run.mjs` seeds two holons on an in-memory
  relay and shows each step (`foundHolon`, `putGene`, `createOffer`, …).
