# Release process

## Branches

- `dev` is the trunk. Feature branches open PRs into `dev`; CI (typecheck,
  test, lint, build) must be green. All checks are blocking.
- `main` is production. `dev` is promoted to `main` by PR (fast-forward or
  merge commit, never direct pushes). Production deploys come only from `main`
  or from a `vX.Y.Z` tag on `main`.
- `business` is the Business-edition integration branch; it follows the same
  gate and merges into `dev` when a workstream set is complete.

## Environments

`HOLONS_ENV` (read once, in `@holons/core/holosphere`) selects the environment.

| HOLONS_ENV    | Default namespace | Deploys from        |
| ------------- | ----------------- | ------------------- |
| `development` | `HolonsDebug`     | local / PR previews |
| `staging`     | `HolonsStaging`   | `dev`               |
| `production`  | `Holons`          | `main` / tags       |

- Unset `HOLONS_ENV` behaves as before (production semantics, no guard), so
  existing deployments are unaffected. Set it explicitly on every new deploy.
- In `development` and `staging`, `createHoloSphere` refuses the production
  namespace `Holons` with a clear error unless `HOLONS_ALLOW_PROD_WRITES=1`.
- `HOLONS_APP` overrides the namespace. Staging must use its own relays and
  secrets, never production values.

## Lockfile

`pnpm-lock.yaml` is committed. CI installs with `--frozen-lockfile`; update the
lockfile in the same PR that changes dependencies.

## Changelog (changesets-style)

- Every user-visible PR adds a line under `## [Unreleased]` in the root
  `CHANGELOG.md` (Added / Changed / Fixed / Security), grouped by scope.
- Package-level changes may additionally add a `.changeset/*.md` file
  (`pnpm dlx @changesets/cli add`) naming the package and bump type.
- To cut a release: PR `dev` to `main` renaming `Unreleased` to
  `[X.Y.Z] - YYYY-MM-DD` and opening a fresh `Unreleased`; after merge, tag
  `vX.Y.Z` on `main` with `git tag -s`.

## Hotfixes

Branch from `main`, PR into `main`, tag a patch release, then merge `main`
back into `dev`.
