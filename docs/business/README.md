# Holons Business edition

The Business edition (`org`) runs the same codebase as the community edition,
set up for companies, cooperatives and self-managed teams. Several things
change together:

- **Vocabulary:** the UI says task, organization, invite and kudos.
- **Modules:** on-chain features, lunations, hex scales and DNA are hidden.
- **Sign-in:** custodial only (email magic links or a work account). Keys
  live in the tenant's NIP-46 signer (`packages/signer`), and the browser
  never receives one.
- **Access:** members hold a role from owner down to viewer, can be grouped in
  teams, and join through invites.
- **Data:** sealed by default, and nothing is published to the public
  network. Where it lives depends on the tier: the tenant's own relay with
  NIP-42 login (**private**, the default), or the public community relays
  (**shared**). See "Two tiers" below.

The community edition is the default and behaves exactly as before.

Status: the work is integrated on branch `business`. It has not been deployed
or pushed, and nothing has been written to the production relays.

## Two tiers

An `org` tenant picks where its records live with `HOLONS_TENANT_RELAY`
(`VITE_HOLONS_TENANT_RELAY` in browsers; `relayMode` in the tenant config).

| | **Private** (default) | **Shared** |
| --- | --- | --- |
| Setting | `HOLONS_TENANT_RELAY=private` (or unset) | `HOLONS_TENANT_RELAY=shared` |
| Relay | the tenant's own members-only relay (`deploy/relay/`), required in `HOLOSPHERE_RELAYS` | the community relays: `HOLOSPHERE_RELAYS`, or `relay.holons.io` and `relay.commonshub.dev` when unset |
| Who can read the relay | members only (NIP-42 AUTH + NIP-43 membership) | anyone on the internet |
| Record content | sealed (NIP-44, holon key); unsealable writes refused | the same: sealed, unsealable writes refused |
| Metadata (tags, pubkeys, timestamps, never-private lenses such as `users`, `_members`, `_vault`, kind-1808 logs) | visible to the relay operator and members | **visible to everyone who can reach the relay** |
| Federation, H3, public projections | off until `HOLONS_PUBLISH` | off until `HOLONS_PUBLISH` |
| NIP-42 AUTH | on; required by the relay | answered when the relay asks, never required |
| NIP-43 (join, claims, removal events) | yes (gateway) | not used |
| Signer (NIP-46, kind 24133) | over the tenant relay; non-members may reach only the signer | over the shared relay; same keys, same policy |
| Offboarding | remove the `_members` seat; the gateway drops the key and the signer follows the NIP-43 removal | remove the seat; the web admin then asks the signer to suspend the key (`POST /api/auth/signer/offboard`) |
| Invites | carry a NIP-43 relay claim | carry no claim; the invitee redeems over the open relay |
| Disclosure in the admin UI | none | a panel listing what is encrypted and what is public |
| Local dev | `pnpm dev:business` | `BUSINESS_TIER=shared pnpm dev:business` |

The shared tier is cheaper to run (no relay to operate) and is **not
private at the metadata level**: the shared relay shows which holon and lens
a record belongs to, who signed it and when, the member roster and roles, and
the protocol logs. That is accepted for this tier and must be disclosed to
the customer; `/api/auth/config` carries a `tenant` object with `tier` and the
disclosure text (`@holons/core/tenant` `sharedTierDisclosure`), and the admin
page shows it. Threat model: [`tenant-isolation.md`](./tenant-isolation.md).

## Enabling it

The web dashboard (`apps/web`) IS the Business edition and the kiosk is the
community edition; neither can be switched ([editions](../editions.md)). The
bot and MCP server take `HOLONS_EDITION=org` (`core/edition` `parseEdition`
accepts `org`, `organization`, `organisation` and `business`).

A web deployment therefore always needs the following (and the same keys with a
`VITE_` prefix at build time), or it refuses to start (this fails closed on
purpose):

