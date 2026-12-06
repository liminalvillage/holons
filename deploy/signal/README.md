# Signal bot deployment

Two containers: [`bbernhard/signal-cli-rest-api`](https://github.com/bbernhard/signal-cli-rest-api)
(`MODE=json-rpc`: one warm signal-cli daemon, websocket receive) holding the
Signal account, and the Holons bot (`@holons/signal-ui`) talking to it over the
compose network. Named volumes: `signal-cli-data` (the account's keys — back
it up, losing it means re-registering) and `signal-bot-data` (holosphere store,
stored bot key). Both restart `unless-stopped`.

> Use a dedicated number. Nothing in this repo registers or links one for you.

## 1. Configure

```bash
cd deploy/signal
cp .env.example .env     # SIGNAL_NUMBER, SIGNAL_ADMINS, ANTHROPIC_API_KEY,
                         # HOLOSPHERE_NSEC, NOSTR_DERIVATION_SECRET at least
docker compose up -d signal-api
```

The API is not published on the host. For the one-off setup calls below,
run curl inside the compose network:

```bash
api() { docker compose exec signal-api curl -s "$@"; }   # helper for this shell
```

## 2a. Register the number (the bot is the primary device)

```bash
api -X POST -H 'Content-Type: application/json' http://localhost:8080/v1/register/+39XXXXXXXXXX
# or by voice call:
api -X POST -H 'Content-Type: application/json' -d '{"use_voice": true}' http://localhost:8080/v1/register/+39XXXXXXXXXX
# then the code you received:
api -X POST -H 'Content-Type: application/json' http://localhost:8080/v1/register/+39XXXXXXXXXX/verify/123-456
```

**Captcha:** if the answer is `Captcha required for verification`, open
https://signalcaptchas.org/registration/generate.html, solve it, open the
browser's developer console and copy the value after `signalcaptcha://`
(`signal-hcaptcha….registration….`), then:

```bash
api -X POST -H 'Content-Type: application/json' -d '{"captcha":"<value>"}' http://localhost:8080/v1/register/+39XXXXXXXXXX
```

(Voice registration usually needs an SMS attempt first, then
`"use_voice": true` with the captcha after about a minute.) Set a profile
name afterwards so people see who is talking:
`api -X PUT -H 'Content-Type: application/json' -d '{"name":"Holons"}' http://localhost:8080/v1/profiles/+39XXXXXXXXXX`.

## 2b. Or link it as a secondary device (a phone keeps the number)

```bash
docker compose exec signal-api curl -s 'http://localhost:8080/v1/qrcodelink?device_name=holons-bot' > link.png
```

Open `link.png` and scan it from the phone: **Signal › Settings › Linked
devices › +**. Messages the phone sends are not answered by the bot (it only
acts on others' messages).

If registering or linking misbehaves in `json-rpc` mode on your image
version, start `signal-api` once with `MODE: normal`, do step 2, then switch
back to `json-rpc` and restart it.

## 3. Start the bot

```bash
docker compose up -d --build
docker compose logs -f signal
```

Add the number to a Signal group. By default the bot accepts an invitation
only when an operator (`SIGNAL_ADMINS`) sent it or already admins the group
(`SIGNAL_AUTO_JOIN=admins`; `all` or `off` otherwise). It does **not**
found holons by itself (`CHAT_AUTO_CREATE_HOLONS=false`): an unbound group
gets one short answer, then

- an operator DMs the bot `groups`, then `create <n>` or `link <n> <holon id>`
  (or sends `/create` in the group);
- a group admin who is an admin of an existing holon sends `/link <holon id>`;
- **same community on WhatsApp or Telegram?** An admin of that group sends
  `/linkcode` there and gets a one-time code privately; a Signal group admin
  sends `/linkcode <code>` here. Both groups then share one holon. Run both
  bots with the same `HOLOSPHERE_NSEC` so either can seat members.
- **one person on Signal and Telegram?** `/linkcode` in a private chat with
  the bot (or `/linkcode me` in a group) gives a personal code to send the
  Telegram bot privately as `/linkcode <code>`.

Members are then seated (group admins as holon admins). Mention the bot —
`@Holons add a task to fix the gate` — or reply to one of its messages; reply
to a photo with `@Holons add this picture to the gate task` (photos are
remembered for `CHAT_ATTACHMENT_CACHE_MINUTES`). Ask for the tasks, the
calendar or the roles to get them as an image.

## Notes

- Member keys derive from each member's **ACI** (account UUID) and
  `NOSTR_DERIVATION_SECRET`; phone numbers never leave the bot and are never
  written to the relays. Members whose ACI the API does not report cannot be
  seated (rare; it needs `?expand=true` support, present in current images).
- Signal pushes no "member joined/left" events to the REST API: rosters are
  re-read on group updates, when an unknown sender speaks, every
  `SIGNAL_GROUP_REFRESH_MINUTES` (default 10), and **right before any write**
  if the roster is older than `CHAT_MEMBER_RECHECK_SECONDS` (default 60). If
  that re-read fails, the write is refused.
- Voice notes (AAC) are converted with ffmpeg (in the image) before
  transcription; without ffmpeg the original is sent as m4a.
- Group conversation memory is kept per group in `/data/history`.
- Update: `docker compose pull signal-api && docker compose up -d` — Signal
  retires old client versions, so keep signal-api current.
