#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# Build packages/site-ui from a committed ref and ship the meeting place.
#   deploy/meeting/deploy.sh [ref] [ssh-host]     (defaults: HEAD, do-relay)
# Builds from `git archive`, so uncommitted changes never ship. The package
# has no native modules that run, so a macOS build runs on the Linux server.
set -euo pipefail
REF="${1:-HEAD}"
HOST="${2:-do-relay}"
ROOT="$(git rev-parse --show-toplevel)"
# Real path: pnpm deploy mis-resolves macOS's /var -> /private/var symlink.
WORK="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$WORK"' EXIT

echo "building $(git -C "$ROOT" rev-parse --short "$REF") in $WORK"
git -C "$ROOT" archive "$REF" | tar -x -C "$WORK"
cd "$WORK"
pnpm install --frozen-lockfile --filter "@holons/site-ui..." >/dev/null
pnpm -F @holons/core build >/dev/null
pnpm -F @holons/notes-ui build >/dev/null
pnpm -F @holons/site-ui build >/dev/null
pnpm --filter @holons/site-ui deploy --legacy --prod out >/dev/null
if find "$WORK/out" -name '*.node' | grep -q .; then
  echo "native modules in the package: build on the server instead" >&2
  exit 1
fi

rsync -az --delete "$WORK/out/" "$HOST:/opt/holons-meeting/"
ssh "$HOST" 'chown -R root:root /opt/holons-meeting && systemctl restart holons-meeting && sleep 3 && systemctl is-active holons-meeting && curl -fsS http://127.0.0.1:4400/meeting.json'