- `HOLONS_TENANT=<slug>`: the tenant id.
- `HOLOSPHERE_RELAYS=wss://…`: the tenant's own relay. There is no fallback to
  the public relays (private tier). With `HOLONS_TENANT_RELAY=shared` this key
  is optional and the community relays are the default.
- Optional: `HOLOSPHERE_RELAY_AUTH` (defaults to AUTH on every relay),
  `HOLONS_PUBLISH=federation,h3,projections` (each is off by default), and
  `HOLONS_TENANT_CONFIG` (JSON).
- Sign-in:
  - Email: `SMTP_*`, or `EMAIL_WEBHOOK_URL` (the transport is inferred).
  - Work accounts: `AUTH_OIDC_PROVIDERS` and `AUTH_OIDC_<ID>_*`.
  - Key custody: the tenant NIP-46 signer, configured with `SIGNER_URL`,
    `SIGNER_API_SECRET` and `SIGNER_PUBKEY` on the web server. The signer
    service has its own `SIGNER_*` keys, including the KEK custody
    `SIGNER_KEY_CUSTODY` (`env`/`aws-kms`/`gcp-kms`). `KEY_CUSTODY=env` (or
    `aws-kms`/`gcp-kms`) is an explicit opt-out back to derived keys
    (`NOSTR_DERIVATION_SECRET`).
  - Sessions: `AUTH_*`.
- Environment: `HOLONS_ENV=production|staging|development`. Outside
  production, the guard refuses the live `Holons` namespace.
- Ops: `SENTRY_DSN`, `BOT_HEALTH_PORT`, `API_AUTH_PREFIXES`, `RATE_LIMIT_OFF`.

`.env.example` documents every key. More detail is in:

- [`../editions.md`](../editions.md)
- [`../identity-custody.md`](../identity-custody.md)
- [`../notifications.md`](../notifications.md)
- [`tenant-isolation.md`](./tenant-isolation.md)
- [`../runbooks/`](../runbooks/)

## What the workstreams delivered

