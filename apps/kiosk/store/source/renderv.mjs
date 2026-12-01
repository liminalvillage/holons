// SPDX-License-Identifier: AGPL-3.0-or-later
// Renders a composition page frame by frame at 30 fps:
//   node renderv.mjs <page.html?query> <outDir> <W> <H>
// The page defines window.TOTAL (seconds) and window.render(t).
import fs from "fs";
import { launch } from "./kiosk.mjs";

const [url, outDir, W, H] = process.argv.slice(2);
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
const b = await launch(["--allow-file-access-from-files"]);
const p = await b.newPage({ viewport: { width: +W, height: +H } });
await p.goto(url.startsWith("file:") ? url : "file://" + url);
await p.waitForTimeout(600);
const total = await p.evaluate(() => window.TOTAL);
const N = Math.round(total * 30);
for (let i = 0; i < N; i++) {
  await p.evaluate((t) => window.render(t), i / 30);
  await p.screenshot({
    path: `${outDir}/${String(i).padStart(5, "0")}.jpg`,
    type: "jpeg",
    quality: 94,
  });
  if (i % 150 === 0) console.log(i, "/", N);
}
await b.close();
console.log("done", N);
