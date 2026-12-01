<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->

# Hubs Network — store kit

Everything the App Store and Google Play listings need, and the scripts that
make it. Listing text: [`metadata.md`](./metadata.md).

```
brand/        AppIcon-1024 (+ dark, tinted), play-icon-512, the mark as SVG
screenshots/  iphone-6.9 (1320×2868) ×8, ipad-13 (2064×2752) ×4,
              play-phone (1080×1920) ×6, play-feature-graphic-1024x500
video/        app preview 886×1920 (25 s), promo 1080×1920 and 1920×1080 (35 s)
source/       the generators (below)
```

All people, hubs and records shown are fictional ("Sunfield Commons", see
`source/demo.js`).

## How it is made

1. `source/kiosk.mjs` opens the real kiosk in headless Chromium whose DNS
   resolves **only localhost**, writes the demo hub into the page's own local
   store through the app's write path (`source/demo.js`), reloads, and logs
   the fictional member in by setting the app's `currentUser` store. Nothing
   can reach a relay.
2. `shots.mjs` captures the raw screens; `compose.mjs` frames them with the
   headlines in the kiosk's palette (paper, teal, post-it colours).
3. `rec.mjs` records phone clips with a CDP screencast; `music.mjs` writes
   the original soundtrack ("Commons", 96 bpm, a bar = 2.5 s);
   `timeline.js` is the shared bar-grid timeline that `comp.html` (promo,
   portrait and `&land=1` landscape) and `preview.html` (App Store preview)
   render frame by frame through `renderv.mjs`; ffmpeg muxes H.264 + AAC.
4. `logo.mjs` / `assets.mjs` draw the icons from `apps/kiosk/static/icon-512.svg`.

## Regenerate

**1. Start the kiosk dev server isolated** — dead relays, a scratch namespace,
no dev auto-login (the root `.env` points at LIVE production):

```bash
pnpm -F @holons/core build          # the kiosk runs core's dist
cd apps/kiosk
DEV_TELEGRAM_USER= VITE_KIOSK_APP=HubsStoreDemo \
VITE_KIOSK_RELAYS=ws://127.0.0.1:9 VITE_HOLOSPHERE_RELAYS=ws://127.0.0.1:9 \
VITE_KIOSK_PROJECTIONS=off VITE_HOLOSPHERE_ENFORCE=off \
  npx vite dev --port 5283 --strictPort
```

Restart it rather than letting it hot-reload app files before a capture: an
HMR-stamped module is a different instance from the one the scripts import.

**2. Get playwright-core** matching a cached Chromium (here 1.47.2 ↔
`ms-playwright/chromium-1134`) in a scratch directory, outside the repo:

```bash
mkdir -p /tmp/hubs-store && cd /tmp/hubs-store && npm i playwright-core@1.47.2
```

**3. Build** (ffmpeg on PATH, or `FFMPEG=/opt/homebrew/bin/ffmpeg`):

```bash
PW_DIR=/tmp/hubs-store apps/kiosk/store/source/build.sh /tmp/hubs-store stills  # icons + screenshots
PW_DIR=/tmp/hubs-store apps/kiosk/store/source/build.sh /tmp/hubs-store video   # clips, song, 3 mp4s
```

Intermediate frames stay in the scratch directory. `KIOSK_URL` overrides the
dev server address, `DEMO_NOW` the fixed morning every capture shows
(default `2026-12-02T10:40:00`).

Single steps: `node shots.mjs <dir> p-tasks d-flows`, `node rec.mjs <dir> D-deck`,
`node music.mjs out.wav promo|preview`.
