#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# Encrypted, deduplicated, off-site backup of:
#   - the strfry relay database (streamed `strfry export` -> JSONL), and
#   - the Blossom blob directory (BLOSSOM_DIR).
# Encryption is client-side (restic, AES-256 + Poly1305) BEFORE anything leaves
# the host; the off-site store only ever sees ciphertext.
#
# Usage:  backup.sh            # run now (cron/systemd timer calls this)
#         DRY_RUN=1 backup.sh  # print the plan, touch nothing
# Config: see backup.env.example. Never run against prod from a dev machine.

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"

[ -f "${BACKUP_ENV_FILE:-/etc/holons/backup.env}" ] && . "${BACKUP_ENV_FILE:-/etc/holons/backup.env}"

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

# 3. Retention, then a cheap integrity probe of a random 2% of pack data.
log "retention: daily=$KEEP_DAILY weekly=$KEEP_WEEKLY monthly=$KEEP_MONTHLY"
for kind in strfry blossom; do
  run restic forget --tag "$BACKUP_TAG_PREFIX-$kind" --group-by tags \
    --keep-daily "$KEEP_DAILY" --keep-weekly "$KEEP_WEEKLY" --keep-monthly "$KEEP_MONTHLY" --prune
done
run restic check --read-data-subset=2%

ping_ok
log "backup OK"
