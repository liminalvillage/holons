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

Each client that connects to `/mcp` gets a session of its own. There is no
authentication yet: whoever reaches the port acts with this server's key
(`HOLOSPHERE_NSEC`), so keep it on localhost or a private network until
OAuth is in front of it. `HOLONS_MCP_ALLOWED_HOSTS` (comma-separated) turns
on DNS-rebinding protection for `/mcp` with those Host headers.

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
