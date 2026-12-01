// SPDX-License-Identifier: AGPL-3.0-or-later
// Records the video clips from the staged local stack (stage.mjs) with CDP
// screencast: a 443×960 phone at 2x for the promo and the App Store preview,
// and a 1032×1376 iPad at 2x for the iPad preview. One page load per device
// (the signer connect is rate-limited); each clip is reached by client-side
// navigation, then filmed. Each clip becomes a folder of JPEG frames plus an
// ffmpeg concat list with their real durations, resampled to 30 fps into
// <workDir>/clips/fr/<clip>/%05d.jpg for comp.html.
//
//   node rec.mjs <workDir> [phone|pad] [onlyClip]
import fs from "fs";
import { execFileSync } from "child_process";
import { chromium, localContext, nav, BASE } from "./pw.mjs";

const [S, which, only] = process.argv.slice(2);
const FFMPEG = process.env.FFMPEG || "/opt/homebrew/bin/ffmpeg";
const ORG = fs.readFileSync(`${S}/org.txt`, "utf8").trim();
const CSS = `.feedback-button { display: none !important; } * { scrollbar-width: none !important; } ::-webkit-scrollbar { display: none !important; }`;

const ease = (e) => (e < 0.5 ? 2 * e * e : 1 - Math.pow(-2 * e + 2, 2) / 2);

/** Smoothly scrolls the page's main scroller to y over ms (eased, rAF-driven in the page). */
const glide = (p, y, ms) =>
  p.evaluate(
    ([y, ms]) =>
      new Promise((done) => {
        const els = [
          document.scrollingElement,
          ...document.querySelectorAll("*"),
        ].filter(
          (e) =>
            e &&
            e.scrollHeight - e.clientHeight > 40 &&
            (e === document.scrollingElement ||
              /(auto|scroll)/.test(getComputedStyle(e).overflowY)),
        );
        const el =
          els.sort(
            (a, b) =>
              b.scrollHeight -
              b.clientHeight -
              (a.scrollHeight - a.clientHeight),
          )[0] || document.scrollingElement;
        const y0 = el.scrollTop,
          t0 = performance.now();
        const e = (x) =>
          x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
        const f = (t) => {
          const k = Math.min(1, (t - t0) / ms);
          el.scrollTop = y0 + (y - y0) * e(k);
          k < 1 ? requestAnimationFrame(f) : done();
        };
        requestAnimationFrame(f);
      }),
    [y, ms],
  );

async function film(
  ctx,
  p,
  name,
  route,
  fn,
  { settle = 1500, scale = 2, W, H } = {},
) {
  if (only && only !== name) return;
  const dir = `${S}/clips/${name}`;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  await nav(p, `/${ORG}/${route}`, 5000);
  await p.addStyleTag({ content: CSS }).catch(() => {});
  await p.evaluate(() => {
    document.scrollingElement.scrollTop = 0;
  });
  await p.waitForTimeout(settle);
  const cdp = await ctx.newCDPSession(p);
  const frames = [];
  cdp.on("Page.screencastFrame", async (f) => {
    frames.push({ ts: f.metadata.timestamp, data: f.data });
    cdp
      .send("Page.screencastFrameAck", { sessionId: f.sessionId })
      .catch(() => {});
  });
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 92,
    maxWidth: W * scale,
    maxHeight: H * scale,
    everyNthFrame: 1,
  });
  const t0 = Date.now();
  await fn(p, cdp);
  await cdp.send("Page.stopScreencast");
  await cdp.detach();
  let list = "";
  frames.forEach((f, i) => {
    const fn = `f${String(i).padStart(5, "0")}.jpg`;
    fs.writeFileSync(`${dir}/${fn}`, Buffer.from(f.data, "base64"));
    const d = i < frames.length - 1 ? frames[i + 1].ts - f.ts : 1 / 30;
    list += `file '${fn}'\nduration ${Math.max(d, 0.001).toFixed(4)}\n`;
  });
  list += `file 'f${String(frames.length - 1).padStart(5, "0")}.jpg'\n`;
  fs.writeFileSync(`${dir}/list.txt`, list);
  // Resample to a constant 30 fps for frame-exact composition.
  const fr = `${S}/clips/fr/${name}`;
  fs.rmSync(fr, { recursive: true, force: true });
  fs.mkdirSync(fr, { recursive: true });
  execFileSync(FFMPEG, [
    "-v",
    "error",
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    `${dir}/list.txt`,
    "-vf",
    `fps=30,scale=${W * scale}:${H * scale}`,
    "-q:v",
    "2",
    `${fr}/%05d.jpg`,
  ]);
  console.log(
    name,
    frames.length,
    "frames →",
    fs.readdirSync(fr).length,
    "@30fps",
    ((Date.now() - t0) / 1000).toFixed(1) + "s",
  );
}

