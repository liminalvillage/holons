#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# Off-site copy of the Holons ID vault (restic, encrypted before it leaves):
#   - /var/lib/holons-id-signer   every account's key, sealed, the sign-ins
#                                 that open each, and the audit log;
#   - /var/lib/holons-id          sign-outs and spent codes.
# The keys in it are ciphertext under SIGNER_KEK_SECRET, which is NOT in the
# copy: that one lives in /etc/holons-id/signer.env and in your password
# manager. A copy plus that secret restores every account; either alone
# restores none.
#
#   backup.sh            run now (the timer calls this)
#   DRY_RUN=1 backup.sh  say what would run
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../backup/lib.sh
. "$HERE/lib.sh" 2>/dev/null || . "$HERE/../backup/lib.sh"
# shellcheck disable=SC1090
[ -f "${BACKUP_ENV_FILE:-/etc/holons-id/backup.env}" ] && { set -a; . "${BACKUP_ENV_FILE:-/etc/holons-id/backup.env}"; set +a; }
: "${ID_VAULT_DIR:=/var/lib/holons-id-signer}" "${ID_STATE_DIR:=/var/lib/holons-id}"
TAG="${BACKUP_TAG_PREFIX}-vault"

trap 'ping_fail; log "vault backup FAILED"' ERR
require_tools restic
require_restic_env
[ "$DRY_RUN" = 1 ] || [ -d "$ID_VAULT_DIR" ] || die "no vault at $ID_VAULT_DIR"

log "vault backup start (repo=<redacted>)"
if [ "$DRY_RUN" != 1 ] && ! restic cat config >/dev/null 2>&1; then
  log "initialising restic repository"
  restic init
fi

# The state file is replaced whole (write, then rename) and the audit log
# only grows, so a copy taken while the signer runs is a state it was in.
# Taken to a private folder first, so restic reads files that no longer move.
SNAP="$(mktemp -d)"
trap 'rm -rf "$SNAP"; ping_fail; log "vault backup FAILED"' ERR
if [ "$DRY_RUN" != 1 ]; then
  mkdir -p "$SNAP/vault" "$SNAP/state"
  cp -p "$ID_VAULT_DIR"/signer-state.json "$SNAP/vault/" 2>/dev/null || log "no accounts yet"
  cp -p "$ID_VAULT_DIR"/signer-audit.jsonl "$SNAP/vault/" 2>/dev/null || true
  cp -p "$ID_STATE_DIR"/*.json "$SNAP/state/" 2>/dev/null || true
fi
(cd "$SNAP" && run restic backup . --tag "$TAG")
rm -rf "$SNAP"
trap 'ping_fail; log "vault backup FAILED"' ERR

log "retention: daily=$KEEP_DAILY weekly=$KEEP_WEEKLY monthly=$KEEP_MONTHLY"
run restic forget --tag "$TAG" --group-by tags \
  --keep-daily "$KEEP_DAILY" --keep-weekly "$KEEP_WEEKLY" --keep-monthly "$KEEP_MONTHLY" --prune
run restic check --read-data-subset=5%
ping_ok
log "vault backup done"