| # | Workstream | Delivered |
| --- | --- | --- |
| 1 | **pipeline** | Committed lockfile. Blocking CI (build, typecheck, test, lint) on dev, main and business. `HOLONS_ENV` isolation with a per-env default namespace and a production-namespace guard (`core/holosphere/env.ts`). `docs/release.md` and a CHANGELOG section. |
| 2 | **edition** | `@holons/core/edition`: the `community`/`org` switch and the feature registry (one table of what each edition shows, with admin overrides in guarded `settings.features`). `@holons/core/vocabulary` business term packs. Edition gating on kiosk tabs, web nav and routes, MCP tools (descriptions localized, hidden-module tools disabled) and Telegram bot text. |
| 3 | **org** | `@holons/core/org`: organization record (`createOrganization`), team tree with leads, scoped RBAC (owner, admin, manager, member, guest, viewer) on the `_members` wire through the one capability table (`holosphere/capabilities.js`), and invites. Divisions (`createDivision`, `readDivisions`, `organizationPath`) are organizations inside an organization: each runs itself (own people, invites, modules) and is linked to its parent through federation, counting only when both sides agree (the division's guarded `organization.parentId` and the parent's federation record); its tasks roll up to the parent and the parent's announcements reach it. They need federation switched on for the deployment (`HOLONS_PUBLISH=federation`). Each invite has its own key pair, the token is only in the link fragment, redemption is signed, and pending seats wait for someone with the right rank. Web `/[id]/admin` (members and roles, teams, invites, modules) and `/invite/[org]/[inviteId]`. |
| 4 | **identity** | Web sign-in: email magic links (single use, rate limited), generic OIDC (Google, Microsoft, any issuer; PKCE and nonce), and custodial keys through the core custody layer (env, AWS KMS or GCP KMS adapters, with a rotation path). One revocable session cookie with "log out on all devices" and a maximum session age. The edition policy makes `org` custodial-only and hides key export. Kiosk remembers self-custody keys only. |
| 5 | **tenant** | `@holons/core/tenant`: tenant profile (`community` or `org`) and per-tenant relays. Private by default: a holon-wide NIP-44 key, sealing on create and on first write, and unsealable writes refused. NIP-42 AUTH in the relay transport. Federation, H3 and projections off unless the tenant enables them. `deploy/relay/`: strfry, a members-only write policy and a NIP-42 / NIP-43 gateway (not deployed): membership is folded from the tenant's `_members` logs plus NIP-43 joins, org invites carry a relay claim so an invitee can reach the relay before being seated, and non-members may only talk NIP-46 to the tenant signer. Threat model in `tenant-isolation.md`. |
| 6 | **notify** | `@holons/core/notifications`: event routing (the actor is skipped), preferences (channels, digest, mutes, pause), templates, digest planning and persistence. It owns the **one `EmailTransport`**, used by notifications, auth magic links and org invites. Web: SMTP, webhook or dev-console email plus a Telegram Bot API transport, a `/notifications` preferences page and a rate-limited test endpoint. |
| 7 | **legal** | `legal/business/`: drafts of the ToS, privacy policy, DPA (Art. 28 + SCC), subprocessors (taken from the code), security overview, pilot SLA, pilot order form and a CLA outreach plan. **All are drafts and need counsel.** |
| 8 | **tasks** | Task assignees, priority, due date, project and workflow status (`core/tasks/work.ts`). Assigned and due-soon events (`events.ts`). Cross-lens search (`@holons/core/search`). Core commands `updateTask`, `assignTask`, `listMyTasks` and `search`. Wired into MCP (`task_assign`, `search`, work fields on `task_create` and `task_update`), Telegram, web and the kiosk task form, list and detail chips. |
| 9 | **ops** | 64 KiB event guard: a core pre-check plus a holosphere backstop before the store or outbox. `@holons/core/ops`: SSRF guard, rate limiter, PII scrub, error reporter, health report, and an API guard (in the org edition, a session is required on proxy, media and AI routes). `/api/health` and `/api/client-error` on web and kiosk, optional Sentry, and a bot health port. `deploy/backup/`: encrypted off-site backup, restore drill and systemd timer. `docs/runbooks/`. |

### Integration decisions (made on `business`)

- **One EmailTransport**, owned by `@holons/core/notifications`, adapted to the
  dispatcher by `emailChannel`. The web builds it once in
  `apps/web/src/lib/server/notifications/email.ts`; auth and invites use the
  same instance. Setting `SMTP_HOST` alone now also enables email sign-in.
- **One edition vocabulary.** `core/edition` `parseEdition` is used by the
  tenant profile, the auth policy and the API guard; each previously had its
  own `'business'` or `'org'` check.
- **One holosphere factory.** `createHoloSphere` applies the namespace guard
  (pipeline) and the tenant profile (tenant) together.
- **Kiosk task form:** priority and due date join the existing autosave form;
  they are not a separate edit mode.
- **Telegram:** the tasks branch still imported `reflectJoin`/`reflectLeave`,
  which no longer exist (the roster mirror replaced them). Those imports were
  dropped.

### Shared tier + genesis rule (integrated on `business`, 2026-11-27)

`shared-genesis` and `shared-tenantmode` were merged with `--no-ff`. The only
conflict was the `@holons/core/tenant` export list, which now exports both
sides (`parseGenesisAuthorities`, `GENESIS_AUTHORITIES_ENV_KEY`,
`isSharedTier`, `isSharedTenant`).

- **Genesis rule** (`packages/holosphere/genesis.js`, `GENESIS.md`): readers
  drop any `_members` genesis by a key that the holon id does not allow, so a
  backdated genesis on an open relay cannot make a stranger the founder. New
  org, team and holon ids are self-certifying (`holon_` + salt + a hash of
  the founder key). Telegram ids trust `HOLONS_GENESIS_AUTHORITIES`, and
  legacy ids fall back to trust on first use (TOFU) pins.
