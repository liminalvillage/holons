#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# Install or update the picture server on the relay droplet. From the repo:
#
#   rsync -a deploy/blossom/ do-relay:/opt/holons-blossom/ops/
#   ssh do-relay bash /opt/holons-blossom/ops/install.sh
#
# Safe to run again: it keeps the stored pictures and the Caddy block.
#   1. a user, and a size-capped disk for the pictures (DISK_GB, default 3),
#      so uploads can never fill the disk the relay writes to;
#   2. Deno and blossom-server, both pinned;
#   3. the service, enabled and (re)started;
#   4. the blossom.holons.io block in Caddy (unless BLOSSOM_SKIP_CADDY=1).
set -euo pipefail
umask 022
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE=/opt/holons-blossom
DATA=/var/lib/blossom
IMG=/var/lib/holons-blossom.img
DISK_GB="${DISK_GB:-3}"
DENO_VERSION=2.9.9
DENO_SHA256=96d071a7efe3104f3aab665ea4cfd7be8268a9b0e1ecdb4648b0108da91dd909
BLOSSOM_COMMIT=15077dd9ef87b22ed88cccfa2497346d73d8e33e # v6.5.1
say() { printf '%s\n' "$*"; }

# 1. User and disk.
id -u holons-blossom >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin holons-blossom
if [ ! -e "$IMG" ]; then
  truncate -s "${DISK_GB}G" "$IMG.new" # sparse: takes only what is stored
  chmod 0600 "$IMG.new"
  mkfs.ext4 -q -m 0 -L blossom "$IMG.new"
  mv "$IMG.new" "$IMG"
  say "made a ${DISK_GB} GB disk for pictures"
fi
mkdir -p "$DATA"
grep -q "^$IMG " /etc/fstab || echo "$IMG $DATA ext4 loop,nofail,nosuid,nodev,noexec 0 2" >>/etc/fstab
systemctl daemon-reload
mountpoint -q "$DATA" || mount "$DATA"
chown holons-blossom:holons-blossom "$DATA"
chmod 0750 "$DATA"
install -d -m 0750 -o holons-blossom -g holons-blossom "$DATA/blobs"

# 2. Program.
mkdir -p "$BASE/bin"
if [ "$("$BASE/bin/deno" --version 2>/dev/null | awk 'NR==1{print $2}')" != "$DENO_VERSION" ]; then
  tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/deno.zip" "https://github.com/denoland/deno/releases/download/v$DENO_VERSION/deno-x86_64-unknown-linux-gnu.zip"
  echo "$DENO_SHA256  $tmp/deno.zip" | sha256sum -c --quiet
  python3 -m zipfile -e "$tmp/deno.zip" "$tmp"
  install -m 0755 "$tmp/deno" "$BASE/bin/deno"
  rm -rf "$tmp"
  say "installed deno $DENO_VERSION"
fi
[ -d "$BASE/app/.git" ] || git init -q "$BASE/app"
if [ "$(git -C "$BASE/app" rev-parse -q --verify HEAD 2>/dev/null || true)" != "$BLOSSOM_COMMIT" ]; then
  git -C "$BASE/app" fetch -q --depth 1 https://github.com/hzrd149/blossom-server.git "$BLOSSOM_COMMIT"
  git -C "$BASE/app" checkout -q --detach "$BLOSSOM_COMMIT"
  say "installed blossom-server $BLOSSOM_COMMIT"
fi
(cd "$BASE/app" && DENO_DIR="$BASE/deno-dir" nice "$BASE/bin/deno" cache -q --frozen main.ts src/workers/*.ts)
install -m 0644 "$OPS/config.yml" "$BASE/config.yml"

# 3. Service.
install -m 0644 "$OPS/holons-blossom.service" /etc/systemd/system/holons-blossom.service
systemctl daemon-reload
systemctl enable -q holons-blossom
systemctl restart holons-blossom
for _ in $(seq 30); do
  code="$(curl -s -o /dev/null -m 2 -w '%{http_code}' http://127.0.0.1:3000/ || true)"
  [ "$code" = 404 ] && break
  sleep 1
done
[ "$code" = 404 ] || { journalctl -u holons-blossom -n 30 --no-pager >&2; exit 1; }
say "holons-blossom is up on 127.0.0.1:3000"

# 4. Caddy. The certificate comes once blossom.holons.io points at this host.
CADDY_DIR=/var/snap/caddy/common
if [ "${BLOSSOM_SKIP_CADDY:-0}" != 1 ] && [ -f "$CADDY_DIR/Caddyfile" ]; then
  cd "$CADDY_DIR"
  if grep -q '^blossom\.holons\.io' Caddyfile; then
    say "kept the blossom.holons.io block in Caddy"
  else
    bak="Caddyfile.bak-$(date +%Y%m%d-%H%M%S)"
    cp -p Caddyfile "$bak"
    { printf '\n'; grep -v '^#' "$OPS/Caddyfile.snippet"; } >>Caddyfile
    if caddy validate --config Caddyfile --adapter caddyfile >/dev/null 2>&1; then
      caddy reload --config Caddyfile --adapter caddyfile >/dev/null 2>&1
      # The snap starts from caddy.json: a stale one would drop this site at the next restart.
      caddy adapt --config Caddyfile --adapter caddyfile >caddy.json.new 2>/dev/null && mv caddy.json.new caddy.json
      chmod 0644 Caddyfile caddy.json
      say "added blossom.holons.io to Caddy and reloaded it"
    else
      cp -p "$bak" Caddyfile
      echo "the Caddy block did not validate; Caddyfile restored, nothing reloaded" >&2
      exit 1
    fi
  fi
fi
