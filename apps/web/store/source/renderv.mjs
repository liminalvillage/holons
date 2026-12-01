// SPDX-License-Identifier: AGPL-3.0-or-later
// Renders a timeline page (comp.html, preview.html, preview-ipad.html) frame by
// frame at 30 fps: the page exposes window.TOTAL and window.render(t).
// The page is copied next to the clips (<workDir>/v/) with the mark and the
// clip frame counts (window.N), so its relative paths resolve.
//
//   node renderv.mjs <page.html> <workDir> <outFramesDir> <W> <H>
import fs from "fs";
import path from "path";
import { chromium } from "./pw.mjs";
import { mark } from "./logo.mjs";
const [html, S, outDir, W, H] = process.argv.slice(2);
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(`${S}/v`, { recursive: true });
fs.writeFileSync(`${S}/v/mark.svg`, mark({ size: 1024, bg: false }));
fs.writeFileSync(`${S}/v/icon.svg`, mark({ size: 1024 }));
const N = Object.fromEntries(
  fs
    .readdirSync(`${S}/clips/fr`)
    .map((c) => [c, fs.readdirSync(`${S}/clips/fr/${c}`).length]),
);
const page = path.join(S, "v", path.basename(html));
fs.writeFileSync(
  page,
  fs
    .readFileSync(html, "utf8")
    .replace(
      "<script>",
      `<script>window.N=${JSON.stringify(N)};</script><script>`,
    ),
);
const b = await chromium.launch({ args: ["--allow-file-access-from-files"] });
const p = await b.newPage({ viewport: { width: +W, height: +H } });
await p.goto("file://" + page);
await p.waitForTimeout(500);
const total = await p.evaluate(() => window.TOTAL);
const n = Math.round(total * 30);
for (let i = 0; i < n; i++) {
  await p.evaluate((t) => window.render(t), i / 30);
  await p.screenshot({
    path: `${outDir}/${String(i).padStart(5, "0")}.jpg`,
    type: "jpeg",
    quality: 94,
  });
  if (i % 150 === 0) console.log(i, "/", n);
}
await b.close();
console.log("done", n);
