#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="/root/holons"
NODE_BIN_DIR="/root/.nvm/versions/node/v22.14.0/bin"
# Every pm2 app that runs this checkout. HolonsBot, ReGenerativaBot and
# RegenOSBot share packages/telegram-ui/holosphere-store: restarted together
# they race on its snapshot rename ("store did not open"), so one at a time.
PM2_TARGETS=(HolonsBot HubsNetworkBot ReGenerativaBot RegenOSBot WhatsAppBot)
RESTART_GAP_S=20
LOG="/var/log/holonsbot-autodeploy.log"
LOCK="/var/lock/holonsbot-autodeploy.lock"

export PATH="$NODE_BIN_DIR:$PATH"

exec 9>"$LOCK"
flock -n 9 || exit 0

cd "$REPO_DIR"

git fetch --quiet

LOCAL=$(git rev-parse HEAD)
REMOTE=$(git rev-parse '@{u}')

if [ "$LOCAL" = "$REMOTE" ]; then
    exit 0
fi

echo "[$(date -Is)] update detected: $LOCAL -> $REMOTE" >> "$LOG"
git pull --ff-only >> "$LOG" 2>&1
# The build shares a small box with every live bot: run it at low priority so
# the bots keep answering while it compiles.
nice -n 15 pnpm install --frozen-lockfile >> "$LOG" 2>&1
# Node resolves @holons/core/* to dist/, so the bots run stale code (or fail on
# a missing export) unless core is rebuilt before they restart.
nice -n 15 pnpm -F @holons/core build >> "$LOG" 2>&1
for app in "${PM2_TARGETS[@]}"; do
    if pm2 describe "$app" > /dev/null 2>&1; then
        pm2 restart "$app" >> "$LOG" 2>&1
        sleep "$RESTART_GAP_S"
    fi
done
pm2 save >> "$LOG" 2>&1
echo "[$(date -Is)] restart complete" >> "$LOG"
