# Notifications (Business edition)

Core (`@holons/core/notifications`) owns the rules: event -> recipients (never
the actor) -> per-user preferences (channels, digest daily/weekly/off, muted
kinds, muted holons, pause-until) -> rendered messages (invite, task_assigned,
due_soon, mention, digest). Invite and due_soon are always immediate; other
kinds batch into the digest when the user chose one. Transports are injected.

Preferences and the digest queue live in the user's own holon
(`notification_prefs`, `notification_queue` lenses).

Server adapters: `apps/web/src/lib/server/notifications/`.
- Email: SMTP via nodemailer when `SMTP_HOST` is set (`SMTP_PORT`,
  `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`); otherwise a console
  adapter logs the message.
- Telegram: Bot API `sendMessage` when `BOT_TOKEN` is set. Contact needs a
  linked Telegram id.
- `deliverEvent(event, deps)` plans + dispatches; callers persist the returned
  `digestQueue` with `queueDigestItems`.

UI: `/notifications` (preferences page); `POST /api/notifications/test`
(authenticated, rate-limited self-test).

Not yet wired: producers (task assign / invite / due-soon scanner) calling
`deliverEvent`, a scheduler draining digests (`digestDue` + `planDigest`),
email-address verification, localisation of templates.
