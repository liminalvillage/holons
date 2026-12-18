#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
#
# with-credentials.sh <command…>: run a command with each of the unit's
# systemd credentials as an environment variable of the same name.
#
# A setting that must not sit in a file in the clear (the bot's key secret)
# is stored encrypted by secret.sh. systemd decrypts it when the service
# starts, into a memory-only directory only that service can read; this
# hands it to the program under the name it expects. See README.md,
# "Secrets kept encrypted".
set -eu
if [ -n "${CREDENTIALS_DIRECTORY:-}" ] && [ -d "$CREDENTIALS_DIRECTORY" ]; then
  for f in "$CREDENTIALS_DIRECTORY"/*; do
    [ -f "$f" ] || continue
    name=${f##*/}
    case "$name" in '' | [0-9]* | *[!A-Z0-9_]*) continue ;; esac
    export "$name=$(cat "$f")"
  done
fi
exec "$@"
