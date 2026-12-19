#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# Prove the vault's latest copy can be brought back, without touching the
# live one: restore it to a throwaway folder, then have the signer's own code
# read it (its audit log must still chain) and count the accounts.
#
#   restore-drill.sh            on the server, as root
#
# A real restore is the same three steps into the real place, with the
# services stopped: README.md, "Restore".
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../backup/lib.sh
. "$HERE/lib.sh" 2>/dev/null || . "$HERE/../backup/lib.sh"
# shellcheck disable=SC1090
[ -f "${BACKUP_ENV_FILE:-/etc/holons-id/backup.env}" ] && { set -a; . "${BACKUP_ENV_FILE:-/etc/holons-id/backup.env}"; set +a; }
: "${ID_VAULT_DIR:=/var/lib/holons-id-signer}"
NODE="${NODE:-/usr/local/bin/node}"
SIGNER_JS="${SIGNER_JS:-/opt/holons-id/signer/dist/main.js}"
require_tools restic
require_restic_env

OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
log "restoring the latest ${BACKUP_TAG_PREFIX}-vault copy to a throwaway folder"
restic restore latest --tag "${BACKUP_TAG_PREFIX}-vault" --target "$OUT" >/dev/null
if [ ! -f "$OUT/vault/signer-state.json" ]; then
  # Before the first account the vault has no file to copy.
  [ -f "$ID_VAULT_DIR/signer-state.json" ] && die "the copy holds no vault state, but the live vault has one"
  log "drill passed as far as it can: the copy opens and restores, and there are no accounts yet. Run it again after the first sign-in."
  exit 0
fi

count() { "$NODE" -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(Object.keys(s.subjects||{}).length)' "$1"; }
RESTORED="$(count "$OUT/vault/signer-state.json")"
LIVE="$( [ -f "$ID_VAULT_DIR/signer-state.json" ] && count "$ID_VAULT_DIR/signer-state.json" || echo 0)"

# The signer's own check of its audit log, with the real settings but the
# restored folder: the same code that would refuse to start on a bad one.
( set -a; . "${ID_SIGNER_ENV_FILE:-/etc/holons-id/signer.env}"; set +a
  SIGNER_STORE_DIR="$OUT/vault" "$NODE" "$SIGNER_JS" verify-audit ) || die "the restored audit log does not verify"

log "drill passed: $RESTORED accounts in the copy, $LIVE live now"
[ "$RESTORED" -le "$LIVE" ] || log "note: the copy holds MORE accounts than the live vault"
