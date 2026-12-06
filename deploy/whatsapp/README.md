# Holons on WhatsApp

The Holons bot on a dedicated WhatsApp number, run from the server that runs
the holons stack (not from OpenClaw). Code: [`packages/whatsapp-ui`](../../packages/whatsapp-ui).

Every WhatsApp group the bot is in is a **sandbox bound to one holon**: people
mention the bot and ask in plain words; everything it does acts on that
group's holon and nothing else.

## Run

```bash
cd deploy/whatsapp
cp .env.example .env        # fill in WHATSAPP_PHONE, WHATSAPP_ADMINS, ANTHROPIC_API_KEY,
                            # HOLOSPHERE_NSEC, NOSTR_DERIVATION_SECRET
docker compose up -d --build
docker compose logs -f whatsapp
```

State (WhatsApp session, holosphere store) lives in the `whatsapp-data` named
volume; the container restarts unless stopped.

## Link the number (first start only)

### Pairing code (preferred)

1. Make sure `WHATSAPP_PHONE` is the bot's number in E.164 (`+39…`).
2. Start the container and watch the logs. A line appears:
   `WhatsApp pairing code: ABCD-1234 …`
3. On the bot's phone: **WhatsApp › Settings › Linked devices › Link a device ›
   Link with phone number instead**, and type the code.
4. The logs say `WhatsApp connected`. Done — the session is kept in the volume.

Codes expire after a few minutes: if it timed out, `docker compose restart whatsapp`
for a fresh one.

### QR (fallback)

The same log also prints a QR in the terminal (and writes a PNG to
`WHATSAPP_QR_FILE` if set). Scan it from **Linked devices › Link a device**.
Set `WHATSAPP_PAIRING_CODE=false` to use only the QR.

### Logged out?

If the device is removed from the phone, the bot sets the old session aside
(renamed `whatsapp-auth.logged-out-<time>` in the volume — never deleted) and
starts a fresh link after 30 s: follow the steps above again.

## Using it

- Add the bot's number to a group. By default the bot does **not** found a
  holon by itself: it answers once that the group needs linking. Then either
  - an operator DMs the bot `groups`, then `create <n>` (found a holon named
    after group n) or `link <n> <holon id>`; or sends `/create` in the group;
  - a group admin who is an admin of an existing holon sends `/link <holon id>`;
  - the community already has a Signal, Telegram (or other WhatsApp) group
    on a holon: an admin there sends `/linkcode`, gets a one-time code in a
    private message, and a group admin here sends `/linkcode <code>`.
  Participants are then seated (group admins as holon admins). Automatic
  founding can be switched on with `CHAT_AUTO_CREATE_HOLONS=true`, limited by
  `CHAT_AUTO_CREATE_ALLOWLIST` and `CHAT_AUTO_CREATE_PER_DAY`.
- Mention it: *"@Holons add a task to fix the gate for Saturday"*,
  *"what's on the shopping list?"*, *"who owes what?"*.
- `/holon` shows the group's holon. `/link <holon id>` binds the group to an
  existing holon instead — only a group admin who is also an admin of that
  holon (or an operator from `WHATSAPP_ADMINS`).
- One person, two apps: `/linkcode me` in a group (or `/linkcode` in a
  private chat with the bot — the one thing anyone may send it privately)
  gives a personal code, always privately; send it to the Telegram bot as
  `/linkcode <code>` in a private chat. The other way works too: `/linkcode`
  privately on Telegram, then `/linkcode <code>` privately here — when this
  bot runs with the Telegram bot's `HOLOSPHERE_NSEC` (it must sign into the
  person's holon). Either way this account's key is seated in the person's
  Telegram holon and counts as them on every board.
- Ask for *"the tasks"*, *"the calendar"* or *"the roles"* to get them as an image.
- Operators can DM the bot `groups` to see every group and its holon, and
  `create <n>` / `link <n> <holon id>`. Everyone else's DMs are ignored.
- Members are identified by their **LID** when WhatsApp knows it. Someone first
  seated under a key derived from their phone number is moved to their LID key
  once (role and name kept). Records they signed earlier stay attributed to
  the old key.
- Group conversation memory is kept per group in `/data/history`
  (`CHAT_HISTORY_TTL_HOURS`, default 48 h).

## Environment

See [`.env.example`](./.env.example). Required: `WHATSAPP_PHONE` (for the pairing
code), `ANTHROPIC_API_KEY`, `NOSTR_DERIVATION_SECRET`; strongly recommended:
`HOLOSPHERE_NSEC` (otherwise a key is generated and stored in the volume — lose
the volume and the bot loses admin over every holon it founded).
