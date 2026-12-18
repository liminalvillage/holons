# @holons/mcp-ui

MCP server exposing every `@holons/core` function as an independently-callable tool. Replaces the legacy `telegram-ui` HTTP bot API (port 3101) and the duplicate MCP wrappers in `telegram-ui/mcp`.

## Usage

```bash
pnpm -F @holons/mcp-ui build

# stdio (default)
node packages/mcp-ui/dist/index.js

# HTTP on a port: Streamable HTTP at /mcp (remote clients, Claude custom
# connectors), plus the older SSE transport at /sse + /messages
node packages/mcp-ui/dist/index.js --port 3200
```

Each client that connects to `/mcp` gets a session of its own.
`HOLONS_MCP_ALLOWED_HOSTS` (comma-separated) turns on DNS-rebinding
protection for `/mcp` with those Host headers.

Without OAuth there is no authentication: whoever reaches the port acts with
this server's key (`HOLOSPHERE_NSEC`). Keep that on localhost or a private
network.

## OAuth: each user signs as themselves

Set `HOLONS_MCP_PUBLIC_URL` and the HTTP server becomes an OAuth 2.1
authorization server for its own `/mcp` (the MCP SDK's router: discovery
metadata, dynamic client registration, PKCE, refresh and revoke). This is
what Claude's custom connectors use: add `https://<host>/mcp` and Claude
does the rest.

The server never holds a user's key. When someone connects, the server
generates a client key for that grant, and the user's NIP-46 signer
authorizes it on `/oauth/connect/<request>`:

- **Their own signer app** (nsec.app, Amber, …) scans the QR code or opens
  the `nostrconnect://` link. Works on any server.
- **Sign in with Holons ID**, shown when `HOLONS_ID_URL` is set: the browser
  goes to Holons ID (`apps/id`) with PKCE, the person signs in there (email,
  Google, Telegram, WhatsApp…) and allows this server, and the browser comes
  back to `/oauth/connect/callback` with a code. This server exchanges it,
  server to server, for a NIP-46 connection to the Holons ID signer that
  answers only the client key held here. Register the server in Holons ID's
  `HOLONS_APP_CLIENTS` as `{"mcp":{"name":"Holons MCP","redirects":
  ["https://<host>/oauth/connect/callback"],"custody":"signer"}}`, and list
  the Holons ID signer's relays in `HOLONS_MCP_CONNECT_RELAYS`.

Each MCP session then acts as that user: its actor is their pubkey, and its
HoloSphere signs every write through their signer. Sessions under one grant
share one signer connection; revoking the grant (or its refresh token) ends
them, and a grant from "Sign in with Holons ID" ends when the signer's
authorization does (also on "Sign out everywhere" at Holons ID). A session belongs to its grant: another token cannot
use it. The events tools sign themselves (founding a holon, a kind 0, a
shift RSVP, a member-log entry) are signed by the user's signer too; the
server's key is never used for an OAuth session.

Grants hold their client keys, so they are stored encrypted
(`HOLONS_MCP_STATE_DIR` + `HOLONS_MCP_STATE_KEY`, AES-256-GCM, tokens as
SHA-256 hashes only). Without a state dir they live in memory and a restart
signs everyone out. Behind a reverse proxy, set `HOLONS_MCP_TRUST_PROXY`
(e.g. `1`) so the OAuth endpoints' rate limits see client addresses.

## Tool annotations

Every tool is registered with a `title` and a `readOnlyHint` (it only reads)
or a `destructiveHint` (true when it can overwrite, remove or revoke; false
when it only adds). Clients use them to decide when to ask before a call,
and the Claude Connectors Directory requires them. They are derived from the
tool's name in `src/annotations.ts`; a name it cannot place throws, so a new
tool whose name is not a clear read or write goes into `EXCEPTIONS` there.

## Env

- `HOLOSPHERE_RELAYS` — comma-separated Nostr relay URLs, the wire (default `wss://relay.holons.io,wss://relay.commonshub.dev`)
- `HOLOSPHERE_NSEC` — Nostr secret key (`nsec1…` or hex) that signs the server's writes (a throwaway key is generated when unset)
- `HOLOSPHERE_STORE_DIR` — directory for a persistent file-backed local store (default: in memory, re-synced per process)
- `HOLOSPHERE_PROJECTIONS` — standard-kind projections, on for every lens by default (`off` | comma list)
- `HOLONS_APP` — HoloSphere app name (default `Holons`)
- `HOLONS_ACTOR_ID` — default acting user id for write tools
- `HOLONS_ACTOR_NAME` — default acting user display name
- `HOLONS_ACTOR_USERNAME` — default acting user @handle
- `HOLONS_MCP_ALLOWED_HOSTS` — Host headers accepted on `/mcp` over HTTP (DNS-rebinding protection; default: any)
- `HOLONS_MCP_PUBLIC_URL` — the server's public origin; turns on OAuth (see above)
- `HOLONS_MCP_STATE_DIR` / `HOLONS_MCP_STATE_KEY` — where OAuth grants are kept, and the key that encrypts them (64-hex, or any secret)
- `HOLONS_MCP_CONNECT_RELAYS` — relays a signer app answers on (default: `HOLOSPHERE_RELAYS`)
- `HOLONS_ID_URL` — Holons ID: offers "Sign in with Holons ID"
- `HOLONS_ID_CLIENT` — this server's client id at Holons ID (default `mcp`)
- `HOLONS_MCP_GRANT_TTL_S` — how long a grant lasts (default 30 days)
- `HOLONS_MCP_TRUST_PROXY` — Express `trust proxy` behind a reverse proxy
- `HOLONS_MCP_HOST` — address to listen on (default: all; `127.0.0.1` behind a reverse proxy)
- `HOLONS_TOOL_EXTENSIONS` — tool extensions to load: package specifiers or absolute paths, comma-separated (default: none)

## Tool extensions

A module outside this repository can add its own tools to every agent
surface — this server, and the chat and voice assistants that mount the same
registrations in process. Name it in `HOLONS_TOOL_EXTENSIONS`; it exports

```ts
export function registerTools(server: McpServer, deps: ToolDeps): void | Promise<void>;
```

and registers tools exactly as a domain file under `src/tools/` does. An
extension that is named and does not load is reported like a domain that did
not load (a chat bot then refuses to start rather than run without it).

An extension may also export `observeChat(deps)`, returning a function the
chat bots (Telegram, WhatsApp, Signal) call with every text message of a
group that is bound to a holon — `{ platform, chatId, holonId, text,
senderName, at }`, addressed to the bot or not. Nothing in this repository
keeps group conversation; what an extension does with it is the extension's
business and the deployment's choice in loading it. On Telegram the bot only
receives the whole conversation when privacy mode is off or it is a group
admin.

In a chat, an extension's tools go through the same sandbox as every other
tool (`@holons/core/sandbox`): a tool must take a `holon` field to be
usable, is denied if another field can name a different holon, and is
reserved to admins when its name ends in `_policy_set`.

## Tool catalog

One file per `@holons/core` domain under `src/tools/`. Each tool maps 1:1 to a public exported function.
