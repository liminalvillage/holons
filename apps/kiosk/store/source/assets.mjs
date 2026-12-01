// SPDX-License-Identifier: AGPL-3.0-or-later
//
// App icons for the stores, rendered from logo.mjs:
//   AppIcon-1024.png         App Store / Play master (opaque, full bleed)
//   AppIcon-dark-1024.png    iOS dark appearance (transparent)
//   AppIcon-tinted-1024.png  iOS tinted appearance (transparent, greyscale)
//   play-icon-512.png        Google Play hi-res icon (opaque)
//   hubsnetwork-mark.svg     the mark, for documents and the composer
//
//   node assets.mjs <brandDir>
import fs from "fs";
import { launch } from "./kiosk.mjs";
import { mark } from "./logo.mjs";

const OUT = process.argv[2];
fs.mkdirSync(OUT, { recursive: true });
const b = await launch();
async function png(svg, size, file, transparent = false) {
  const p = await b.newPage({ viewport: { width: size, height: size } });
  await p.setContent(
    `<html><body style="margin:0;background:transparent"><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}" style="width:100%;height:100%;display:block"></body></html>`,
  );
  await p.waitForTimeout(150);
  await p.screenshot({ path: file, omitBackground: transparent });
  await p.close();
}
fs.writeFileSync(`${OUT}/hubsnetwork-mark.svg`, mark({ size: 1024 }));
fs.writeFileSync(
  `${OUT}/hubsnetwork-mark-teal.svg`,
  mark({ size: 1024, variant: "mark" }),
);
await png(mark({ size: 1024 }), 1024, `${OUT}/AppIcon-1024.raw.png`);
await png(
  mark({ size: 1024, variant: "dark" }),
  1024,
  `${OUT}/AppIcon-dark-1024.png`,
  true,
);
await png(
  mark({ size: 1024, variant: "tinted" }),
  1024,
  `${OUT}/AppIcon-tinted-1024.png`,
  true,
);
await png(mark({ size: 512 }), 512, `${OUT}/play-icon-512.raw.png`);
await b.close();
// The opaque icons go through ffmpeg to drop the alpha channel (App Store
// rejects a 1024 icon with alpha): see build.sh.
