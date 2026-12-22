# @holons/whatsapp-ui

WhatsApp interface for Holons: a [Baileys](https://github.com/WhiskeySockets/Baileys)
bot on a dedicated number where **every group is a sandbox bound to one
holon**. People mention the bot and ask in plain language; the agent's tools
can only touch that group's holon.

Deploy: [`deploy/whatsapp`](../../deploy/whatsapp) (Docker, pairing-code linking).

## Design

| Concern | Where |
| --- | --- |
| Group sandbox orchestration: `/help`, `/holon`, `/link`, binding/auto-found, roster sync, voice, photos, agent turn, operator DMs | `@holons/chat-ui` `ChatSandbox` (shared with the Signal bot) |
| Group → holon binding (record, id, who may link) | `@holons/core/sandbox` (`binding.ts`), persisted by `@holons/chat-ui` `HolosphereChatBindings` via holosphere (`__whatsapp__/chatBindings`) |
| Tool scoping: which tools exist in a group, admin tier, holon pinned server-side, cross-holon refused | `@holons/core/sandbox` (`tools.ts`), applied per message by `@holons/chat-ui` (`sandbox.ts`) |
| Roster → membership (chat admins = holon admins, never prune wholesale, found only created holons) | `@holons/core/sandbox` (`roster.ts`), synced by `@holons/chat-ui` `MembershipSync` through `@holons/core/protocol` |
| Names and photos of members **who have signed in** (`CHAT_PUBLISH_PROFILES=false` turns it off; for anyone else only the name, and only in a locked holon): the chat name split into first/last name and the WhatsApp profile photo (rehosted on Blossom, re-checked about daily; hidden photos are skipped) go into the member's `users` record and their own kind 0, signed with their member key — never over a name the member set themselves | rules in `@holons/core/identity` (`chatNameParts`, `planChatProfile`, `chatProfileEvent`); run by `@holons/chat-ui` `MembershipSync`; photos fetched by `src/ui/profilePictures.ts` |
| Member keys | `chatKeys('whatsapp')` in `@holons/chat-ui`: the deployment's key custody (`custodyFromEnv`; phone numbers never leave the process) |
| Plain language | `@holons/ai-ui` — `AnthropicProvider`, `runAgentLoop`, turn harness (claim/write checks) — run by `@holons/chat-ui`'s `SandboxAgent` (shared with the Signal bot) |
| Tools | `@holons/mcp-ui`'s registrations over `@holons/core`, mounted in process (in-memory MCP transport) by `@holons/chat-ui` (`toolSource.ts`); the acting member is per call (AsyncLocalStorage) |
| Voice notes | `@holons/voice-ui`'s OpenAI STT provider (via `@holons/chat-ui`) when `WHATSAPP_STT=openai`; otherwise the bot asks for text |
| Pictures | Reply model, picture provenance, `attach_picture` / `send_qr_code`, media-host guard, inbound hosting: `@holons/chat-ui` (`media/`); image rules (types, size cap, `isMediaServerUrl`, `recordPictures`): `@holons/core/media`; WhatsApp send/receive: `src/ui/WhatsAppUI.ts` |
| Transport | `src/transport/connection.ts` (auth state, pairing code + QR, reconnect, logout), `jid.ts`/`message.ts` (pure) |
| Manners: mention gating, DM gating | `src/ui/gating.ts` (WhatsApp addressing) + `@holons/chat-ui` (shared rules) |
| Unprompted posts: due reminders, tasks/events starting, join requests (once each, remembered in the holon's `chatnotices`; `CHAT_PROACTIVE_SECONDS`, `CHAT_REMINDER_GRACE_HOURS`) | rules in `@holons/core/scheduler` (`reminderVerdict`, `settleReminder`, notices), `@holons/core/tasks` (`startingQuests`), `@holons/core/holons` (`joinAnnouncement`); polled by `@holons/chat-ui` `ProactiveRunner`; posted by `WhatsAppUI.sendToGroup` |
| Routing | `src/ui/WhatsAppUI.ts`; wiring in `src/core/WhatsAppBot.ts` (ServiceContainer) |

Rules enforced on every group message:

1. Only when addressed (@mention or reply), unless `WHATSAPP_REQUIRE_MENTION=false`.
2. Only from a current participant (group metadata, cached, refreshed on participant updates; one refetch before refusing).
3. The group's binding is used — or a holon is founded for it (named after the group).
4. The agent sees only sandbox-admitted tools; every call is re-checked, holon fields forced to the bound holon, any other holon refused.
5. History is per group, in memory.

### Typed commands

A message that starts with `/` (or `!`) and names a tool runs that tool at
once, without the assistant: no model call, so no AI premium, and an unknown
command gets "I do not know /x" instead of a guess. It counts as addressed to
the bot, mentioned or not. The words after the command fill the tool's first
required text field; other fields go as `field=value` (quote several words:
`description="before Sunday"`), or the whole input as a JSON object.

    /task Fix the gate priority=2
    /done abc123
    /buy Olive oil
    /tasks                       (the task board, as an image)
    /task_update taskId=abc123 status=done

Short names (`/task`, `/done`, `/buy`, `/need`, `/event`, `/find`, `/tasks`,
`/calendar`, `/roles`…) are listed in `COMMAND_ALIASES` (`@holons/core/sandbox`);
any sandboxed tool also runs by its own name. The call goes through the same
sandbox as the assistant's (holon pinned, admin tools for group admins, the
member re-checked before a write). `/help` lists them. In a private chat they
run on the sender's personal holon; operators reach their console with
`/admin` (or `groups`, `create <n>`, `link <n> <holon>`).

### Pictures

- **Out:** the agent's answer is text plus images. The picture of the single record a reply is about (a task, an offer, an item fetched with one tool call) is attached automatically; the model can call `attach_picture` for specific ones (max 4) and `send_qr_code` for a link (e.g. the holon's dashboard). Only pictures that came back from this group's holon-scoped tools — or the member's own photo — can be attached. They are fetched **only** from `MEDIA_SERVERS` hosts (no redirects, 15 s timeout, 8 MB cap, must sniff as JPEG/PNG/WebP/GIF); anything else falls back to a link in the text. One picture with short text is one captioned image; otherwise text first, then pictures.
- **In:** a photo sent with a request — or the photo a request replies to — is uploaded to Blossom (signed by the bot key) and its URL given to the agent, so "add this picture to the gate task" becomes `task_update { picture }`. Off with `WHATSAPP_PICTURES=false`.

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
