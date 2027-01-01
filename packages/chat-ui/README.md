# @holons/chat-ui

Shared glue for the group-chat bots (`@holons/whatsapp-ui`, `@holons/signal-ui`):
what every chat transport needs and none should own.

| Module               | What                                                                                                                                                                             |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chatSandbox.ts` | `ChatSandbox`: one group = one holon — `/help`, `/holon`, `/link`, binding (auto-found), roster sync and leavers, voice/photos, the agent turn as the sender, the operator DM surface. Transports bring ids, gating, downloads, sending |
| `bindings.ts` | `HolosphereChatBindings(hs, provider)`: group → holon records under `__<provider>__/chatBindings` |
| `membership.ts` | `MembershipSync(ops, keyOf)`: roster → signed member log; the transport supplies its key rule (`chatKeys(surface).memberPubkey`) |
| `gating.ts` | `shouldRespondInGroup`, `isDirectMessageAllowed` |
| `runtime/` (`@holons/chat-ui/runtime`) | the bot's HoloSphere from the one core factory with a persistent key, logger, error handlers, env flags |
| `agent.ts`           | `SandboxAgent`: one plain-language turn through `@holons/ai-ui` (provider, loop, turn harness) over the sandboxed tools; answers a `ChatReply` (text + images)                   |
| `sandbox.ts`         | Per message: only the tools `@holons/core/sandbox` admits, every call re-scoped to the bound holon; chat UI tools answered locally                                               |
| `toolSource.ts`      | `@holons/mcp-ui`'s tool registrations mounted in process (in-memory MCP), acting member per call                                                                                 |
| `history.ts`         | Per-group sliding window, never shared between groups                                                                                                                            |
| `voice.ts`           | Voice-note transcription via `@holons/voice-ui`'s Whisper provider                                                                                                               |
| `reactions.ts`       | Marks instead of words: `TurnMark` puts 👀 on the member's message while the turn runs, leaves it when the reply is only "noted" (`ChatReply.ack: 'seen'`), sets ✅ for "done", and takes it off when the assistant answers in words. A transport brings `GroupTurn.react`; without it the mark is a message of one emoji. `CHAT_REACTIONS=off` turns marks off |
| `media/vision.ts`    | A received photo shaped for the model to read (a bill, a card): `receivedPicture` gives the hosted link and the image, and the image alone when it could not be hosted            |
| `media/reply.ts`     | The reply model: `ChatReply { text, images }`, `ReplyImage` (hosted URL, inline data URI, rendered bytes)                                                                        |
| `media/turnMedia.ts` | Which pictures a turn may show: only those returned by its holon-scoped tool calls, the member's own photo, or rendered in-process; auto-attaches the picture of a single record |
| `media/uiTools.ts`   | `attach_picture`, `send_qr_code` — synthetic tools (voice-ui `ui_navigate` pattern)                                                                                              |
| `media/resolve.ts`   | Reply images → bytes behind the SSRF guard (`isMediaServerUrl`: MEDIA_SERVERS origins only, no redirects, timeout, size cap, magic-byte check); failures become links            |
| `media/inbound.ts`   | Received photos → checked → Blossom (`uploadBlob`)                                                                                                                               |

Why a package and not `@holons/core` or `@holons/ai-ui`: the _rules_ (which
bytes are images, which hosts may be fetched, where a record keeps its
picture, chat→holon sandboxing) are domain meaning and live in
`@holons/core/media` and `@holons/core/sandbox`. What is here is UI glue —
an MCP client, QR rendering, an agent turn shaped for chat — which core must
not import, and which would drag mcp-ui/voice-ui into `@holons/ai-ui` (an
embeddable provider-neutral loop). A small shared package keeps the WhatsApp
and Signal bots free of duplicated orchestration.

Tests: `pnpm -F @holons/chat-ui test` (mocked fetch/LLM; no network).
