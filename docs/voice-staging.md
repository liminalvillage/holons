# Voice: proposals and the shared action catalogue

The kiosk's talk button works like an intercom: hold, speak, let go. What was
said becomes **proposed changes** on screen. The person accepts, corrects or
discards each one, and only an accepted change reaches the graph, signed by
that person's own key as a tap would be. The kiosk never answers with sound or
text.

```
hold · speak · let go
   │  recording (16 kHz WAV) or typed text, plus what the speaker can see
   ▼
POST /api/ai/voice ── speech to text ── one Claude call ─▶ { heard, calls }
   ▼
browser: resolve ─▶ stage ─▶ panel (VoiceDrawer.svelte) ─▶ accept (touch only)
                                                              ▼
                                             applyChange(fresh record, op)
```

One request is one round trip. The model names every action in one answer and
anything it writes is ignored, so there is no agent loop, no reply to check
against what happened, and no second model pass.

## Does voice go through the MCP server?

No, and it should not. Both offer the **same actions**: one catalogue in core
(`packages/core/src/actions/catalogue.ts`) that MCP registers as tools and
voice hands to the model. They differ in who acts:

- An MCP write is signed by the server's key and lands at once. A voice change
  has to wait for a person and be signed by their key, which only the browser
  holds.
- "It", "this one" and "Marco" are resolved against the open card, the waiting
  proposals and the live board, all of which are in the browser.
- The kiosk needs no companion process.

(`@holons/voice-ui`, the local voice server the web `AssistantWidget` uses,
does go through MCP: it speaks its replies and writes without asking.)

## Where things live

| Concern | Module |
|---|---|
| The actions, defined once as field specs | `packages/core/src/actions/catalogue.ts` (+ `spec.ts` → JSON schema for the model, `packages/mcp-ui/src/tools/catalogue.ts` → zod for MCP) |
| The one model call: tools, prompt, limits on client context, reading the answer | `packages/core/src/actions/intent.ts` |
| Resolving "it", "Marco", "at two" to real records | `packages/core/src/actions/resolve.ts`, matching in `match.ts` |
| The staged change (before/after/diff/op), merging, correcting by hand, refusals | `packages/core/src/actions/stage.ts` |
| Committing an accepted change on the fresh record | `packages/core/src/actions/apply.ts` |
| Server: speech to text and the Claude call | `apps/kiosk/src/lib/server/voice.ts`, `routes/api/ai/voice/+server.ts` |
| Kiosk: the mic | `apps/kiosk/src/lib/voice/controller.ts`, `audio.ts` |
| Kiosk: one request, from context to proposals | `apps/kiosk/src/lib/voice/turn.ts` |
| Kiosk: the proposals, notes, and write ports | `apps/kiosk/src/lib/voice/plan.ts` |
| Kiosk: the panel | `apps/kiosk/src/lib/components/VoiceDrawer.svelte` |

## Resolution rules (deterministic, in core)

- **Task**: exact `taskId` (cross-checked against what was said: a valid id can
  still be the wrong task) → `taskIds`, when the words fit several → `taskRef`
  or the request matched by title → the task in focus when nothing is named:
  the last proposal's, then the open card. Only open tasks count.
- **Person**: `user.id` in the roster → `user.name` / `user.username` matched
  over first name, last name, handle → the speaker when absent or "me".
- **Time**: a bare `time` keeps the task's day (or today); a bare `date` keeps
  its clock; either keeps the duration (`shiftSchedule`). An explicit end wins.
- **Library item**: exact `itemId` → `itemRef` by name. A loan without dates
  runs from now for a week.

Several matches become a choice to tap; no match becomes a note. Neither goes
back to the model.

## Merge rules

Keyed by (owner holon, lens, key, kind): a later schedule replaces the earlier
one ("two… actually three" is one row); add + remove of the same person cancel;
an edit to a task that is itself still proposed folds into its creation;
`complete` is a singleton. Later calls resolve against the *projected* tasks,
so "create X and add Marco to it" composes in one request.

## Why accepting is touch-only

A misheard "yes" must never write. No tool can accept, so a spoken "apply it"
only points at the tick. `discard_proposal` exists for "never mind".

## MCP parity

`packages/mcp-ui` registers the task tools from the same catalogue (plus legacy
extras: ISO `when`/`until`, `persist`, `isAdmin`, bare `userId`) and runs them
through core's resolve → stage → apply. `tasks.catalogue.test.ts` fails if a
catalogue field is not accepted by an MCP tool.

## Not covered yet

- Creating a calendar event (a dated request makes a dated task), deleting a
  task, shopping and needs: such a request proposes nothing.
- The web `AssistantWidget` has no panel.

## Verifying

`pnpm -F @holons/core build` first, then `pnpm -F kiosk test`.

Live, with the root `.env`'s `ANTHROPIC_API_KEY` and everything else mocked:
44 spoken requests in English, Italian and Spanish, each checked against the
proposals it must lead to.

```bash
cd apps/kiosk && VOICE_SIM=1 npx vitest run src/lib/voice/scenarios.sim.test.ts
```

`VOICE_SIM_MODEL` tries another model, `VOICE_SIM_ONLY` a scenario by name,
`VOICE_SIM_SHARD=0/5` one fifth of them.
