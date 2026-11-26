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

## Sign-in

`HOLONS_EDITION=org` (or `VITE_HOLONS_EDITION=org`) also makes sign-in
custodial-only: email magic links and OIDC work accounts are on, raw-key,
passkey and wallet logins are off, key export is hidden, and sessions are
shorter. See [identity-custody.md](./identity-custody.md).
