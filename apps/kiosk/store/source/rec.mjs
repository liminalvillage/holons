// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Records the promo's phone clips from the kiosk dev server on the demo hub
// (see kiosk.mjs: no relay is reachable, every record is fictional) with a
// CDP screencast: a 443×960 phone at 2x. Each clip is a folder of JPEG
// frames plus an ffmpeg concat list with their real durations.
//
//   node rec.mjs <outDir> [onlyClip]
import fs from "fs";
import { launch, openBoard } from "./kiosk.mjs";

const S = process.argv[2],
  only = process.argv[3];
const W = 443,
  H = 960;
const b = await launch(["--force-device-scale-factor=2"]);

async function clip(name, tab, ls, fn, { settle = 600 } = {}) {
  if (only && only !== name) return;
  const dir = `${S}/clips/${name}`;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const { ctx, page: p } = await openBoard(b, { tab, ls, W, H, dpr: 2 });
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
    maxWidth: W * 2,
    maxHeight: H * 2,
    everyNthFrame: 1,
  });
  const t0 = Date.now();
  await fn(p, cdp);
  const tEnd = Date.now() / 1000;
  await cdp.send("Page.stopScreencast");
  let list = "";
  frames.forEach((f, i) => {
    const fn = `f${String(i).padStart(5, "0")}.jpg`;
    fs.writeFileSync(`${dir}/${fn}`, Buffer.from(f.data, "base64"));
    const d = i < frames.length - 1 ? frames[i + 1].ts - f.ts : 1 / 30;
    list += `file '${fn}'\nduration ${Math.max(d, 0.001).toFixed(4)}\n`;
  });
  // A screencast only sends a frame when something changed: the last one
  // stays on screen until the recording stopped.
  list = list.replace(
    /duration [\d.]+\n$/,
    `duration ${Math.max(tEnd - frames[frames.length - 1].ts, 0.034).toFixed(4)}\n`,
  );
  list += `file 'f${String(frames.length - 1).padStart(5, "0")}.jpg'\n`;
  fs.writeFileSync(`${dir}/list.txt`, list);
  console.log(
    name,
    frames.length,
    "frames",
    ((Date.now() - t0) / 1000).toFixed(1) + "s",
  );
  await ctx.close();
}

const ease = (e) => (e < 0.5 ? 2 * e * e : 1 - Math.pow(-2 * e + 2, 2) / 2);
const touch = (cdp, type, pts) =>
  cdp.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: type === "touchEnd" ? [] : pts,
  });
/** A finger scroll: drag from y0 to y1 over `ms`. */
async function swipeY(p, cdp, y0, y1, ms = 700, x = W / 2) {
  const steps = Math.round(ms / 16);
  await touch(cdp, "touchStart", [{ x, y: y0, id: 1 }]);
  for (let i = 1; i <= steps; i++) {
    await touch(cdp, "touchMove", [
      { x, y: y0 + (y1 - y0) * ease(i / steps), id: 1 },
    ]);
    await p.waitForTimeout(16);
  }
  await touch(cdp, "touchEnd");
}
async function tapText(p, text) {
  const box = await p.getByText(text, { exact: false }).first().boundingBox();
  await p.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

// T: the wall — it settles, a finger scrolls, a card comes forward.
await clip("T-wall", "tasks", { kiosk_task_view: "cards" }, async (p, cdp) => {
  await p.waitForTimeout(900);
  await swipeY(p, cdp, 760, 420, 800);
  await p.waitForTimeout(500);
  await swipeY(p, cdp, 380, 760, 700);
  await p.waitForTimeout(500);
  await tapText(p, "Fix the greenhouse door");
  await p.waitForTimeout(2600);
});

// C: the week — today and the now line, then next week and back.
await clip("C-week", "calendar", { kiosk_cal_view: "week" }, async (p) => {
  await p.waitForTimeout(1200);
  // The layout pill: week, then the whole month.
  await p.locator('button[aria-label^="Calendar view"]').first().tap();
  await p.waitForTimeout(2200);
});

// D: the personal deck — I'm in (drag right), appreciate (up), skip (left).
await clip("D-deck", "tasks", { kiosk_task_view: "cards" }, async (p) => {
  await tapText(p, "Choose");
  await p.waitForTimeout(1400);
  const card = await p.locator(".hit").first().boundingBox();
  const cx = card.x + card.width / 2,
    cy = card.y + card.height / 2;
  await p.mouse.move(cx, cy);
  await p.mouse.down();
  for (let i = 1; i <= 24; i++) {
    await p.mouse.move(cx + 260 * ease(i / 24), cy + 20 * ease(i / 24));
    await p.waitForTimeout(16);
  }
  await p.mouse.up();
  await p.waitForTimeout(1100);
  await p.keyboard.press("ArrowUp");
  await p.waitForTimeout(1100);
  await p.keyboard.press("ArrowLeft");
  await p.waitForTimeout(1300);
});

// O: needs & offers — the supply, scrolled.
await clip(
  "O-offers",
  "offers",
  { kiosk_offers_view: "supply" },
  async (p, cdp) => {
    await p.waitForTimeout(700);
    await swipeY(p, cdp, 760, 360, 1100);
    await p.waitForTimeout(1300);
  },
);

// L: the library of things, scrolled to who has what out.
await clip(
  "L-library",
  "library",
  { kiosk_library_view: "cards" },
  async (p, cdp) => {
    await p.waitForTimeout(600);
    await swipeY(p, cdp, 800, 300, 1200);
    await p.waitForTimeout(1300);
  },
);

// S: the shelf — a member logs two more kilos of lentils.
await clip("S-stock", "stock", { kiosk_stock_view: "shelf" }, async (p) => {
  await p.waitForTimeout(700);
  const plus = p.locator('button[aria-label="One more Lentils"]').first();
  for (let i = 0; i < 3; i++) {
    const bb = await plus.boundingBox();
    await p.touchscreen.tap(bb.x + bb.width / 2, bb.y + bb.height / 2);
    await p.waitForTimeout(600);
  }
  await p.waitForTimeout(1400);
});

// B: everyone's balances.
await clip(
  "B-balances",
  "flows",
  { kiosk_flows_view: "balances", kiosk_flows_unit: "eur" },
  async (p, cdp) => {
    await p.waitForTimeout(700);
    await swipeY(p, cdp, 800, 480, 1000);
    await p.waitForTimeout(1500);
  },
);

await b.close();