- **Shared tier** (`HOLONS_TENANT_RELAY=shared`): an open community relay with
  no gateway and no NIP-43. Content stays sealed. Offboarding goes through
  `POST /api/auth/signer/offboard`, which suspends the key at the signer.
- **Fix found by the integration smoke:** an invitee accepted into a sealed
  org never got the holon key, because nothing on the org path called
  `privacy.sync`. `seatKey` and `unseatKey` (`core/org/seats.ts`) now resync
  after every change, the same rule `@holons/core/holons` applies to rosters.
- **Smoke (scripted and local only, not in CI).** On the shared tier: the
  admin signs in by email and signs over NIP-46 (no key in the session
  payload), creates an org with a self-certifying id, and writes a task that
  is sealed on the relay. An attacker publishes a backdated genesis and seats
  itself directly on the relay. Fresh readers with an empty store (the
  admin's new client, and a stranger) still fold the real founder and
  members. The attacker is not seated, cannot read and cannot `foundHolon`.
  The invite goes out with no claim and no NIP-43 traffic. user2 redeems, the
  admin accepts, and user2 reads the task. The admin removes user2, the
  offboard call suspends the key, the existing client can no longer sign, and
  re-authorizing is refused. Offboarding a seated key is refused (403).
  On the private tier, the founder and attacker steps pass the same way. The
  attacker writes to the upstream relay directly, because the gateway asks
  for AUTH. An authenticated bootstrap key's forged genesis is refused by the
  gateway ("its id names another founder").

## NEEDS HUMAN (consolidated checklist)

### Infrastructure and deployment

- [ ] Turn on branch protection that requires the CI `gate` check on dev, main
      and business.
- [ ] Set `HOLONS_ENV=production` on the live deployments (Netlify and the bot
      server). Set up a staging site with its own relays and namespace
      `HolonsStaging`.
- [ ] Confirm that the Node 22 used in CI matches the deploy runtimes.
- [ ] Review the regenerated `pnpm-lock.yaml`.
- [ ] Tenant relay:
  - Pin the strfry and node image tags and check that strfry is glibc-based.
  - Generate and store the relay key (`RELAY_SECRET`); rotating it voids every
    outstanding invite claim. Set `SIGNER_PUBKEY` once the tenant signer
    exists, and list the first owner and the server/bot keys in
    `bootstrap.txt`.
  - Build the gateway image from the repository root (compose does this):
    it imports `packages/holosphere`.
  - Nothing is deployed yet.
- [ ] Backups:
  - Provision the off-site bucket, encryption key and credentials.
  - Install the systemd timer.
  - Run the restore drill on staging.
  - Add uptime monitors on `/api/health` and the bot health port.
- [ ] Set `SENTRY_DSN` in each environment.

### Email, sign-in and custody

- [ ] Pick a mail provider. Set `SMTP_*` (or `EMAIL_WEBHOOK_URL`) and
      configure SPF and DKIM for the sender domain.
- [ ] Add double opt-in for self-declared notification email addresses before
      mailing arbitrary addresses.
- [ ] Register OIDC apps (Google and Microsoft) with the redirect URI
      `https://<host>/api/auth/oidc/<id>/callback` and set
      `AUTH_OIDC_*`.
- [ ] KMS: for `aws-kms` or `gcp-kms`, create the key and register the SDK
      client at startup. Importing `NOSTR_DERIVATION_SECRET` keeps existing
      identities.
- [ ] Build a shared revocation store (Redis or a DB table) for multi-instance
      or serverless deployments. Until then, logout-everywhere and single-use
      links hold only within one instance.
- [ ] Automate the key-rotation re-seat. **Do not rotate the custody key on a
      deployment that has custodial users until this exists.**
- [ ] Move kiosk, telegram-ui and the kiosk shifts and flows routes off direct
      `NOSTR_DERIVATION_SECRET` reads onto the core custody layer. Add email
      and OIDC to the kiosk login.
- [x] In org mode the browser no longer holds the user key: the tenant NIP-46
      signer (`packages/signer`) holds it. See `docs/identity-custody.md`.
- [ ] Signer: generate `SIGNER_NSEC`, `SIGNER_API_SECRET` and the KEK (or a
      KMS HMAC key), and run it on a private network next to the tenant
      relay. The DigitalOcean notes are in `packages/signer/README.md`.
      Nothing is deployed.
- [ ] Signer migration: build the subject list, run `holons-signer import`,
      switch the web server, then destroy `NOSTR_DERIVATION_SECRET` (runbook
      in `docs/identity-custody.md`).
- [x] Gateway carries NIP-46 (kind 24133 to/from `SIGNER_PUBKEY`) for client
      keys that are not members, and NIP-43 membership replaced the
      hand-edited allow-list (`deploy/relay/`).
- [x] Offboarding is standard-based: removing a member's `_members` seat
      makes the gateway drop the key and publish NIP-43 kind 8001; the signer
      follows 8001 and revokes that key's clients. On the shared tier the web
      admin calls `POST /api/auth/signer/offboard` after a removal, which
      suspends the key (refuses new sign-ins too). The private tier still
      only revokes clients; decide whether removal should also suspend.
- [ ] Wire per-user rotation: call `/v1/subjects/rotate`, then
      `reseatRotatedKeyEverywhere` with an owner/admin key, then
      `privacy.sync`.
- [ ] Multi-instance signer: a DB `SignerStore` (schema in the signer README)
      and a shared rate limiter and nonce cache.
- [ ] Decide whether the signer should be told the member's real org role
      (every web authorization uses `member` today).
- [ ] Hosting: the user asked for DigitalOcean. Nothing is deployed. Notes in
      `packages/signer/README.md` and `deploy/relay/README.md`: relay and
      signer on one droplet or two in one VPC, the signer's control API on
      the VPC address only, its store on an encrypted volume, the KEK in a
      root-only EnvironmentFile (DigitalOcean has no customer-managed KMS),
      TLS in front of the gateway, Managed PostgreSQL once a DB store exists.
- [ ] Docker: the gateway image (repository-root build context, shared
      `relay-state` volume) has not been built or run.

### Custody and membership: how they fit (integrated on `business`)

- **Keys:** one per user in the tenant NIP-46 signer, envelope-encrypted under
  a KEK. The browser makes a client key per tab; the web server authorizes it
  at the signer (HMAC control API) and the tab signs over kind 24133. No user
  secret reaches the browser.
- **Relay access:** NIP-42 AUTH for everyone, NIP-43 for membership. Members
  are the bootstrap list (first owner, relay key, signer) plus the seats of
  `_members` logs founded by a bootstrap key plus NIP-43 joins. An invite link
  carries a relay-minted claim targeted at the invite key, so the invitee can
  join before being seated; the join is spent once a member manager removes
  the key from `_members`.
- **Sealing:** org holons are sealed by default. `inviteredemptions` is never
  sealed, because the invitee writes it before holding the holon key.
- **Local stack:** `pnpm dev:business` runs exactly this shape: an in-memory
  mini-relay behind `deploy/relay/auth-gateway.mjs` on :7779, the signer
  (bunker + control API on :7790, JSON store), and the web app in org edition
  on :5175. Dev secrets live in `.business-dev/` (gitignored;
  `BUSINESS_RESET=1` wipes it). The first owner is `BUSINESS_ADMIN_EMAIL`
  (default `admin@example.test`), provisioned in the signer and listed in the
  bootstrap file at start.

### Product and policy decisions

- [ ] Genesis rule: set `HOLONS_GENESIS_AUTHORITIES` (and the `VITE_` twin)
      on every deployment to the full hex of the prod bot keys (current
      `fe256f08…`, and the former `e0d69040…` if it founded logs). Until
      then, Telegram-born holons are protected only by TOFU. Do not list a
      key unless you are sure of it: a Telegram holon founded by an unlisted
      key loses its founder in every reader.
- [ ] Genesis rule: a reader that first meets a legacy holon after a
      backdated genesis is already on a relay takes the attacker's. Decide
      whether org and shared-tier holons from before the rule need
      re-founding under self-certifying ids, and confirm that no prod holon
      has two geneses signed by different keys.
- [ ] Shared tier: a member removed by any path other than `/admin` (bot, MCP
      or script) keeps a working signer key until the grant expires
      (`SIGNER_MAX_CLIENT_TTL_S`, default 7 days). Decide whether a
      server-side `_members` watcher is wanted.

- [ ] Shared tier: confirm that public metadata (roster and roles, tags,
      kind-1808 logs, member profiles) is acceptable to the customer
      segment, and get counsel's wording for the Terms and DPA. Decide which
      community relays a shared tenant may use and who operates them.

- [ ] `HOLONS_EDITION=org` implies tenant isolation (own relay and
      `HOLONS_TENANT`). Confirm this coupling, or give vocabulary-only use its
      own key.
- [ ] `HOLONS_PUBLISH` is deployment-wide. Decide whether org admins need a
      per-holon switch.
- [ ] Decide on tag minimisation: the `h`, `l`, `d` and `n` tags and the
      `users`, `_members` and NIP-29 metadata are still visible to the relay
      operator.
- [ ] Erasure and crypto-shredding are not implemented. A GDPR procedure needs
      both relay-side deletion and key destruction.
- [ ] Org invites store the invitee's email in the `invites` lens. Seal it by
      default on org deployments.
- [ ] Invites are accepted only when an admin or manager opens `/admin`.
      Decide whether a server or bot key should accept them automatically.
- [ ] Nothing calls the notification producers yet: task assign, invite and
      due-soon events are emitted but not delivered. There is also no digest
      scheduler. Template localisation is English only.
- [ ] Telegram notifications use a direct Bot API adapter. Decide whether to
      route them through the bot's `dm()` instead.
- [ ] Open the `/admin` and `/invite` pages in a browser. They were only
      checked with svelte-check.

### Legal (all drafts need qualified counsel)

- [ ] Counsel review of every document in `legal/business/`, then fill the
      `[PLACEHOLDER]` fields: address, VAT, REA number, support email, pricing
      and SLA credits.
- [ ] Verify the `[VERIFY]` vendor facts: hosting country and DPA/SCC status
      of Netlify, the relay, Blossom and commonshub; AI provider retention and
      training terms; Telegram under a DPA.
- [ ] Pick the email, error-monitoring and billing vendors, then update
      `subprocessors.md`.
- [ ] Identify who operates the `Atlas` git author.
- [ ] Get CLA confirmations from external contributors (or plan clean-room
      rewrites), and decide how to treat the AI co-authored commits.
- [ ] Remove the `[[DEPENDS: …]]` markers once their features have shipped, or
      have counsel rewrite them as roadmap statements.

### Tasks

- [ ] Add the work fields (assignees, priority, due date, status) to the
      `core/actions` catalogue so voice and MCP parity cover them. MCP
      `task_update` currently applies them after the catalogue action runs.

## Phase 1 remaining

- **Billing and entitlements:** plans, seats, Stripe (or another provider),
  and entitlement checks feeding the feature registry.
- **Slack integration:** notifications and slash commands, alongside Telegram.
- **Calendar sync:** two-way Google and Microsoft calendar sync. ICS feeds
  exist today.
- **REST API and webhooks:** a stable public API over the core commands,
  outgoing webhooks for task and invite events, and API keys per org.
- **Projects, timesheets and approvals:** project records (tasks already carry
  `projectId`), time entries, and approval workflows.
- **Single shell:** one Business app shell instead of separate web, kiosk and
  admin entry points.
- **E2E:** browser end-to-end tests of the invite, admin and task UI flows
  against a throwaway tenant relay. A scripted smoke covers the same path at
  the API/relay level (sign-in in a headless browser, then NIP-46, org, task,
  invite + NIP-43 join, seat, read, removal); it is not in CI yet.
