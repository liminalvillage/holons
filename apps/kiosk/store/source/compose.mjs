// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Frames the raw captures (shots.mjs) with a headline into the store sizes,
// in the kiosk's own look: warm paper, teal ink, a post-it colour per screen.
//
//   node compose.mjs <dir>    reads <dir>/hi/*.png, writes <dir>/store/…
//     iphone-6.9/  1320×2868   App Store, iPhone 6.9"
//     ipad-13/     2064×2752   App Store, iPad 13"
//     play-phone/  1080×1920   Google Play phone
//     play-feature-graphic-1024x500.png
import fs from "fs";
import { launch } from "./kiosk.mjs";
import { mark } from "./logo.mjs";

const S = process.argv[2];
const mk =
  "data:image/svg+xml;base64," +
  Buffer.from(mark({ size: 256 })).toString("base64");
const img = (f) =>
  "data:image/png;base64," + fs.readFileSync(f).toString("base64");

// Post-it palette from app.css (--note-*), deepened a little for a backdrop.
const NOTE = {
  sun: "#ffe79a",
  mint: "#c4e8cd",
  sky: "#c2e3f0",
  coral: "#ffc7b8",
  lav: "#ddd2f1",
  lime: "#e6efa7",
};

// [raw, headline, subline, note]
export const PHONE = [
  [
    "p-tasks",
    "Your hub’s<br>to-do wall.",
    "Every task is a sticky note. Join in, appreciate, mark it done.",
    "sun",
  ],
  [
    "p-calendar",
    "Everything<br>that’s on.",
    "Dinners, workdays and assemblies in one shared calendar.",
    "sky",
  ],
  [
    "p-choose",
    "Swipe to pick<br>your part.",
    "Your own deck of what needs doing: I’m in, appreciate or skip.",
    "coral",
  ],
  [
    "p-offers",
    "Needs and offers,<br>shared.",
    "Ask for what you need, offer what you have, across linked hubs.",
    "mint",
  ],
  [
    "p-library",
    "Borrow,<br>don’t buy.",
    "A library of things: what’s in, and who has what out.",
    "lav",
  ],
  [
    "p-stock",
    "Know what’s<br>on the shelf.",
    "Pantry and workshop stock, with low items flagged to restock.",
    "lime",
  ],
  [
    "p-balances",
    "Who owes whom,<br>at a glance.",
    "Shared costs and hours as mutual credit. Mark a debt paid.",
    "sun",
  ],
  [
    "p-roles",
    "Who holds<br>which role.",
    "Stewards, hosts and librarians, visible to everyone.",
    "coral",
  ],
];
export const PAD = [
  [
    "d-tasks",
    "Your hub’s to-do wall.",
    "Every task is a sticky note. Join in, appreciate, mark it done.",
    "sun",
  ],
  [
    "d-calendar",
    "Everything that’s on.",
    "Dinners, workdays and assemblies in one shared calendar.",
    "sky",
  ],
  [
    "d-offers",
    "Needs and offers, shared.",
    "Ask for what you need, offer what you have, across linked hubs.",
    "mint",
  ],
  [
    "d-flows",
    "See where value flows.",
    "Money and hours given to the hub, and by whom, in one picture.",
    "lav",
  ],
];
const PLAY = [
  "p-tasks",
  "p-calendar",
  "p-choose",
  "p-offers",
  "p-library",
  "p-balances",
];

function page({
  W,
  H,
  shot,
  rawW,
  rawH,
  devW,
  title,
  sub,
  note,
  head,
  h1,
  p1,
}) {
  const sw = Math.round(devW),
    sh = Math.round((sw * rawH) / rawW);
  const r = Math.round(sw * 0.085),
    bez = Math.round(sw * 0.02);
  const bg = NOTE[note];
  return `<html><head><style>
  *{margin:0;box-sizing:border-box}
  body{width:${W}px;height:${H}px;overflow:hidden;position:relative;color:#20302f;
    font-family:ui-rounded,"SF Pro Rounded",-apple-system,system-ui,sans-serif;
    background:linear-gradient(180deg,#f7f4ec 0%,#f7f4ec 38%,${bg} 100%)}
  .blob{position:absolute;border-radius:50%;filter:blur(${W * 0.04}px);opacity:.75}
  header{position:absolute;top:${H * head}px;left:0;right:0;text-align:center;padding:0 ${W * 0.07}px}
  .brand{display:inline-flex;align-items:center;gap:${W * 0.014}px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;font-size:${W * 0.026 * p1}px;color:#0a4f4a;margin-bottom:${H * 0.014}px}
  .brand img{width:${W * 0.055 * p1}px;height:${W * 0.055 * p1}px;border-radius:24%}
  h1{font-size:${W * 0.088 * h1}px;line-height:1.04;font-weight:800;letter-spacing:-.02em}
  p{margin:${H * 0.012}px auto 0;max-width:${W * 0.8}px;font-size:${W * 0.036 * p1}px;line-height:1.32;color:#4d5e5c;font-weight:600}
  .dev{position:absolute;left:50%;transform:translateX(-50%);top:var(--top);width:${sw + 2 * bez}px;height:${sh + 2 * bez}px;padding:${bez}px;border-radius:${r + bez}px;
    background:linear-gradient(145deg,#3b4442,#0f1413 40%,#2c3331);box-shadow:0 ${W * 0.03}px ${W * 0.08}px rgba(28,48,46,.28),0 0 0 2px rgba(255,255,255,.08) inset}
  .dev img{width:${sw}px;height:${sh}px;border-radius:${r}px;display:block}
  </style></head><body>
  <div class="blob" style="left:${-W * 0.2}px;top:${H * 0.45}px;width:${W * 0.7}px;height:${W * 0.7}px;background:${bg}"></div>
  <div class="blob" style="right:${-W * 0.25}px;top:${H * 0.62}px;width:${W * 0.8}px;height:${W * 0.8}px;background:#9fd3cd"></div>
  <header><div class="brand"><img src="${mk}">Hubs Network</div><h1>${title}</h1><p>${sub}</p></header>
  <div class="dev"><img src="${shot}"></div>
  <script>
    const h=document.querySelector('header'); const d=document.querySelector('.dev');
    d.style.setProperty('--top', (h.offsetTop+h.offsetHeight+${H * 0.03})+'px');
  </script></body></html>`;
}

