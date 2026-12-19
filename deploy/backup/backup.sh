#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# Encrypted, deduplicated, off-site backup of:
#   - the strfry relay database (streamed `strfry export` -> JSONL),
#   - the Blossom blob directory (BLOSSOM_DIR), and
#   - any other state on the host (BACKUP_EXTRA_PATHS: a signer's store, a
#     proxy's configuration). Never a file of secrets: those are kept by
#     hand, away from the copies they open.
# Encryption is client-side (restic, AES-256 + Poly1305) BEFORE anything leaves
# the host; the off-site store only ever sees ciphertext.
#
# Usage:  backup.sh            # run now (cron/systemd timer calls this)
#         DRY_RUN=1 backup.sh  # print the plan, touch nothing
# Config: see backup.env.example. Never run against prod from a dev machine.

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"

# Exported as it is read: restic takes its repository and credentials from
# the environment.
# shellcheck disable=SC1090
[ -f "${BACKUP_ENV_FILE:-/etc/holons/backup.env}" ] && { set -a; . "${BACKUP_ENV_FILE:-/etc/holons/backup.env}"; set +a; }

trap 'ping_fail; log "backup FAILED"' ERR

require_tools restic
[ "$STRFRY_MODE" = docker ] && require_tools docker
require_restic_env

log "backup start (strfry=$STRFRY_MODE blossom=${BLOSSOM_DIR:-none} repo=<redacted>)"

# Initialise the repository on first use (idempotent).
if [ "$DRY_RUN" != 1 ] && ! restic cat config >/dev/null 2>&1; then
  log "initialising restic repository"
  restic init
fi

# 1. strfry: export streams a consistent LMDB read transaction; no downtime.
#    The pipe means a failed export fails the whole job (pipefail).
log "strfry export -> restic"
if [ "$DRY_RUN" = 1 ]; then
  log "DRY-RUN: $(strfry_tool) ... export | restic backup --stdin --stdin-filename strfry-export.jsonl --tag $BACKUP_TAG_PREFIX-strfry"
else
  strfry export | restic backup --stdin --stdin-filename strfry-export.jsonl --tag "$BACKUP_TAG_PREFIX-strfry"
fi

# 2. Blossom blobs: content-addressed (sha256) files, so restic dedup makes
#    every run after the first incremental.
if [ -n "$BLOSSOM_DIR" ]; then
  [ "$DRY_RUN" = 1 ] || [ -d "$BLOSSOM_DIR" ] || die "BLOSSOM_DIR is not a directory"
  log "blossom blobs -> restic"
  run restic backup "$BLOSSOM_DIR" --tag "$BACKUP_TAG_PREFIX-blossom"
else
  log "BLOSSOM_DIR unset — skipping blobs"
fi

# 3. Other state on the host, as files. Right for stores that replace their
#    files whole (write, then rename); a database that writes in place needs
#    its own export, like strfry above.
KINDS="strfry blossom"
if [ -n "$BACKUP_EXTRA_PATHS" ]; then
  # shellcheck disable=SC2086  # a list of paths, split on purpose
  set -- $BACKUP_EXTRA_PATHS
  if [ "$DRY_RUN" != 1 ]; then
    for p in "$@"; do [ -e "$p" ] || die "BACKUP_EXTRA_PATHS: no such path: $p"; done
  fi
  log "other state ($# paths) -> restic"
  run restic backup "$@" --tag "$BACKUP_TAG_PREFIX-state"
  KINDS="$KINDS state"
fi

# 4. Retention, then a cheap integrity probe of a random 2% of pack data.
log "retention: daily=$KEEP_DAILY weekly=$KEEP_WEEKLY monthly=$KEEP_MONTHLY"
for kind in $KINDS; do
  run restic forget --tag "$BACKUP_TAG_PREFIX-$kind" --group-by tags \
    --keep-daily "$KEEP_DAILY" --keep-weekly "$KEEP_WEEKLY" --keep-monthly "$KEEP_MONTHLY" --prune
done
run restic check --read-data-subset=2%

ping_ok
log "backup OK"
