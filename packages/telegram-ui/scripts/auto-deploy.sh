#!/usr/bin/env bash
# Run by cron every minute on the bot server: when the checkout's upstream
# branch has moved AND its CI has passed, deploy that commit and restart every
# bot. DEPLOY_WITHOUT_CI=1 skips the CI check when run by hand.
#
# A deploy is: check the commit out, install, build what the bots run from
# dist/, restart them. The commit whose build finished is written down
# ($BUILT), so a deploy that stopped halfway is finished on the next run, and
# one whose build fails is not tried again every minute.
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
NOTED="/var/lock/holonsbot-autodeploy.noted"
# Not under /var/lock: that is emptied at boot, and a reboot is not a deploy.
BUILT="/var/lib/holonsbot-autodeploy.built"
# The packages Node resolves to dist/ (their package.json "exports"). The bots
# run stale code, or fail on a missing export, unless these are rebuilt before
# they restart. Everything else runs from src/ through tsx.
BUILD_TARGETS=(@holons/core @holons/ai-ui @holons/mcp-ui @holons/voice-ui)
CI_RUNS="https://api.github.com/repos/liminalvillage/holons/actions/workflows/ci.yml/runs"

export PATH="$NODE_BIN_DIR:$PATH"

exec 9>"$LOCK"
flock -n 9 || exit 0

cd "$REPO_DIR"

# Log why nothing is deployed, once per reason: cron asks every minute.
note() {
    [ "$(cat "$NOTED" 2>/dev/null)" = "$1" ] && return 0
    echo "$1" > "$NOTED"
    echo "[$(date -Is)] $1" >> "$LOG"
}

# What CI says of a commit: "success", another conclusion, "in_progress",
# "queued", "none" (no run yet), or "unknown" (GitHub did not answer).
ci_state() {
    curl -fsS -m 20 "$CI_RUNS?head_sha=$1&event=push&per_page=1" 2>/dev/null | node -e '
        let body = "";
        process.stdin.on("data", d => (body += d)).on("end", () => {
            try {
                const [run] = JSON.parse(body).workflow_runs;
                console.log(run ? run.conclusion || run.status : "none");
            } catch {
                console.log("unknown");
            }
        });' || true
}

git fetch --quiet

LOCAL=$(git rev-parse HEAD)
REMOTE=$(git rev-parse '@{u}')

if [ "$LOCAL" = "$REMOTE" ]; then
    DONE=$(cat "$BUILT" 2>/dev/null || true)
    [ "$DONE" = "$LOCAL" ] && exit 0
    if [ "$DONE" = "failed $LOCAL" ]; then
        note "not deploying: the build of $LOCAL failed; see above, then push a fix or remove $BUILT"
        exit 0
    fi
    # Checked out, never built: a deploy that was cut short, or one made by
    # an earlier version of this script.
    echo "[$(date -Is)] finishing the deploy of $LOCAL" >> "$LOG"
else
    # Different is not the same as behind. A commit made here and never pushed
    # is not an update: taking it for one restarted every bot every three
    # minutes for two days (2026-12-22).
    if ! git merge-base --is-ancestor "$LOCAL" "$REMOTE"; then
        note "not deploying: this checkout has commits its upstream does not ($LOCAL, upstream $REMOTE); push them or reset"
        exit 0
    fi

    if [ "${DEPLOY_WITHOUT_CI:-0}" != "1" ]; then
        # Every other minute: GitHub answers 60 anonymous requests an hour.
        (( 10#$(date +%M) % 2 == 0 )) || exit 0
        CI=$(ci_state "$REMOTE")
        if [ "$CI" != "success" ]; then
            note "waiting for CI on $REMOTE: $CI"
            exit 0
        fi
    fi

    echo "[$(date -Is)] update detected: $LOCAL -> $REMOTE" >> "$LOG"
    # The commit CI passed, not whatever the branch holds by now.
    git merge --ff-only "$REMOTE" >> "$LOG" 2>&1
fi

HEAD_NOW=$(git rev-parse HEAD)

# The build shares a small box with every live bot: run it at low priority and
# one package at a time, so the bots keep answering while it compiles.
build() {
    nice -n 15 pnpm install --frozen-lockfile || return 1
    local filters=()
    for pkg in "${BUILD_TARGETS[@]}"; do filters+=(--filter "$pkg"); done
    nice -n 15 pnpm --workspace-concurrency=1 "${filters[@]}" build
}

# A bot restarted on a half-built dist/ is worse than one left on the old
# code: without a finished build nothing restarts.
if ! build >> "$LOG" 2>&1; then
    echo "failed $HEAD_NOW" > "$BUILT"
    echo "[$(date -Is)] build failed for $HEAD_NOW: no bot restarted" >> "$LOG"
    exit 1
fi
# Written before the restarts: if one of them fails, the next run must not
# build and restart everything again, every minute.
echo "$HEAD_NOW" > "$BUILT"

for app in "${PM2_TARGETS[@]}"; do
    if pm2 describe "$app" > /dev/null 2>&1; then
        pm2 restart "$app" >> "$LOG" 2>&1
        sleep "$RESTART_GAP_S"
    fi
done
pm2 save >> "$LOG" 2>&1
echo "[$(date -Is)] restart complete" >> "$LOG"
