#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# secret.sh — keep one setting of a Holons ID service encrypted on disk.
# Run as root on the server:
#
#   printf %s "$VALUE" | secret.sh set holons-id-signer NOSTR_DERIVATION_SECRET
#   secret.sh drop holons-id-signer NOSTR_DERIVATION_SECRET
#   secret.sh list
#
# `set` reads the value from standard input (never an argument, which would
# show in the process list), encrypts it with systemd-creds and tells the
# service to load it. The service gets it at start, through
# with-credentials.sh; restart the service afterwards.
#
# What this protects: the file on disk, and any copy of it, is useless off
# this machine. What it does not: root on this machine can decrypt it, since
# the machine's own key (/var/lib/systemd/credential.secret, or its TPM when
# it has one) is what opens it.
set -euo pipefail
dir=/etc/holons-id/credentials
die() { echo "secret.sh: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run as root"
cmd=${1:-}
if [ "$cmd" = list ]; then
  for u in holons-id holons-id-signer; do
    for c in /etc/systemd/system/"$u".service.d/credential-*.conf; do
      [ -f "$c" ] || continue
      n=${c##*/credential-}
      echo "$u: ${n%.conf}"
    done
  done
  exit 0
fi
unit=${2:-}
name=${3:-}
[[ "$unit" =~ ^holons-id(-signer)?$ ]] || die "unit is holons-id or holons-id-signer"
[[ "$name" =~ ^[A-Z][A-Z0-9_]*$ ]] || die "the name is the setting's, like NOSTR_DERIVATION_SECRET"
dropin=/etc/systemd/system/$unit.service.d/credential-$name.conf
case "$cmd" in
set)
  [ -t 0 ] && die "give the value on standard input"
  value=$(cat)
  [ -n "$value" ] || die "the value is empty"
  umask 077
  install -d -m 0700 "$dir"
  systemd-creds setup >/dev/null
  printf %s "$value" | systemd-creds encrypt --name="$name" - "$dir/$name.cred.new"
  unset value
  mv "$dir/$name.cred.new" "$dir/$name.cred"
  install -d -m 0755 "/etc/systemd/system/$unit.service.d"
  printf '[Service]\nLoadCredentialEncrypted=%s:%s\n' "$name" "$dir/$name.cred" > "$dropin"
  chmod 0644 "$dropin"
  systemctl daemon-reload
  echo "$name is stored encrypted for $unit; restart it to take effect"
  ;;
drop)
  rm -f "$dropin" "$dir/$name.cred"
  systemctl daemon-reload
  echo "$name is no longer given to $unit; restart it to take effect"
  ;;
*) die "set, drop or list" ;;
esac
