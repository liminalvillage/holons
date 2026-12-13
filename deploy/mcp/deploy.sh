#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# Build packages/mcp-ui from a committed ref and ship it to the server.
#   deploy/mcp/deploy.sh [ref] [ssh-host]     (defaults: HEAD, do-relay)
# Builds from `git archive`, so uncommitted changes never ship. The package
# has no native modules, so a macOS build runs on the Linux server as is.
set -euo pipefail
REF="${1:-HEAD}"
HOST="${2:-do-relay}"
ROOT="$(git rev-parse --show-toplevel)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

echo "building $(git -C "$ROOT" rev-parse --short "$REF") in $WORK"
git -C "$ROOT" archive "$REF" | tar -x -C "$WORK"
cd "$WORK"
pnpm install --frozen-lockfile --filter "@holons/mcp-ui..." >/dev/null
pnpm -F @holons/core build >/dev/null
pnpm -F @holons/mcp-ui build >/dev/null
pnpm --filter @holons/mcp-ui deploy --legacy --prod "$WORK/out" >/dev/null
if find "$WORK/out" -name '*.node' | grep -q .; then
  echo "native modules in the package: build on the server instead" >&2
  exit 1
fi

rsync -az --delete "$WORK/out/" "$HOST:/opt/holons-mcp/"
ssh "$HOST" 'chown -R root:root /opt/holons-mcp && systemctl restart holons-mcp && sleep 3 && systemctl is-active holons-mcp'
curl -fsS https://mcp.holons.io/.well-known/oauth-protected-resource/mcp >/dev/null && echo "mcp.holons.io answers"
