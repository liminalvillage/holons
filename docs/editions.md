# Editions: community and org (Business)

Holons ships one codebase with two editions. `community` is the default and
unchanged. `org` is the Business edition for companies, cooperatives and
self-managed teams.

## Resolution (one place)

`resolveEdition()` in `@holons/core/edition`: the holon's `settings.edition`
wins, then the deployment default, then `community`.

| Surface | Deployment default |
| --- | --- |
| web, kiosk | `VITE_HOLONS_EDITION=org` |
| MCP server, Telegram bot | `HOLONS_EDITION=org` |

The web and kiosk also read the displayed holon's `settings.edition` and
`settings.features` (admin toggles). The MCP server and bot are deployment-wide.

## Feature registry

`FEATURES` in `packages/core/src/edition/features.ts` is the only table that
says what each edition shows. Surfaces call `surfaceEnabled(edition, tabOrRoute)`
(see `SURFACE_FEATURES`) or `featureEnabled(edition, feature, overrides)`.

Org hides: on-chain (Pot, Bundles, EVO, wallet binding, mints/claims, the
`/flow` editor), lunations, h3/hex scales (map, navigator), DNA/SDGs, library
(admin may enable), leaderboards and scoring (admin may enable). `budgets`
(Flows) stays as an off-chain budget / bonus-pool calculator. `onchain` is not
admin-toggleable in org.

## Term packs

`@holons/core/vocabulary`: `community` (current) and `business`
(quest to task, hologram to linked item, lunation to cycle, ambassador to admin,
flow to budget, holon to organization, link to invite, appreciation to kudos).
`term()` gives a concept word; `localize()` rewrites free text (commands such as
`/quests`, handles and URL paths are left alone). Kiosk catalogs keep community
strings and layer `i18n/business.ts` overrides (en/it/es) in the org edition.
The MCP server localizes tool descriptions and disables hidden-module tools;
the bot localizes outgoing message text at the `callApi` boundary.

## Adding a module

Add a `FeatureId` and its edition flags in `FEATURES`, map the tab/route id in
`SURFACE_FEATURES`, and (for MCP) the tool-name prefix in
`packages/mcp-ui/src/edition.ts`.

## Organizations, roles, teams and invites

`@holons/core/org` is the organization model behind the org edition.

- **Organization**: a key-founded holon whose guarded `settings.organization`
  record (name, slug, plan placeholder, owner, invite defaults) and
  `settings.edition = 'org'` opt it in. `createOrganization` founds it; the
  founding key is the genesis and first owner. Module switches are this
  registry's `settings.features`, written by `setOrgModules` (admin; refused
  for features the edition does not let an admin flip).
- **Roles**: the `_members` log carries a rank on each seat — owner, admin,
  manager, member, guest, viewer — next to the coarse wire role old readers
  fold (owner/admin as admin, the rest as member). The capability table
  (`holosphere/capabilities.js`) is the one rule; under `{ edition: 'org' }`
  actions it does not name are denied.
- **Teams**: sub-holons listed in guarded `settings.orgTeams` with `parentId`
  (reports to) and `lead`. Owners and admins are seated in every team; a
  team's lead is its `manager` and manages that team only.
- **Invites**: a one-off key pair per invite. The secret (token) goes in the
  link's fragment and the email (`EmailTransport`, shared with auth magic
  links); the `invites` lens keeps the public half. The invitee signs a
  redemption proven with the token; `acceptRedemptions`, run by anyone whose
  rank may seat that role (the web `/admin` area runs it on open), seats the
  key in the team's and/or organization's log. Invite records include the
  invitee's email: seal the `invites` lens (private lenses) on deployments
  where the relay is not the organization's own.
- **Web**: `/<org>/admin` (members and roles, team tree, invites, modules) and
  `/invite/<org>/<invite>` (accept). The web creates invites client-side and
  shows the link to send; mailing it from a server needs a configured
  `EmailTransport`.

## Sign-in

`HOLONS_EDITION=org` (or `VITE_HOLONS_EDITION=org`) also makes sign-in
custodial-only: email magic links and OIDC work accounts are on, raw-key,
passkey and wallet logins are off, key export is hidden, and sessions are
shorter. See [identity-custody.md](./identity-custody.md).
