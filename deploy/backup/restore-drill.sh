#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# Restore drill: prove the newest backup is restorable WITHOUT touching the
# live relay or blob store. Restores the latest strfry export and a sample of
# Blossom blobs into a scratch directory, validates them, and prints a PASS/
# FAIL summary. Run quarterly and after any change to backup config; record
# the result in the drill log (docs/runbooks/restore.md).
#
# Usage: restore-drill.sh [SCRATCH_DIR]   (default: a fresh mktemp -d)
# Exit:  0 = PASS, 1 = FAIL

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
. "$HERE/lib.sh"
# Exported as it is read: restic takes its repository and credentials from
# the environment.
# shellcheck disable=SC1090
[ -f "${BACKUP_ENV_FILE:-/etc/holons/backup.env}" ] && { set -a; . "${BACKUP_ENV_FILE:-/etc/holons/backup.env}"; set +a; }

: "${DRILL_MAX_AGE_HOURS:=36}"   # newest snapshot must be younger than this
: "${DRILL_MIN_EVENTS:=1}"       # restored export must contain at least this many events
: "${DRILL_BLOB_SAMPLE:=20}"     # blobs whose sha256 is re-verified

require_tools restic
require_restic_env

scratch="${1:-$(mktemp -d "${TMPDIR:-/tmp}/holons-drill.XXXXXX")}"
mkdir -p "$scratch"
fail=0
check() { # check <label> <command...>
  local label="$1"; shift
  if "$@"; then log "PASS  $label"; else log "FAIL  $label"; fail=1; fi
}

log "drill scratch dir: $scratch (delete it afterwards; it holds a full relay export)"

if [ "$DRY_RUN" = 1 ]; then
  log "DRY-RUN: would restore latest strfry + blossom snapshots into $scratch and validate"
  exit 0
fi

# 1. Freshness of the newest strfry snapshot.
latest_epoch="$(restic snapshots --tag "$BACKUP_TAG_PREFIX-strfry" --latest 1 --json \
  | python3 -c 'import sys,json,datetime as d; s=json.load(sys.stdin); print(int(d.datetime.fromisoformat(s[-1]["time"][:19]).replace(tzinfo=d.timezone.utc).timestamp()))' 2>/dev/null || echo 0)"
age_h=$(( ( $(date -u +%s) - latest_epoch ) / 3600 ))
check "newest strfry snapshot is ${age_h}h old (limit ${DRILL_MAX_AGE_HOURS}h)" \
  test "$latest_epoch" -gt 0 -a "$age_h" -le "$DRILL_MAX_AGE_HOURS"

# 2. Restore the export and validate every line is a well-formed Nostr event.
"$HERE/restore.sh" strfry latest --to "$scratch/strfry"
export_file="$scratch/strfry/strfry-export.jsonl"
events="$(wc -l < "$export_file" | tr -d ' ')"
check "restored export has >= $DRILL_MIN_EVENTS events (got $events)" test "$events" -ge "$DRILL_MIN_EVENTS"
check "every export line parses as an event (id, pubkey, sig, kind)" \
  python3 - "$export_file" <<'PY'
import json, sys
bad = 0
for i, line in enumerate(open(sys.argv[1], encoding="utf-8"), 1):
    try:
        e = json.loads(line)
        assert all(k in e for k in ("id", "pubkey", "sig", "kind", "created_at"))
    except Exception:
        bad += 1
        if bad <= 3:
            print(f"bad line {i}", file=sys.stderr)
sys.exit(1 if bad else 0)
PY

# 3. Blossom: restore, then re-hash a sample (Blossom blobs are named by sha256).
if [ -n "$BLOSSOM_DIR" ]; then
  "$HERE/restore.sh" blossom latest --to "$scratch/blossom"
  mismatches=0; checked=0
  while IFS= read -r f; do
    name="$(basename "$f")"; want="${name%%.*}"
    [[ "$want" =~ ^[0-9a-f]{64}$ ]] || continue
    got="$( (sha256sum "$f" 2>/dev/null || shasum -a 256 "$f") | cut -d' ' -f1)"
    checked=$((checked + 1))
    [ "$got" = "$want" ] || mismatches=$((mismatches + 1))
  done < <(find "$scratch/blossom" -type f | head -n "$DRILL_BLOB_SAMPLE")
  check "blossom sample: $checked blobs re-hashed, $mismatches mismatches" test "$mismatches" -eq 0 -a "$checked" -gt 0
fi

if [ "$fail" = 0 ]; then log "DRILL PASS"; ping_ok; else log "DRILL FAIL"; ping_fail; fi
exit "$fail"
