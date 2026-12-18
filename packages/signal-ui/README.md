# @holons/signal-ui

Signal interface for Holons: a client of
[signal-cli-rest-api](https://github.com/bbernhard/signal-cli-rest-api)
(`MODE=json-rpc`) where **every Signal group is a sandbox bound to one holon**
— the same behaviour as `@holons/whatsapp-ui`, sharing its orchestration
through `@holons/chat-ui`.

Deploy: [`deploy/signal`](../../deploy/signal) (Docker, register or link).

## Design

| Concern | Where |
| --- | --- |
| Group sandbox: commands (`/help`, `/holon`, `/link`), binding/auto-found, roster sync, voice, photos, agent turn, operator DMs | `@holons/chat-ui` `ChatSandbox` (shared with WhatsApp) |
| Binding records / tool scoping / roster rules | `@holons/core/sandbox`, persisted under `__signal__/chatBindings` |
| Member keys | `chatKeys('signal')` in `@holons/chat-ui`: the deployment's key custody (`custodyFromEnv`, same as Telegram/WhatsApp), subject = the ACI, domain-separated |
| Pictures in/out, media-host guard | `@holons/chat-ui` `media/` + `@holons/core/media` |
| Transport | `src/transport/rest.ts` (groups, send with base64 attachments + quote, attachments, join), `receiver.ts` (receive websocket, reconnect with backoff), `envelope.ts` (pure parsing, mentions, addressing) |
| Groups and rosters | `src/ui/groupDirectory.ts` (`GET /v1/groups/{number}?expand=true`, keyed by ACI) |
| Routing | `src/ui/SignalUI.ts`; wiring in `src/SignalBot.ts` |

Rules on every group message: answered only when addressed (mention of the
bot, or a reply quoting it) unless `SIGNAL_REQUIRE_MENTION=false`; only from a
current member (roster cached; one forced refresh before refusing); tools
pinned to the bound holon; history per group, in memory. Direct messages are
ignored unless the sender's number or ACI is in `SIGNAL_ADMINS`.

Typed commands (`/task Fix the gate`, `/done <id>`, `/tasks`, any tool by its
own name with `field=value`) run the tool at once, without the assistant, and
count as addressed without a mention — see "Typed commands" in
`@holons/whatsapp-ui`'s README; both bots share them through `ChatSandbox`.

Replies quote the request; text and pictures (max 4) travel in one Signal
message. Photos attached to a request are hosted on Blossom and handed to the
agent. Voice notes (AAC) are transcribed with Whisper when `SIGNAL_STT=openai`.

### Why signal-cli-rest-api (json-rpc) and not signal-cli JSON-RPC directly

- The container is the maintained, widely used way to run signal-cli headless;
  the JVM/native binary and the account store stay out of the bot's image.
- Registration, captcha, voice verification and device linking (QR) are plain
  HTTP calls — documentable and scriptable without a shell in the container.
- `json-rpc` mode keeps one signal-cli daemon warm and pushes messages over a
  websocket: no polling, no per-request JVM start.
- Group listing with `?expand=true` gives members and admins with their ACIs.
- The bot stays a small Node client (fetch + ws), easy to mock in tests.

Trade-off: one more container and an extra hop; the REST API can lag behind
signal-cli features (e.g. no member-change events — we re-read rosters).

## Run locally

```bash
pnpm install
pnpm -F @holons/core -F @holons/ai-ui build   # runtime imports their dist/
docker run -d --name signal-api -p 127.0.0.1:8080:8080 -e MODE=json-rpc \
  -v signal-cli-data:/home/.local/share/signal-cli bbernhard/signal-cli-rest-api
cp deploy/signal/.env.example .env             # SIGNAL_API_URL=http://localhost:8080
pnpm dev:signal
```

## Tests

`pnpm -F @holons/signal-ui test` — the REST API, websocket, fetch and the LLM
are mocked; no Signal account needed.
