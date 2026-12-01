#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Rebuilds the whole Hubs Network store kit. See ../README.md first: it needs
# the kiosk dev server running ISOLATED (dead relays, scratch namespace).
#
#   PW_DIR=<dir with playwright-core> ./build.sh <scratchDir> [stills|video|all]
set -euo pipefail
S=${1:?usage: build.sh <scratchDir> [stills|video|all]}
WHAT=${2:-all}
HERE=$(cd "$(dirname "$0")" && pwd)
STORE=$(dirname "$HERE")
FF=${FFMPEG:-ffmpeg}
mkdir -p "$S"

if [[ $WHAT == all || $WHAT == stills ]]; then
  node "$HERE/assets.mjs" "$STORE/brand"
  for f in AppIcon-1024 play-icon-512; do # the opaque icons: no alpha channel
    "$FF" -loglevel error -y -i "$STORE/brand/$f.raw.png" -pix_fmt rgb24 "$STORE/brand/$f.png"
    rm "$STORE/brand/$f.raw.png"
  done
  node "$HERE/shots.mjs" "$S"
  node "$HERE/compose.mjs" "$S"
  rm -rf "$STORE/screenshots"
  mkdir -p "$STORE/screenshots"
  cp -R "$S/store/"* "$STORE/screenshots/"
fi

if [[ $WHAT == all || $WHAT == video ]]; then
  node "$HERE/rec.mjs" "$S"
  # Each clip's real-time frames → a steady 30 fps sequence at 886×1920.
  rm -rf "$S/clips/fr"
  echo -n "window.N={" > "$S/n.tmp"
  for c in "$S"/clips/*/; do
    c=$(basename "$c"); [[ $c == fr ]] && continue
    mkdir -p "$S/clips/fr/$c"
    "$FF" -loglevel error -y -f concat -safe 0 -i "$S/clips/$c/list.txt" \
      -vf "fps=30,scale=886:1920" -q:v 2 "$S/clips/fr/$c/%05d.jpg"
    echo -n "\"$c\":$(ls "$S/clips/fr/$c" | wc -l | tr -d ' ')," >> "$S/n.tmp"
  done
  echo "};" >> "$S/n.tmp"
  mv "$S/n.tmp" "$S/clips/fr/n.js"
  FRU="file://$S/clips/fr/"

  node "$HERE/music.mjs" "$S/promo.wav" promo
  node "$HERE/music.mjs" "$S/preview.wav" preview
  node "$HERE/renderv.mjs" "file://$HERE/comp.html?fr=$FRU" "$S/out-promo" 1080 1920
  node "$HERE/renderv.mjs" "file://$HERE/comp.html?fr=$FRU&land=1" "$S/out-land" 1920 1080
  node "$HERE/renderv.mjs" "file://$HERE/preview.html?fr=$FRU" "$S/out-preview" 886 1920

  mkdir -p "$STORE/video"
  enc() { # frames wav out
    "$FF" -loglevel error -y -framerate 30 -i "$1/%05d.jpg" -i "$2" \
      -c:v libx264 -profile:v high -level 4.0 -pix_fmt yuv420p -preset slow -crf 17 -r 30 \
      -c:a aac -b:a 256k -ar 48000 -ac 2 -shortest -movflags +faststart "$3"
  }
  enc "$S/out-promo" "$S/promo.wav" "$STORE/video/hubsnetwork-promo-1080x1920.mp4"
  enc "$S/out-land" "$S/promo.wav" "$STORE/video/hubsnetwork-promo-1920x1080.mp4"
  enc "$S/out-preview" "$S/preview.wav" "$STORE/video/hubsnetwork-app-preview-886x1920.mp4"
fi
echo "store kit built in $STORE"
