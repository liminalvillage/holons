# @holons/auth-server

Server-side sign-in shared by the SvelteKit apps (`apps/web`, `apps/kiosk`,
`apps/wequest`).

`@holons/core/auth` owns the rules every surface must agree on, including
browsers: how a subject becomes a key, session policy, login methods. This
package holds the part that only a server can run: it needs Node
(`node:crypto`), `jose`, or a round trip to an identity provider. Core must
stay free of those, so they live here.

It ships TypeScript source (no build step); the apps bundle it through Vite.
It is not meant for the bot or for scripts run with plain `node`.

See `docs/plans/key-custody-unification.md` for what moves here next.
