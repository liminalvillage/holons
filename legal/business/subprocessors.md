# Holons Business: Subprocessor and third-party recipient list

> **DRAFT — requires review by qualified counsel before use.**

Basis: a search of the repository (source, `.env.example`, `netlify.toml`,
package manifests) on branch `business-legal` for outbound hosts and API
credentials. **Hosting locations and the contractual status (DPA, SCCs, zero
retention) of each vendor were not verifiable from the code** and are marked
`[VERIFY]`. Complete them before any customer sees this list.

> **Dependencies.** Which of these apply to a tenant depends on the Business
> edition flag `[[DEPENDS: EDITION]]`: Telegram, public relays, Mapbox and
> AI providers are meant to be off or tenant-controlled by default. Until that
> flag exists, treat every row as potentially active.

## A. Processors that may receive Customer Data

| Subprocessor | Purpose | Data categories | Location | Code evidence | Default in Business edition |
| --- | --- | --- | --- | --- | --- |
| **Netlify, Inc.** | Hosting of web (`apps/web`) and kiosk apps, serverless SSR functions, auth endpoints (Telegram OIDC callback, session JWT) | Request metadata (IP, user agent), session tokens, server-side processing of tenant data in function memory | US (global CDN) [VERIFY region, DPA/SCCs] | `netlify.toml`, `@sveltejs/adapter-netlify` | On (until hosting is moved) |
| **Nostr relays operated by Provider** (strfry; currently `relay.holons.io`) | Primary store for signed event records (kind 30078 and standard kinds) | All tenant records: tasks, members, expenses, roles, settings, shifts, protocol log. Public tags (holon, lens, item id, time) are in clear; content may be NIP-44 sealed | [VERIFY hosting provider and country] | `packages/holosphere` relay transport | On. **Shared public relay today; tenant relay `[[DEPENDS: ISOLATION]]`** |
| **Third-party relay `relay.commonshub.dev`** | Secondary relay, dual publish | As above | [VERIFY operator, country] | holosphere relay list | **Must be off for tenants** `[[DEPENDS: ISOLATION]]` |
| **Blossom media server (self-hosted)** | Pictures and attachments | Uploaded files, user-supplied images (blob URLs are content-addressed and may be publicly fetchable) | [VERIFY hosting] | `@holons/core/media`, `deploy/blossom` (on `nostr-allocation`) | On if media enabled |
| **Anthropic, PBC** | Text AI: natural-language interface, structured extraction, tool-use agent via `@holons/core/ai` | Prompts containing tenant content selected by the feature (task titles, member names, snapshots) | US [VERIFY; confirm commercial terms, no-training, retention] | `ANTHROPIC_API_KEY`, `@anthropic-ai/sdk` | **Off unless enabled** |
| **OpenAI** | Speech-to-text and text-to-speech for voice UI, onboarding Q&A in bot | Audio recordings, transcripts, question text | US [VERIFY; DPA, zero-retention option] | `OPENAI_API_KEY`, `packages/voice-ui`, the kiosk's `/api/ai/voice` | **Off unless enabled** |
| **Telegram (Telegram Messenger Inc. / affiliates)** | Chat interface (bot), sign-in (OIDC at `oauth.telegram.org`), image/avatar fetch | Telegram user ID, name, handle, photo, message content in bot chats | Outside EU, distributed [VERIFY; no DPA is offered by Telegram to our knowledge] | `BOT_TOKEN`, `TELEGRAM_OIDC_*`, `api.telegram.org` | **Off by default** `[[DEPENDS: EDITION]]` |
| **Discord Inc.** | Optional chat interface | Discord user IDs, messages | US | `packages/discord-ui` | **Off by default** `[[DEPENDS: EDITION]]` |
| **Email / SMTP provider** | Invitations, notifications | Email addresses, notification text | [TBD] | Not built yet | **Not yet selected.** Add when chosen |
| **Error monitoring (Sentry or equivalent)** | Crash reports | Stack traces, URLs, possibly user IDs | [TBD, EU region required] | Not built yet | **Not yet selected.** Add when chosen |
| **Payment provider (e.g. Stripe)** | Billing | Billing contact, invoice data | [TBD] | Not built yet | Not yet selected |

## B. Third parties contacted from the user's browser (not processors of
Customer Data, but receive IP address and request metadata)

| Recipient | Purpose | Data | Notes |
| --- | --- | --- | --- |
| **Mapbox, Inc.** (`api.mapbox.com`, `events.mapbox.com`) | Map tiles and geocoding in map views | IP, viewport coordinates, Mapbox telemetry | Token `MAPBOX_TOKEN`; off if map views are disabled. Customer must be told in its own privacy notice |
| **OpenStreetMap tile servers and Nominatim** | Fallback tiles, reverse geocoding | IP, coordinates | Public service, no contract |
| **Google (Translate widget, Fonts, Calendar links)** | `apps/web/static/google-translate.js` page translation, web fonts | IP, page text sent for translation | Translation widget sends page content to Google. **Recommend removal in Business edition** (audit recommends a shared i18n catalog) |
| **unpkg.com, cdn.jsdelivr.net** | Third-party scripts in some embedded pages (`h3-js`, `mapbox-gl`, legacy `gun`) | IP | Recommend self-hosting in the Business edition |
| **Ethereum public RPC (`eth.llamarpc.com`)** | On-chain reads for wallet/contract features | IP, queried addresses | **On-chain features removed from Business edition** `[[DEPENDS: EDITION]]` |
| **OpenCollective** | Read-only collective summary on Flows board, server-side proxy | Collective slug; optional token | Optional |

## C. Provider-internal

Rigenerativa SRL staff with administrative access to the relays, hosting
accounts and encryption secrets (`NOSTR_DERIVATION_SECRET`, `AUTH_JWT_SECRET`).
Access list and logging: see Security Overview.

## D. Change process (proposed text)

Provider will publish updates to this list at [URL] and notify Customer's
designated contact by email at least [30] days before a new subprocessor
processes Customer Data. Customer may object on reasonable data-protection
grounds within [14] days; parties will discuss in good faith, failing which
Customer may terminate the affected service with a pro-rata refund. See DPA
section 7.
