#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# Restore from the restic repository written by backup.sh.
#
#   restore.sh list                          show snapshots
#   restore.sh strfry [SNAPSHOT] --into-relay   import into the configured strfry
#   restore.sh strfry [SNAPSHOT] --to DIR       only write the JSONL to DIR (safe default)
#   restore.sh blossom [SNAPSHOT] --to DIR      restore blob files into DIR
#
# SNAPSHOT defaults to "latest". Restores NEVER overwrite BLOSSOM_DIR or the
# live strfry DB unless you pass --into-relay / a --to that you chose.
# `strfry import` is additive and idempotent (duplicate event ids are
# ignored), so importing into a live relay cannot corrupt it.
# See docs/runbooks/restore.md.

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"
# Exported as it is read: restic takes its repository and credentials from
# the environment.
# shellcheck disable=SC1090
[ -f "${BACKUP_ENV_FILE:-/etc/holons/backup.env}" ] && { set -a; . "${BACKUP_ENV_FILE:-/etc/holons/backup.env}"; set +a; }

usage() { sed -n '2,/^$/p' "$0" | sed 's/^# \{0,1\}//' | head -16; exit 2; }

cmd="${1:-}"; [ -n "$cmd" ] || usage
shift || true
snapshot=latest
if [ "${1:-}" ] && [[ "${1:-}" != --* ]]; then snapshot="$1"; shift; fi

mode=""; dest=""
while [ $# -gt 0 ]; do
  case "$1" in
    --into-relay) mode=relay ;;
    --to) mode=dir; dest="${2:-}"; shift ;;
    *) usage ;;
  esac
  shift
done

require_tools restic
require_restic_env

case "$cmd" in
  list)
    run restic snapshots --group-by tags
    ;;
  strfry)
    [ -n "$mode" ] || die "choose --into-relay or --to DIR"
    tag="$BACKUP_TAG_PREFIX-strfry"
    if [ "$mode" = dir ]; then
      [ -n "$dest" ] || die "--to needs a directory"
      run mkdir -p "$dest"
      if [ "$DRY_RUN" = 1 ]; then
        log "DRY-RUN: restic dump $snapshot strfry-export.jsonl --tag $tag > $dest/strfry-export.jsonl"
      else
        restic dump --tag "$tag" "$snapshot" strfry-export.jsonl > "$dest/strfry-export.jsonl"
        log "wrote $dest/strfry-export.jsonl ($(wc -l < "$dest/strfry-export.jsonl" | tr -d ' ') events)"
      fi
    else
      [ "$STRFRY_MODE" = docker ] && require_tools docker
      log "importing snapshot $snapshot into relay ($STRFRY_MODE)"
      if [ "$DRY_RUN" = 1 ]; then
        log "DRY-RUN: restic dump ... | $(strfry_tool) import"
      else
        restic dump --tag "$tag" "$snapshot" strfry-export.jsonl | strfry import
      fi
    fi
    ;;
  blossom)
    [ "$mode" = dir ] && [ -n "$dest" ] || die "blossom restore needs --to DIR"
    run mkdir -p "$dest"
    run restic restore "$snapshot" --tag "$BACKUP_TAG_PREFIX-blossom" --target "$dest"
    ;;
  *) usage ;;
esac
log "restore step '$cmd' done"
