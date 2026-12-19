#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# Build Holons ID (apps/id) and its signer (packages/signer) and ship them.
#   deploy/id/deploy.sh [ref] [ssh-host]     (defaults: HEAD, do-relay)
#   deploy/id/deploy.sh --check              build the WORKING TREE, start
#                                            both here on spare ports, ask
#                                            them one question, stop. Ships
#                                            nothing.
# A deploy builds from `git archive`, so uncommitted changes never ship. The
# first deploy only places the code: run provision.sh on the server after it
# (see README.md). Later deploys restart both services and check the answer.
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
# Real path: pnpm deploy mis-resolves macOS's /var -> /private/var symlink.
WORK="$(cd "$(mktemp -d)" && pwd -P)"
PIDS=()
cleanup() {
  for p in "${PIDS[@]:-}"; do
    [ -n "$p" ] || continue
    kill "$p" 2>/dev/null || true
    wait "$p" 2>/dev/null || true
  done
  rm -rf "$WORK"
}
trap cleanup EXIT

build() { # build <source tree> -> $WORK/out/{web,signer}
  cd "$1"
  pnpm install --frozen-lockfile --filter "holons-id..." --filter "@holons/signer..." >/dev/null
  pnpm -F @holons/core build >/dev/null
  pnpm -F @holons/signer build >/dev/null
  pnpm -F holons-id build >/dev/null
  pnpm --filter holons-id deploy --legacy --prod "$WORK/out/web" >/dev/null
  pnpm --filter @holons/signer deploy --legacy --prod "$WORK/out/signer" >/dev/null
  [ -f "$WORK/out/web/build/index.js" ] || { echo "no web build in the package" >&2; exit 1; }
  [ -f "$WORK/out/signer/dist/main.js" ] || { echo "no signer build in the package" >&2; exit 1; }
  # Every package the built server imports by name must be in the package it
  # ships in: one that only resolves in the workspace would fail on the
  # server at the first sign-in that needs it (the mailer, say).
  (cd "$WORK/out/web" && node --input-type=module -e '
    import { readdirSync, readFileSync, statSync } from "node:fs";
    import { createRequire, builtinModules } from "node:module";
    import { join } from "node:path";
    const req = createRequire(join(process.cwd(), "build/index.js"));
    const files = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? files(p) : p.endsWith(".js") ? [p] : []; });
    const names = new Set();
    for (const f of files("build")) for (const m of readFileSync(f, "utf8").matchAll(/^import\s(?:[^;"\x27]*?\sfrom\s*)?["\x27]([^."\x27/][^"\x27]*)["\x27]/gm)) names.add(m[1]);
    const missing = [...names].filter((n) => !n.startsWith("node:") && !builtinModules.includes(n.split("/")[0]) && /^(@[a-z0-9-]+\/)?[a-z0-9][a-z0-9._-]*(\/.*)?$/.test(n)).filter((n) => { try { req.resolve(n); return false; } catch (e) { return e.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED"; } });
    if (process.env.ID_CHECK_VERBOSE) console.error("imports by name: " + [...names].sort().join(", "));
    if (missing.length) { console.error("the web package imports what it does not carry: " + missing.join(", ")); process.exit(1); }
  ')
  if find "$WORK/out" -name '*.node' | grep -q .; then
    echo "native modules in the package: build on the server instead" >&2
    exit 1
  fi
}

if [ "${1:-}" = "--check" ]; then
  echo "building the working tree in $WORK"
  mkdir "$WORK/src"
  rsync -a --exclude node_modules --exclude .git --exclude build --exclude dist \
    --exclude .svelte-kit --exclude '.id-dev*' --exclude graphify-out --exclude '.env*' "$ROOT/" "$WORK/src/"
  build "$WORK/src"
  # Both from the shipped packages alone, as on the server: production mode,
  # throwaway secrets and state.
  hex() { openssl rand -hex 32; }
  KEYS="$(node "$WORK/out/signer/dist/main.js" keygen)"
  NSEC="$(printf '%s\n' "$KEYS" | sed -n 's/^SIGNER_NSEC=//p')"
  PUB="$(printf '%s\n' "$KEYS" | sed -n 's/^SIGNER_PUBKEY=//p')"
  API="$(hex)"
  mkdir -p "$WORK/state"
  env -i PATH="$PATH" NODE_ENV=production SIGNER_NSEC="$NSEC" SIGNER_API_SECRET="$API" SIGNER_KEK_SECRET="$(hex)" \
    SIGNER_RELAYS=ws://127.0.0.1:9 SIGNER_TENANT_RELAY=shared SIGNER_STORE=json SIGNER_STORE_DIR="$WORK/state/signer" \
    SIGNER_HTTP_PORT=37791 SIGNER_ALLOW_RELEASE=1 node "$WORK/out/signer/dist/main.js" serve >"$WORK/signer.log" 2>&1 &
  PIDS+=($!)
  # exec: the job IS node, so stopping the job stops the server.
  (cd "$WORK/out/web" && exec env -i PATH="$PATH" NODE_ENV=production HOST=127.0.0.1 PORT=35180 ORIGIN=http://127.0.0.1:35180 \
    ID_JWT_SECRET="$(hex)" ID_SIGNER_URL=http://127.0.0.1:37791 ID_SIGNER_API_SECRET="$API" ID_SIGNER_PUBKEY="$PUB" \
    ID_SESSION_STORE_PATH="$WORK/state/sessions.json" EMAIL_TRANSPORT=console \
    HOLONS_APP_CLIENTS='{"check":{"name":"Check","redirects":["https://check.example.org/"],"custody":"device","firstParty":true}}' \
    node build/index.js >"$WORK/web.log" 2>&1) &
  PIDS+=($!)
  for _ in $(seq 1 40); do
    if curl -fsS "http://127.0.0.1:35180/config?client_id=check" >"$WORK/answer.json" 2>/dev/null; then break; fi
    sleep 0.5
  done
  if grep -q "\"vault_pubkey\":\"$PUB\"" "$WORK/answer.json" 2>/dev/null; then
    echo "ok: the packages start by themselves, and Holons ID reaches its signer"
    exit 0
  fi
  echo "the packages did not come up:" >&2
  tail -20 "$WORK/signer.log" "$WORK/web.log" >&2 || true
  exit 1
fi

REF="${1:-HEAD}"
HOST="${2:-do-relay}"
echo "building $(git -C "$ROOT" rev-parse --short "$REF") in $WORK"
mkdir "$WORK/src"
git -C "$ROOT" archive "$REF" | tar -x -C "$WORK/src"
build "$WORK/src"

ssh "$HOST" 'install -d -m 0755 /opt/holons-id/web /opt/holons-id/signer /opt/holons-id/ops'
rsync -az --delete "$WORK/out/web/" "$HOST:/opt/holons-id/web/"
rsync -az --delete "$WORK/out/signer/" "$HOST:/opt/holons-id/signer/"
rsync -az --delete "$WORK/src/deploy/id/" "$HOST:/opt/holons-id/ops/"
rsync -az "$WORK/src/deploy/backup/lib.sh" "$HOST:/opt/holons-id/ops/lib.sh"
ssh "$HOST" 'chown -R root:root /opt/holons-id && chmod -R go-w /opt/holons-id'

if ! ssh "$HOST" 'test -f /etc/holons-id/web.env'; then
  echo "the code is in place. First time: ssh $HOST /opt/holons-id/ops/provision.sh"
  exit 0
fi
ssh "$HOST" 'systemctl restart holons-id-signer && sleep 2 && systemctl restart holons-id && sleep 3 && systemctl is-active holons-id-signer holons-id'
# Through Caddy and TLS, checked on the server so a stale local DNS cache does not matter.
ssh "$HOST" 'curl -fsS --resolve id.holons.io:443:127.0.0.1 "https://id.holons.io/config?client_id=kronos" | grep -q vault_pubkey' && echo "id.holons.io answers"