const b = await launch();
async function render(W, H, html, out) {
  fs.mkdirSync(out.replace(/\/[^/]+$/, ""), { recursive: true });
  const p = await b.newPage({ viewport: { width: W, height: H } });
  await p.setContent(html);
  await p.waitForTimeout(300);
  await p.screenshot({ path: out });
  await p.close();
}
const n2 = (i) => String(i + 1).padStart(2, "0");

for (const [i, [f, title, sub, note]] of PHONE.entries()) {
  const W = 1320,
    H = 2868;
  await render(
    W,
    H,
    page({
      W,
      H,
      shot: img(`${S}/hi/${f}.png`),
      rawW: 440,
      rawH: 956,
      devW: W * 0.78,
      title,
      sub,
      note,
      head: 0.04,
      h1: 1,
      p1: 1,
    }),
    `${S}/store/iphone-6.9/${n2(i)}-${f.slice(2)}.png`,
  );
}
for (const [i, [f, title, sub, note]] of PAD.entries()) {
  const W = 2064,
    H = 2752;
  await render(
    W,
    H,
    page({
      W,
      H,
      shot: img(`${S}/hi/${f}.png`),
      rawW: 1032,
      rawH: 1376,
      devW: W * 0.8,
      title,
      sub,
      note,
      head: 0.04,
      h1: 0.66,
      p1: 0.62,
    }),
    `${S}/store/ipad-13/${n2(i)}-${f.slice(2)}.png`,
  );
}
for (const [i, f] of PLAY.entries()) {
  const [, title, sub, note] = PHONE.find((x) => x[0] === f);
  const W = 1080,
    H = 1920;
  await render(
    W,
    H,
    page({
      W,
      H,
      shot: img(`${S}/hi/${f}.png`),
      rawW: 440,
      rawH: 956,
      devW: W * 0.66,
      title,
      sub,
      note,
      head: 0.035,
      h1: 0.92,
      p1: 0.95,
    }),
    `${S}/store/play-phone/${n2(i)}-${f.slice(2)}.png`,
  );
}

// Play feature graphic: the mark and the promise on paper, two phones.
{
  const W = 1024,
    H = 500;
  const shot = (f) => img(`${S}/hi/${f}.png`);
  const phone = (f, x, y, rot, w) =>
    `<div style="position:absolute;left:${x}px;top:${y}px;width:${w + 12}px;padding:6px;border-radius:${w * 0.11}px;background:#141a19;transform:rotate(${rot}deg);box-shadow:0 24px 50px rgba(28,48,46,.3)"><img src="${shot(f)}" style="width:${w}px;display:block;border-radius:${w * 0.1}px"></div>`;
  const html = `<html><body style="margin:0;width:${W}px;height:${H}px;overflow:hidden;position:relative;font-family:ui-rounded,'SF Pro Rounded',-apple-system,system-ui,sans-serif;color:#20302f;background:linear-gradient(120deg,#f7f4ec 0%,#f7f4ec 45%,#ffe79a 100%)">
  <div style="position:absolute;right:-80px;bottom:-160px;width:520px;height:520px;border-radius:50%;background:#9fd3cd;filter:blur(40px);opacity:.7"></div>
  <div style="position:absolute;left:64px;top:118px;width:470px">
    <div style="display:flex;align-items:center;gap:18px"><img src="${mk}" style="width:76px;height:76px;border-radius:22%"><div style="font-size:50px;font-weight:800;letter-spacing:-.02em">Hubs Network</div></div>
    <div style="margin-top:22px;font-size:30px;line-height:1.2;font-weight:700;color:#0a4f4a">Your community, organised together.</div>
    <div style="margin-top:14px;font-size:19px;line-height:1.4;color:#4d5e5c;font-weight:600">Tasks, calendar, needs &amp; offers, a library of things and shared costs, for every hub.</div>
  </div>
  ${phone("p-calendar", 600, 60, -6, 190)}${phone("p-tasks", 790, 30, 5, 190)}
  </body></html>`;
  await render(W, H, html, `${S}/store/play-feature-graphic-1024x500.png`);
}
await b.close();
console.log("composed");
