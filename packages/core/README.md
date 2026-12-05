# @holons/core

UI-agnostic domain logic for Holons. Every interface — `holons-web`,
`@holons/telegram-ui`, `@holons/text-ui`, `@holons/ai-ui`, `@holons/mcp-ui` —
calls into this package so that an action means the same thing everywhere.

> **Rule:** behavior lives here; presentation lives in the UIs. `@holons/core`
> must not import a UI framework (`svelte`, `telegraf`, …). Type-only imports
> are fine.

## Install

```sh
npm install @holons/core
```

That one command brings [`holosphere`](../holosphere) with it — the data
layer (signed Nostr events on relays, a local event-sourced store) — at the
exact version this release was tested against. `@holons/core` is what the
records mean. The two are released together under one version number.

Build the instance with core's factory rather than `new HoloSphere()`: the
factory is what keeps the REA ledger, the roster mirror, the holon registry and
authorized reads in step with every write.

```ts
import { createHoloSphere, type HoloSphere } from '@holons/core/holosphere';

const hs: HoloSphere = createHoloSphere({
  appName: 'MyApp',
  privateKey,                         // hex or bytes; every write is signed
  relays: ['wss://relay.example'],    // omit for a local-only instance
});
```

Import per domain via **subpath imports** — there is intentionally no
cross-domain barrel:

```ts
import { calculateUserScore } from '@holons/core/scoring';
import { createTask }  from '@holons/core/tasks';
```

ES modules only, Node 20 or later (or a bundler). Inside this monorepo, depend
on it with `"@holons/core": "workspace:*"`.

Each domain's public API is its `src/<domain>/index.ts`. The package's wildcard
subpath export makes new domains importable without editing a central file.

## Browser and server

Core runs in the browser: every domain bundles for it, and the kiosk is a
static app over it (Holosphere keeps its store in IndexedDB and speaks to
relays over the browser's WebSocket). Two domains are the exception, by design:

| Server-only | Why |
| --- | --- |
| `ai` | The Claude client. It holds the API key, so it is called from a server route, never shipped to a page. |
| `ops` | Server plumbing: SSRF-safe fetch (`node:net`, `node:dns`), rate limits, health, error reporting. |

No other domain imports either, and `pnpm release:check` fails if one starts
to, or if any other domain stops bundling for a browser. A few rules still need
a host to run on even though their code is portable: Telegram login (a secret
exchange), feed and proxy URLs, and anything that must happen while nobody has
the app open.

## Domains

| Domain | Responsibility |
| --- | --- |
| `scoring` | Contribution scoring: value equations, REA aggregation, per-user scores. |
| `tasks` | Quest/task types, creation, persistence, lifecycle. |
| `expenses` | Balance accounting, currency normalization, credit matrix. |
| `federation` | UI-agnostic publishing/identity/relay routing between holons. |
| `holosphere` | The single Holosphere I/O factory + identity-aware read/write. |
| `users` | Profiles, values/needs, holon membership. |
| `calendar` | RSVP tracking, iCal feed generation. |
| `library` | Community library: borrow/lend CRUD, deposit accounting. |
| `checklists` | Checklist/subtask CRUD shared across UIs. |
| `shopping` | Shopping-list CRUD. |
| `settings` | Holon settings, flow settings, federation-link helpers. |
| `sandbox` | A chat bound to one holon as a sandbox: chat→holon binding rules, roster→membership rules, and the scoping that pins every agent tool call to the bound holon (used by whatsapp-ui). |
| `dna` | Holon DNA: genes (purpose, values, agreements, practices, roles, tools, terms) and alleles in the `genes` lens; the DNA hash an applicant acknowledges; starter genes. |
| `categories` | Shared category → color palette. |
| `commands` | Abstract command/intent registry + dispatch for CLI/AI/text UIs. |
| `rea` | REA event store/factory: every user action recorded as a ValueFlows `vf:EconomicEvent` (https://valueflo.ws) for scoring and flows. |

## Scripts

```bash
pnpm -F @holons/core typecheck   # tsc --noEmit
pnpm -F @holons/core build       # tsc → dist/
pnpm -F @holons/core test        # vitest (specs live next to each domain)
```

No environment variables are required: Holosphere configuration is supplied by
the calling UI and passed into the `holosphere` factory.

## Conventions

- Add a domain: create `src/<domain>/index.ts`, export its API, add
  `src/<domain>/<domain>.test.ts`. No central registry to touch.
- New files carry the SPDX header
  (`AGPL-3.0-or-later`; see [`../../LICENSING.md`](../../LICENSING.md)).
- Keep the layer pure: no UI, no global singletons; the Holosphere factory is
  the one I/O seam.

See [`../../docs/architecture.md`](../../docs/architecture.md) for the full
picture and [`../../CONTRIBUTING.md`](../../CONTRIBUTING.md) for workflow.
