#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# First-time setup of Holons ID ON THE SERVER, as root, after deploy.sh has
# placed the code:   ssh do-relay /opt/holons-id/ops/provision.sh
#
# Safe to run again: it never replaces a settings file or a secret that is
# there, and never prints one. What it does:
#   1. two users without a shell, and their state folders;
#   2. /etc/holons-id/signer.env and web.env, with secrets made here;
#   3. the two services, enabled and started;
#   4. the id.holons.io block in Caddy (unless ID_SKIP_CADDY=1).
set -euo pipefail
umask 077
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
OPS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE="${NODE:-/usr/local/bin/node}"
ETC=/etc/holons-id
SIGNER_JS=/opt/holons-id/signer/dist/main.js
[ -f "$SIGNER_JS" ] && [ -f /opt/holons-id/web/build/index.js ] || { echo "no code in /opt/holons-id: run deploy/id/deploy.sh first" >&2; exit 1; }
say() { printf '%s\n' "$*"; }

# 1. Users and folders.
for u in holons-id holons-id-signer; do
  id -u "$u" >/dev/null 2>&1 || useradd --system --home-dir "/var/lib/$u" --shell /usr/sbin/nologin "$u"
  install -d -m 0700 -o "$u" -g "$u" "/var/lib/$u"
done
install -d -m 0700 -o root -g root "$ETC"

# `fill <file> <NAME> <value>`: write the NAME= line of a settings file.
fill() {
  local file="$1" name="$2" value="$3" out
  # Through the environment, so no character of a secret is read as awk.
  out="$(NAME="$name" VALUE="$value" awk 'BEGIN{n=ENVIRON["NAME"]; v=ENVIRON["VALUE"]} index($0, n"=")==1 {print n"="v; next} {print}' "$file")"
  printf '%s\n' "$out" >"$file"
}

# 2a. The signer's settings: its key, its API secret and the vault's master
#     key are made here and written nowhere else.
if [ ! -f "$ETC/signer.env" ]; then
  install -m 0600 -o root -g root "$OPS/signer.env.example" "$ETC/signer.env"
  KEYS="$("$NODE" "$SIGNER_JS" keygen)"
  fill "$ETC/signer.env" SIGNER_NSEC "$(printf '%s\n' "$KEYS" | sed -n 's/^SIGNER_NSEC=//p')"
  fill "$ETC/signer.env" SIGNER_API_SECRET "$(openssl rand -hex 32)"
  fill "$ETC/signer.env" SIGNER_KEK_SECRET "$(openssl rand -hex 32)"
  printf '%s\n' "$KEYS" | sed -n 's/^SIGNER_PUBKEY=//p' >"$ETC/signer.pubkey"
  chmod 0644 "$ETC/signer.pubkey"
  say "made $ETC/signer.env (new secrets)"
else
  say "kept $ETC/signer.env"
fi

# 2b. The web app's settings. It shares one secret with the signer (to call
#     it) and has its own for sessions. Mail: the account the Business site
#     already sends with, unless ID_SMTP_FROM_ENV names another file or none.
if [ ! -f "$ETC/web.env" ]; then
  install -m 0600 -o root -g root "$OPS/web.env.example" "$ETC/web.env"
  fill "$ETC/web.env" ID_JWT_SECRET "$(openssl rand -hex 32)"
  fill "$ETC/web.env" ID_SIGNER_API_SECRET "$(sed -n 's/^SIGNER_API_SECRET=//p' "$ETC/signer.env")"
  fill "$ETC/web.env" ID_SIGNER_PUBKEY "$(cat "$ETC/signer.pubkey")"
  MAIL="${ID_SMTP_FROM_ENV-/root/holons-business-env/web.env}"
  if [ -n "$MAIL" ] && [ -f "$MAIL" ] && grep -q '^SMTP_HOST=.' "$MAIL"; then
    for k in SMTP_HOST SMTP_PORT SMTP_SECURE SMTP_USER SMTP_PASS; do
      fill "$ETC/web.env" "$k" "$(sed -n "s/^$k=//p" "$MAIL" | head -1)"
    done
    # The same sender address, under this service's name.
    ADDR="$(sed -n 's/^SMTP_FROM=//p' "$MAIL" | head -1 | sed -n 's/.*<\([^>]*\)>.*/\1/p')"
    [ -n "$ADDR" ] || ADDR="$(sed -n 's/^SMTP_USER=//p' "$MAIL" | head -1 | tr -d '"')"
    [ -n "$ADDR" ] && fill "$ETC/web.env" SMTP_FROM "\"Holons ID <$ADDR>\""
    say "made $ETC/web.env (mail as in $MAIL)"
  else
    say "made $ETC/web.env — NO MAIL YET: fill SMTP_* there, or nobody can sign in by email"
  fi
else
  say "kept $ETC/web.env"
fi

# 3. The services.
install -m 0644 "$OPS/holons-id-signer.service" "$OPS/holons-id.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now holons-id-signer >/dev/null
sleep 2
systemctl enable --now holons-id >/dev/null
sleep 3
systemctl is-active holons-id-signer holons-id
PORT="$(sed -n 's/^PORT=//p' "$ETC/web.env")"
if curl -fsS "http://127.0.0.1:${PORT:-3200}/config?client_id=kronos" 2>/dev/null | grep -q vault_pubkey; then
  say "Holons ID answers on 127.0.0.1:${PORT:-3200}"
else
  echo "Holons ID does not answer on 127.0.0.1:${PORT:-3200}; its last lines:" >&2
  journalctl -u holons-id -n 15 --no-pager >&2
  exit 1
fi
if journalctl -u holons-id -n 40 --no-pager | grep -q "sign-in is off"; then
  say "BUT sign-in is off:"; journalctl -u holons-id -n 40 --no-pager | grep "sign-in is off" | tail -1
fi

# 4. Caddy: the public name. The certificate comes once id.holons.io points
#    at this host.
CADDY_DIR=/var/snap/caddy/common
if [ "${ID_SKIP_CADDY:-0}" != 1 ] && [ -f "$CADDY_DIR/Caddyfile" ]; then
  if grep -q '^id\.holons\.io' "$CADDY_DIR/Caddyfile"; then
    say "kept the id.holons.io block in Caddy"
  else
    cp -p "$CADDY_DIR/Caddyfile" "$CADDY_DIR/Caddyfile.bak-$(date +%Y%m%d-%H%M%S)"
    { printf '\n'; grep -v '^#' "$OPS/Caddyfile.snippet"; } >>"$CADDY_DIR/Caddyfile"
    cd "$CADDY_DIR"
    if caddy validate --config Caddyfile --adapter caddyfile >/dev/null 2>&1; then
      caddy reload --config Caddyfile --adapter caddyfile >/dev/null 2>&1
      # The snap starts from caddy.json: a stale one would drop this site at the next restart.
      caddy adapt --config Caddyfile --adapter caddyfile >caddy.json.new 2>/dev/null && mv caddy.json.new caddy.json
      chmod 0644 Caddyfile caddy.json
      say "added id.holons.io to Caddy and reloaded it"
    else
      # Put the last good file back rather than leave a broken one behind.
      cp -p "$(ls -t Caddyfile.bak-* | head -1)" Caddyfile
      echo "the Caddy block did not validate; Caddyfile restored, nothing reloaded" >&2
      exit 1
    fi
  fi
fi

cat <<'NEXT'

Still to do by hand:
  - Copy /etc/holons-id/signer.env into a password manager NOW. Its
    SIGNER_KEK_SECRET is the only thing that opens the vault and its backups.
  - Set up the vault's backup: /opt/holons-id/ops/README.md, "Backup".
NEXT
