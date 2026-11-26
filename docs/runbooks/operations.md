# Runbook: operations (monitoring, errors, abuse protection)

Business-edition operations in one place. Everything is **opt-in or inert by
default**: a community deployment with none of the variables below behaves as
before (apart from rate limits and SSRF protection, which are always on).

## 1. Configuration reference

| Variable | Where | Effect |
| --- | --- | --- |
| `HOLONS_EDITION=business` | web, kiosk | Requires a signed-in session on proxy/AI endpoints (web: `/api/ical-proxy`, `/api/image`, `/api/avatar`, `/api/ai/*`, `/api/opencollective`; kiosk: `/api/ai/*`, `/api/opencollective` — kiosk boards are public displays). Unset = community. |
| `API_AUTH_PREFIXES=/api/a,/api/b` | web, kiosk | Explicit session-required prefixes; overrides the edition default. |
| `RATE_LIMIT_OFF=1` | web, kiosk | Disable rate limits (tests only). |
| `SENTRY_DSN` | web, kiosk, bot | Enables error tracking. Unset = nothing is sent. Server-side only; the browser never sees the DSN. |
| `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE` | web, kiosk, bot | Tags on events (release defaults to Netlify `COMMIT_REF`). |
| `HEALTH_RELAY_URL` | web, kiosk | Relay probed by `/api/health?deep=1`. |
| `BOT_HEALTH_PORT` (`BOT_HEALTH_HOST`) | bot | Starts the bot health endpoint. Unset = off. |
| `ALLOW_PRIVATE_UPSTREAMS=1` | web, kiosk | Lets the *operator-configured* `IMAGE_PROXY_URL` / `BOT_API_URL` be internal hosts. Never needed for user URLs. |

## 2. Health endpoints and uptime probes

- **Web / kiosk:** `GET /api/health` → `200 {"status":"ok",...}`. Cheap
  liveness; never touches the database. `GET /api/health?deep=1` also probes
  `HEALTH_RELAY_URL` (a down relay reports `degraded`, still HTTP 200 — the app
  can run on a second relay; only `down` returns 503).
- **Bot:** `GET http://<host>:$BOT_HEALTH_PORT/health` → `200`/`503`. Calls
  Telegram `getMe`, so a revoked/rotated token or lost connectivity shows as
  `down`. Bind it to a private interface (`BOT_HEALTH_HOST=127.0.0.1`) and probe
  from the same host or over the private network; do not expose it publicly.
- Payloads contain no secrets, hostnames or configuration.

Suggested probes (any external monitor — UptimeRobot, Better Stack, Uptime
Kuma, Pingdom), 1-minute interval, 2 consecutive failures to alert:

| Probe | URL | Expect |
| --- | --- | --- |
| Web liveness | `https://<web>/api/health` | 200, body contains `"status":"ok"` |
| Web + relay | `https://<web>/api/health?deep=1` | 200, `"status":"ok"` (alert on `degraded` at lower urgency) |
| Kiosk | `https://<kiosk>/api/health` | 200 |
| Bot | `http://127.0.0.1:$BOT_HEALTH_PORT/health` | 200 |
| Relay | NIP-11: `curl -H 'Accept: application/nostr+json' https://<relay>` | 200 JSON |
| Backups | dead-man's-switch ping from the backup job | ping every <26 h |
| TLS expiry | the monitor's certificate check | > 14 days |

Alert routing: page on web/bot/relay down; ticket on `degraded`, TLS < 14 d, and
a missed backup ping.

## 3. Error tracking

When `SENTRY_DSN` is set, unhandled server errors (web, kiosk), browser errors
(relayed through `/api/client-error`) and bot `uncaughtException` /
`unhandledRejection` are sent to Sentry. The reporter speaks the Sentry
envelope protocol directly (no SDK dependency); to use the full SDK, implement
`ErrorReporter` from `@holons/core/ops` with it.

PII/secret scrubbing (`@holons/core/ops` `scrub`), applied to every event:
no cookies, headers, request bodies or query strings are sent (URL path only);
values shaped like `nsec`, bot tokens, API keys, JWTs, 64-hex secrets, e-mail
addresses and `Bearer` tokens are redacted; keys named like
`token/secret/password/cookie/email/session/...` are redacted. No user ids are
attached. 404s are not reported. For EU customers use Sentry's EU region DSN
and list Sentry as a sub-processor.

## 4. Abuse protection

- **Rate limits** (per client IP, per minute, per instance): `/api/auth` 20,
  `/api/ai` 12, `/api/ical-proxy` 30, `/api/image` and `/api/avatar` 300,
  `/api/client-error` 10. Over the limit → `429` + `Retry-After`. Counters are
  in memory: with N instances the effective limit is ~N× — add an edge limiter
  (CDN/WAF) for a hard global cap.
- **SSRF** (`/api/ical-proxy`, the Telegram image peer proxy and bot-cache
  fetches): http/https/webcal only, no embedded credentials, ports 80/443,
  host and **every resolved address** and **every redirect hop** must be public
  (loopback, RFC1918, link-local/cloud-metadata, CGNAT, multicast, IPv6 ULA and
  v4-mapped forms are blocked); 5 MiB / 10 s limits. Residual risk: DNS
  rebinding between the check and the connection. Defence in depth: deny
  egress from the app hosts to private and metadata ranges at the firewall.
- **Oversized events:** writes over 64 KiB are rejected before the local store
  and relay with `EventTooLargeError` ("move images to Blossom").

## 5. Verifying after deploy

```sh
curl -fsS https://<web>/api/health | jq .status
curl -s -o /dev/null -w '%{http_code}\n' 'https://<web>/api/ical-proxy?url=http://169.254.169.254/'   # expect 401 (business) or 403
```
