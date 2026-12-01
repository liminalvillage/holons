#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
# Renders the soundtrack and the three videos from recorded clips (rec.mjs).
#   sh video.sh <workDir>         (run from store/source)
set -e
W=$1; FF=${FFMPEG:-/opt/homebrew/bin/ffmpeg}; V=../video; mkdir -p "$W/audio" "$V"
node music.mjs "$W/audio/promo.wav" promo
node music.mjs "$W/audio/preview.wav" preview
node renderv.mjs "$PWD/comp.html" "$W" "$W/frames/promo" 1080 1920
node renderv.mjs "$PWD/preview.html" "$W" "$W/frames/preview" 886 1920
node renderv.mjs "$PWD/preview-ipad.html" "$W" "$W/frames/ipad" 1200 1600
# App previews: H.264 High, 30 fps, ≤ 12 Mbit/s, AAC 48 kHz stereo.
PREV="-c:v libx264 -profile:v high -level 4.0 -pix_fmt yuv420p -b:v 10M -maxrate 12M -bufsize 20M -r 30 -c:a aac -b:a 256k -ar 48000 -shortest -movflags +faststart"
$FF -v error -y -framerate 30 -i "$W/frames/promo/%05d.jpg" -i "$W/audio/promo.wav" -c:v libx264 -profile:v high -pix_fmt yuv420p -crf 18 -preset slow -r 30 -c:a aac -b:a 256k -ar 48000 -shortest -movflags +faststart "$V/holons-promo-1080x1920.mp4"
$FF -v error -y -framerate 30 -i "$W/frames/preview/%05d.jpg" -i "$W/audio/preview.wav" $PREV "$V/holons-app-preview-886x1920.mp4"
$FF -v error -y -framerate 30 -i "$W/frames/ipad/%05d.jpg" -i "$W/audio/preview.wav" $PREV "$V/holons-ipad-preview-1200x1600.mp4"
ls -la "$V"
