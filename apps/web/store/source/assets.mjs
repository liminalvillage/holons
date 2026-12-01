// SPDX-License-Identifier: AGPL-3.0-or-later
// Store icons from logo.mjs: the 1024 App Store icon (opaque, no alpha), its
// iOS 18 dark (transparent) and tinted (greyscale) variants, the 512 Google
// Play icon and the reusable mark SVGs.
//
//   node assets.mjs <brandDir>
import fs from "fs";
import { execFileSync } from "child_process";
import { chromium } from "./pw.mjs";
import { mark } from "./logo.mjs";

const OUT = process.argv[2];
fs.mkdirSync(OUT, { recursive: true });
const FFMPEG = process.env.FFMPEG || "/opt/homebrew/bin/ffmpeg";
const b = await chromium.launch();
async function png(svg, size, file, transparent = false) {
  const p = await b.newPage({ viewport: { width: size, height: size } });
  await p.setContent(
    `<html><body style="margin:0;background:${transparent ? "transparent" : "#000"}"><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}" style="width:100%;height:100%;display:block"></body></html>`,
  );
  await p.waitForTimeout(150);
  await p.screenshot({ path: file, omitBackground: transparent });
  await p.close();
}
// Opaque RGB: App Store Connect rejects an icon with an alpha channel.
const opaque = (src, dst) => {
  execFileSync(FFMPEG, [
    "-v",
    "error",
    "-y",
    "-i",
    src,
    "-pix_fmt",
    "rgb24",
    dst,
  ]);
  fs.rmSync(src);
};

fs.writeFileSync(`${OUT}/holons-mark.svg`, mark({ size: 1024 }));
fs.writeFileSync(
  `${OUT}/holons-mark-transparent.svg`,
  mark({ size: 1024, bg: false }),
);
await png(mark({ size: 1024 }), 1024, `${OUT}/AppIcon-1024.tmp.png`);
opaque(`${OUT}/AppIcon-1024.tmp.png`, `${OUT}/AppIcon-1024.png`);
await png(
  mark({ size: 1024, bg: false }),
  1024,
  `${OUT}/AppIcon-dark-1024.png`,
  true,
);
await png(
  mark({ size: 1024, bg: false, ring: "#f2f2f2", grey: true }),
  1024,
  `${OUT}/AppIcon-tinted-1024.png`,
  true,
);
await png(mark({ size: 512 }), 512, `${OUT}/play-icon-512.tmp.png`);
opaque(`${OUT}/play-icon-512.tmp.png`, `${OUT}/play-icon-512.png`);
await b.close();
console.log(fs.readdirSync(OUT).join(" "));
