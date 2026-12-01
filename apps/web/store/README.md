# Holons: store kit

This folder holds the App Store and Google Play listing for the Holons mobile
app, which is the Business-edition dashboard in `apps/web`. It contains the
copy, icons, framed screenshots, app previews and the promo video. Everything
here can be regenerated with the scripts in `source/`.

| Path                      | What                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `metadata.md`             | Listing copy for both stores, with length limits, review notes and the open TODOs                                                                                         |
| `brand/`                  | `AppIcon-1024.png` (opaque), `AppIcon-dark-1024.png`, `AppIcon-tinted-1024.png`, `play-icon-512.png`, mark SVGs                                                           |
| `screenshots/iphone-6.9/` | 8 × 1320×2868                                                                                                                                                             |
| `screenshots/ipad-13/`    | 6 × 2064×2752                                                                                                                                                             |
| `screenshots/play-phone/` | 8 × 1080×1920, plus `play-feature-1024x500.png`                                                                                                                           |
| `video/`                  | `holons-app-preview-886x1920.mp4` (25 s), `holons-ipad-preview-1200x1600.mp4` (25 s), `holons-promo-1080x1920.mp4` (35 s). All are H.264 at 30 fps with AAC 48 kHz audio. |

## Data: fictional, local, never production

`source/stage.mjs` starts the local Business stack (`scripts/dev-business.mjs`:
an in-memory mini-relay, the tenant signer and the web app). It runs on its
own namespace (`HolonsStoreDemo`) with the shared tier and dev auto-login
turned off. It signs in a fictional owner (`alex@northwind.example`) through
the console email transport, then founds the fictional organisations
"Northwind Commons" and "Riverside Makers" and seeds them from
`source/demo-data.mjs`.

The seed covers tasks and events, roles, expenses, library items, the
shopping list, checklists and teams. It also switches on the optional modules
and sets a value equation. Completed tasks go through core's completion plan,
so they reach the ledger and the scores the same way a real completion does.

Every browser request that does not go to localhost is aborted. The relay is
held in memory, so each run starts empty.

## Regenerate

Prerequisites:

- `playwright-core@1.47.2`, which matches the cached `chromium-1134`. Install it anywhere and set `PLAYWRIGHT_CORE` to that folder.
- ffmpeg, at `/opt/homebrew/bin/ffmpeg` or set with `FFMPEG`.
- A built core (`packages/core/dist`).

```sh
cd apps/web/store/source
export PLAYWRIGHT_CORE=/path/to/folder/with/node_modules/playwright-core
W=/tmp/holons-store                       # work dir: raw captures, clips, frames

node stage.mjs $W &                        # stack up + seeded; leave it running
node assets.mjs ../brand                   # icons
node shots.mjs $W                          # raw captures → $W/hi
node compose.mjs $W ..                     # framed screenshots + Play feature graphic
node rec.mjs $W                            # phone + iPad clips → $W/clips/fr (30 fps)
sh video.sh $W                             # music.mjs + renderv.mjs + ffmpeg → ../video
kill %1                                    # stop the stack
```

Rate limit: the web server authorises at most 30 signer connections per hour
for each member, and every full page load uses one. `shots.mjs` and `rec.mjs`
therefore load one page per device and move between screens with client-side
navigation. If a run fails with "holosphere not ready", restart `stage.mjs`.

## Video and music

- `music.mjs` synthesises a song at 96 bpm. Bars are 2.5 s long, and the loop is Dmaj9, Bm9, Gmaj9, A6sus: e-piano, mallets, sub bass, brushed swing hats and snaps. The output is deterministic. `promo` renders the whole 35 s song. `preview` renders the 25 s from the drop to the outro.
- `comp.html` is the promo timeline, `preview.html` the iPhone app preview and `preview-ipad.html` the iPad app preview. Each scene lasts a whole number of bars, and caption changes land on beats. `renderv.mjs` renders each timeline frame by frame at 30 fps.
