#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// App icon + splash for a Capacitor app, drawn from the Holons mark (two
// interlocking circles — apps/kiosk/static/icon-512.svg, apps/web's
// favicon.svg) in the app's own colours, then fanned out to every iOS and
// Android size by @capacitor/assets.
//
//   node scripts/native-assets.mjs <appDir> --bg <hex> --fg <hex>
//
// The source PNGs are written to a temporary folder (removed after), so the app keeps only
// the generated native resources (ios/App/App/Assets.xcassets, android res).

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";

const [appArg, ...rest] = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : fallback;
};
if (!appArg) {
  console.error("usage: native-assets.mjs <appDir> --bg <hex> --fg <hex>");
  process.exit(1);
}
const appDir = resolve(appArg);
const bg = opt("bg", "#0e6b66");
const fg = opt("fg", "#f7f4ec");
const darkBg = opt("dark-bg", bg);
const sharp = createRequire(join(appDir, "package.json"))("sharp");

/** The mark on a square canvas; `scale` = mark width / canvas width. */
function svg(size, { background, scale }) {
  // icon-512.svg geometry: circles r=75 at 218.5/293.5, stroke 25, on 512.
  const k = (size * scale) / 256; // the mark spans ~256 of the 512 design
  const c = size / 2;
  const circle = (dx) =>
    `<circle cx="${c + dx * k}" cy="${c}" r="${75 * k}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  ${background ? `<rect width="${size}" height="${size}" fill="${background}"/>` : ""}
  <g fill="none" stroke="${fg}" stroke-width="${25 * k}">${circle(-37.5)}${circle(37.5)}</g>
</svg>`;
}

// Inside the app: @capacitor/assets resolves --assetPath against it.
const out = mkdtempSync(join(appDir, ".native-assets-"));
const png = (name, size, o) =>
  sharp(Buffer.from(svg(size, o))).png().toFile(join(out, name));

try {
  await Promise.all([
    // iOS: full-bleed square, the system rounds it.
    png("icon-only.png", 1024, { background: bg, scale: 0.5 }),
    // Android adaptive: the mark inside the 66% safe zone, over a flat colour.
    png("icon-foreground.png", 1024, { background: null, scale: 0.36 }),
    png("icon-background.png", 1024, { background: bg, scale: 0 }),
    png("splash.png", 2732, { background: bg, scale: 0.18 }),
    png("splash-dark.png", 2732, { background: darkBg, scale: 0.18 }),
  ]);
  writeFileSync(join(out, ".keep"), "");
  execFileSync(
    "npx",
    [
      "capacitor-assets",
      "generate",
      "--ios",
      "--android",
      "--assetPath",
      relative(appDir, out),
      "--iconBackgroundColor",
      bg,
      "--splashBackgroundColor",
      bg,
      "--splashBackgroundColorDark",
      darkBg,
    ],
    { cwd: appDir, stdio: "inherit" },
  );
} finally {
  rmSync(out, { recursive: true, force: true });
}