async function device(W, H, clips) {
  const b = await chromium.launch({ args: ["--force-device-scale-factor=2"] });
  const ctx = await localContext(b, {
    viewport: { width: W, height: H },
    deviceScaleFactor: 2,
    isMobile: W < 700,
    hasTouch: true,
    storageState: `${S}/state.json`,
  });
  const p = await ctx.newPage();
  await p.goto(`${BASE}/${ORG}/tasks`, { waitUntil: "domcontentloaded" });
  await p.waitForTimeout(8000);
  for (const [name, route, fn, o] of clips)
    await film(ctx, p, name, route, fn, { W, H, ...o });
  await b.close();
}
const click = async (p, sel, wait = 1400) => {
  await p
    .click(sel, { timeout: 4000 })
    .catch(() => console.log("  (no", sel + ")"));
  await p.waitForTimeout(wait);
};

if (!which || which === "phone")
  await device(443, 960, [
    [
      "P-tasks",
      "tasks",
      async (p) => {
        await p.waitForTimeout(900);
        await glide(p, 700, 3200);
        await p.waitForTimeout(500);
        await glide(p, 0, 1800);
        await p.waitForTimeout(400);
      },
    ],
    [
      "P-expenses",
      "expenses",
      async (p) => {
        await p.waitForTimeout(900);
        await glide(p, 330, 2200);
        await p.waitForTimeout(1200);
        await glide(p, 900, 2200);
        await p.waitForTimeout(400);
      },
    ],
    [
      "P-flows",
      "flows",
      async (p) => {
        await click(p, 'button:has-text("Movement")', 1300);
        await click(p, 'button:has-text("Between people")', 2000);
        await click(p, 'button:has-text("Balances")', 2200);
      },
    ],
    [
      "P-status",
      "status",
      async (p) => {
        await p.waitForTimeout(900);
        await glide(p, 180, 1500);
        await p.waitForTimeout(1500);
        await glide(p, 980, 2600);
        await p.waitForTimeout(600);
      },
    ],
    [
      "P-roles",
      "roles",
      async (p) => {
        await p.waitForTimeout(600);
        await glide(p, 300, 1800);
        await p.waitForTimeout(300);
      },
      { settle: 2000 },
    ],
    [
      "P-library",
      "library",
      async (p) => {
        await p.waitForTimeout(600);
        await glide(p, 260, 1800);
        await p.waitForTimeout(300);
      },
    ],
    [
      "P-shopping",
      "shopping",
      async (p) => {
        await p.waitForTimeout(700);
        await p
          .locator("input[type=checkbox]")
          .nth(1)
          .click({ timeout: 3000, force: true })
          .catch(() => {});
        await p.waitForTimeout(800);
        await p
          .locator("input[type=checkbox]")
          .nth(3)
          .click({ timeout: 3000, force: true })
          .catch(() => {});
        await p.waitForTimeout(900);
      },
    ],
  ]);
if (!which || which === "pad")
  await device(1032, 1376, [
    [
      "D-calendar",
      "calendar",
      async (p) => {
        await p.waitForTimeout(600);
        await click(p, 'button[role=tab]:has-text("Week")', 1500);
        await click(p, 'button[role=tab]:has-text("Month")', 1800);
        await click(p, 'button[role=tab]:has-text("Week")', 1600);
      },
    ],
    [
      "D-tasks",
      "tasks",
      async (p) => {
        await p.waitForTimeout(900);
        await glide(p, 600, 3000);
        await p.waitForTimeout(400);
        await glide(p, 0, 1500);
      },
    ],
    [
      "D-expenses",
      "expenses",
      async (p) => {
        await p.waitForTimeout(900);
        await glide(p, 500, 3000);
        await p.waitForTimeout(1200);
      },
    ],
    [
      "D-flows",
      "flows",
      async (p) => {
        await click(p, 'button:has-text("Movement")', 1800);
        await click(p, 'button:has-text("Between people")', 2200);
        await click(p, 'button:has-text("Balances")', 1800);
      },
    ],
    [
      "D-status",
      "status",
      async (p) => {
        await p.waitForTimeout(1200);
        await glide(p, 700, 3000);
        await p.waitForTimeout(900);
      },
    ],
  ]);
