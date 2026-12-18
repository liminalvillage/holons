#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# Shared helpers for the Holons backup scripts. Sourced, never executed.
# Configuration comes ONLY from the environment (see backup.env.example);
# nothing here ever prints a secret.

set -euo pipefail

: "${DRY_RUN:=0}"                         # 1 = print what would run, change nothing
: "${STRFRY_MODE:=docker}"                # docker | native
: "${STRFRY_CONTAINER:=strfry}"           # docker mode: container name
: "${STRFRY_BIN:=strfry}"                 # native mode: strfry binary
: "${STRFRY_CONFIG:=/etc/strfry.conf}"    # native mode: --config path
: "${BLOSSOM_DIR:=}"                      # host directory holding Blossom blobs ("" = skip)
: "${BACKUP_EXTRA_PATHS:=}"                 # other files and folders of state, space-separated ("" = none)
: "${BACKUP_TAG_PREFIX:=holons}"          # restic tag prefix (per environment, e.g. holons-prod)
: "${KEEP_DAILY:=14}" "${KEEP_WEEKLY:=8}" "${KEEP_MONTHLY:=12}"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

# run <cmd...> — honours DRY_RUN.
run() {
  if [ "$DRY_RUN" = 1 ]; then log "DRY-RUN: $*"; return 0; fi
  "$@"
}

require_tools() {
  [ "$DRY_RUN" = 1 ] && return 0
  local t
  for t in "$@"; do command -v "$t" >/dev/null 2>&1 || die "missing required tool: $t"; done
}

# restic needs a repository and a password source; fail early and clearly.
require_restic_env() {
  [ -n "${RESTIC_REPOSITORY:-}" ] || die "RESTIC_REPOSITORY is not set (e.g. s3:s3.eu-central-1.amazonaws.com/bucket/holons or sftp:user@host:/backups/holons)"
  [ -n "${RESTIC_PASSWORD_FILE:-}${RESTIC_PASSWORD_COMMAND:-}${RESTIC_PASSWORD:-}" ] || die "set RESTIC_PASSWORD_FILE (preferred) or RESTIC_PASSWORD_COMMAND"
  if [ -n "${RESTIC_PASSWORD_FILE:-}" ] && [ "$DRY_RUN" != 1 ]; then
    [ -r "$RESTIC_PASSWORD_FILE" ] || die "RESTIC_PASSWORD_FILE not readable"
  fi
}

# strfry <args...> — run the strfry CLI in the configured mode (stdin/stdout passthrough).
strfry() {
  case "$STRFRY_MODE" in
    docker) docker exec -i "$STRFRY_CONTAINER" /app/strfry "$@" ;;
    native) "$STRFRY_BIN" --config "$STRFRY_CONFIG" "$@" ;;
    *) die "STRFRY_MODE must be docker or native" ;;
  esac
}

strfry_tool() { [ "$STRFRY_MODE" = docker ] && echo docker || echo "$STRFRY_BIN"; }

# Optional dead-man's-switch ping (healthchecks.io style) so a SILENT failure
# of the backup job itself raises an alert. ping_ok / ping_fail.
ping_ok()   { [ -n "${BACKUP_PING_URL:-}" ] && [ "$DRY_RUN" != 1 ] && curl -fsS -m 10 --retry 2 "$BACKUP_PING_URL" >/dev/null 2>&1 || true; }
ping_fail() { [ -n "${BACKUP_PING_URL:-}" ] && [ "$DRY_RUN" != 1 ] && curl -fsS -m 10 --retry 2 "${BACKUP_PING_URL%/}/fail" >/dev/null 2>&1 || true; }
