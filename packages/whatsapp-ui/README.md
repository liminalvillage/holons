# @holons/whatsapp-ui

WhatsApp interface for Holons: a [Baileys](https://github.com/WhiskeySockets/Baileys)
bot on a dedicated number where **every group is a sandbox bound to one
holon**. People mention the bot and ask in plain language; the agent's tools
can only touch that group's holon.

Deploy: [`deploy/whatsapp`](../../deploy/whatsapp) (Docker, pairing-code linking).

## Design

| Concern | Where |
| --- | --- |
| Group → holon binding (record, id, who may link) | `@holons/core/sandbox` (`binding.ts`), persisted by `src/ui/holonBinding.ts` via holosphere (`__whatsapp__/chatBindings`) |
| Tool scoping: which tools exist in a group, admin tier, holon pinned server-side, cross-holon refused | `@holons/core/sandbox` (`tools.ts`), applied per message in `src/ai/sandboxDispatch.ts` |
| Roster → membership (chat admins = holon admins, never prune wholesale, found only created holons) | `@holons/core/sandbox` (`roster.ts`), synced by `src/ui/membership.ts` through `@holons/core/protocol` |
| Member keys | `deriveWhatsAppNostrKey` in `@holons/core/auth` (from `NOSTR_DERIVATION_SECRET`; phone numbers never leave the process) |
| Plain language | `@holons/ai-ui` — `AnthropicProvider`, `runAgentLoop`, turn harness (claim/write checks) — in `src/ai/agent.ts` |
| Tools | `@holons/mcp-ui`'s registrations over `@holons/core`, mounted in process (in-memory MCP transport) in `src/ai/toolSource.ts`; the acting member is per call (AsyncLocalStorage) |
| Voice notes | `@holons/voice-ui`'s OpenAI STT provider when `WHATSAPP_STT=openai`; otherwise the bot asks for text |
| Transport | `src/transport/connection.ts` (auth state, pairing code + QR, reconnect, logout), `jid.ts`/`message.ts` (pure) |
| Manners: mention gating, DM gating | `src/ui/gating.ts` |
| Routing | `src/ui/WhatsAppUI.ts`; wiring in `src/core/WhatsAppBot.ts` (ServiceContainer) |

Rules enforced on every group message:

1. Only when addressed (@mention or reply), unless `WHATSAPP_REQUIRE_MENTION=false`.
2. Only from a current participant (group metadata, cached, refreshed on participant updates; one refetch before refusing).
3. The group's binding is used — or a holon is founded for it (named after the group).
4. The agent sees only sandbox-admitted tools; every call is re-checked, holon fields forced to the bound holon, any other holon refused.
5. History is per group, in memory.

Direct messages are ignored unless the sender is in `WHATSAPP_ADMINS`; operators get `groups`.

## Run locally

```bash
pnpm install
pnpm -F @holons/core -F @holons/ai-ui build   # runtime imports their dist/
cp deploy/whatsapp/.env.example .env           # or set the variables in the root .env
pnpm dev:whatsapp
```

## Tests

`pnpm -F @holons/whatsapp-ui test` — Baileys is mocked; tests run against the
workspace sources (see `vitest.config.ts`), no build needed.
