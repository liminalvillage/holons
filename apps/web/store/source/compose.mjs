// SPDX-License-Identifier: AGPL-3.0-or-later
// Frames the raw captures (<workDir>/hi/*.png from shots.mjs) with a headline
// and a subline into the store sizes, in the dashboard's own palette (Tailwind
// gray-900 ground, indigo-600 primary, teal for value flows):
//   App Store  iPhone 6.9"  1320×2868   ← p-*
//              iPad 13"     2064×2752   ← d-*
//   Google Play phone       1080×1920   ← p-*
//   Google Play feature graphic 1024×500
//
//   node compose.mjs <workDir> <storeDir>
import fs from "fs";
import { execFileSync } from "child_process";
import { chromium } from "./pw.mjs";
import { mark } from "./logo.mjs";

const [S, OUT] = process.argv.slice(2);
const FFMPEG = process.env.FFMPEG || "/opt/homebrew/bin/ffmpeg";
const mk =
  "data:image/svg+xml;base64," +
  Buffer.from(mark({ size: 256 })).toString("base64");
const img = (f) =>
  "data:image/png;base64," + fs.readFileSync(f).toString("base64");

// [raw, headline, subline, accent, glow]
const PHONE = [
  [
    "p-tasks",
    "Every task,<br>owned.",
    "Priorities, due dates and who is on it, for the whole team.",
    "#818cf8",
    "#312e81",
  ],
  [
    "p-roles",
    "Clear roles.",
    "Who holds what in your organisation, at a glance.",
    "#a78bfa",
    "#3b1f6e",
  ],
  [
    "p-expenses",
    "Shared costs,<br>fairly split.",
    "Log an expense and everyone sees who owes whom.",
    "#34d399",
    "#064e3b",
  ],
  [
    "p-between",
    "See value move.",
    "Who gave what to whom, drawn from your own records.",
    "#2dd4bf",
    "#134e4a",
  ],
  [
    "p-balances",
    "Know where<br>you stand.",
    "Your position and every open debt in one list.",
    "#5eead4",
    "#0f3d3a",
  ],
  [
    "p-status",
    "Credit where<br>it’s due.",
    "Contributions scored by a value equation your organisation sets.",
    "#f472b6",
    "#4a1238",
  ],
  [
    "p-library",
    "Share and book<br>what you own.",
    "Tools, rooms and equipment, booked by the day.",
    "#fbbf24",
    "#4a3410",
  ],
  [
    "p-shopping",
    "One list.<br>Everyone.",
    "A shared shopping list the whole team ticks off together.",
    "#60a5fa",
    "#172554",
  ],
];
const PAD = [
  [
    "d-calendar",
    "One schedule for everyone.",
    "Day, week and month views of every meeting and event.",
    "#818cf8",
    "#312e81",
  ],
  [
    "d-tasks",
    "Every task, owned.",
    "Priorities, due dates and who is on it, for the whole team.",
    "#a78bfa",
    "#3b1f6e",
  ],
  [
    "d-expenses",
    "Shared costs, fairly split.",
    "A credit matrix shows who owes whom, in every currency.",
    "#34d399",
    "#064e3b",
  ],
  [
    "d-movement",
    "Where value comes from, and where it goes.",
    "Value Flows reads your expenses and work as one movement.",
    "#2dd4bf",
    "#134e4a",
  ],
  [
    "d-status",
    "Credit where it’s due.",
    "Contributions scored by a value equation your organisation sets.",
    "#f472b6",
    "#4a1238",
  ],
  [
    "d-roles",
    "Clear roles.",
    "Who holds what in your organisation, at a glance.",
    "#fbbf24",
    "#4a3410",
  ],
];

function page(
  W,
  H,
  shot,
  sw,
  sh,
  [, title, sub, acc, glow],
  { titleK = 1, subK = 1, devTop } = {},
) {
  const r = Math.round(sw * 0.085);
  return `<html><head><style>
 *{margin:0;box-sizing:border-box} body{width:${W}px;height:${H}px;overflow:hidden;font-family:-apple-system,"SF Pro Display","Inter",system-ui,sans-serif;
 background:radial-gradient(120% 70% at 50% 0%, ${glow} 0%, #111827 58%, #0b1120 100%);color:#fff;position:relative}
 .grid{position:absolute;inset:0;background-image:linear-gradient(rgba(255,255,255,.035) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.035) 1px,transparent 1px);background-size:${W / 12}px ${W / 12}px;mask-image:linear-gradient(#000,transparent 55%)}
 .glow{position:absolute;left:50%;top:${H * 0.64}px;width:${W * 1.1}px;height:${W * 1.1}px;transform:translate(-50%,-50%);background:radial-gradient(circle, ${acc}40 0%, transparent 60%);filter:blur(40px)}
 header{position:absolute;top:${H * 0.045}px;left:0;right:0;text-align:center;padding:0 ${W * 0.07}px}
 .brand{display:inline-flex;align-items:center;gap:${W * 0.014}px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;font-size:${W * 0.026 * subK}px;color:${acc};margin-bottom:${H * 0.014}px}
 .brand img{width:${W * 0.056 * subK}px;height:${W * 0.056 * subK}px;border-radius:22%}
 h1{font-size:${W * 0.088 * titleK}px;line-height:1.03;font-weight:800;letter-spacing:-.025em}
 p{margin-top:${H * 0.012}px;font-size:${W * 0.036 * subK}px;line-height:1.3;color:rgba(255,255,255,.76);font-weight:500}
 .dev{position:absolute;left:50%;top:${devTop}px;transform:translateX(-50%);width:${sw + 28}px;height:${sh + 28}px;padding:14px;border-radius:${r + 14}px;
 background:linear-gradient(145deg,#3b3f46,#0d0f12 40%,#2a2d33);box-shadow:0 60px 140px rgba(0,0,0,.5),0 0 0 2px rgba(255,255,255,.08) inset}
 .dev img{width:${sw}px;height:${sh}px;border-radius:${r}px;display:block}
 </style></head><body><div class="grid"></div><div class="glow"></div><header><div class="brand"><img src="${mk}">Holons</div><h1>${title}</h1><p>${sub}</p></header>
 <div class="dev"><img src="${shot}"></div></body></html>`;
}

const b = await chromium.launch();
async function render(W, H, html, out) {
  const p = await b.newPage({ viewport: { width: W, height: H } });
  await p.setContent(html);
  await p.waitForTimeout(300);
  const tmp = out.replace(/\.png$/, ".tmp.png");
  await p.screenshot({ path: tmp });
  await p.close();
  // Store screenshots must be opaque RGB.
  execFileSync(FFMPEG, [
    "-v",
    "error",
    "-y",
    "-i",
    tmp,
    "-pix_fmt",
    "rgb24",
    out,
  ]);
  fs.rmSync(tmp);
}
const n2 = (i) => String(i + 1).padStart(2, "0");
for (const d of ["iphone-6.9", "ipad-13", "play-phone"])
  fs.mkdirSync(`${OUT}/screenshots/${d}`, { recursive: true });

for (const [i, s] of PHONE.entries()) {
  {
    // App Store iPhone 6.9"
    const W = 1320,
      H = 2868,
      sw = Math.round(W * 0.74),
      sh = Math.round((sw * 956) / 440);
    await render(
      W,
      H,
      page(W, H, img(`${S}/hi/${s[0]}.png`), sw, sh, s, {
        devTop: H - sh - 28 - H * 0.02,
      }),
      `${OUT}/screenshots/iphone-6.9/${n2(i)}-${s[0].slice(2)}.png`,
    );
  }
  {
    // Google Play phone, 9:16: the device crops at the bottom edge.
    const W = 1080,
      H = 1920,
      sw = Math.round(W * 0.66),
      sh = Math.round((sw * 956) / 440);
    await render(
      W,
      H,
      page(W, H, img(`${S}/hi/${s[0]}.png`), sw, sh, s, {
        titleK: 0.95,
        subK: 0.95,
        devTop: H * 0.27,
      }),
      `${OUT}/screenshots/play-phone/${n2(i)}-${s[0].slice(2)}.png`,
    );
  }
}
for (const [i, s] of PAD.entries()) {
  const W = 2064,
    H = 2752,
    sw = Math.round(W * 0.7),
    sh = Math.round((sw * 1376) / 1032);
  await render(
    W,
    H,
    page(W, H, img(`${S}/hi/${s[0]}.png`), sw, sh, s, {
      titleK: 0.66,
      subK: 0.66,
      devTop: H - sh - 28 - H * 0.004,
    }),
    `${OUT}/screenshots/ipad-13/${n2(i)}-${s[0].slice(2)}.png`,
  );
}

// Google Play feature graphic: the mark, the name, the promise, a tablet crop.
{
  const W = 1024,
    H = 500,
    shot = img(`${S}/hi/d-movement.png`);
  await render(
    W,
    H,
    `<html><head><style>*{margin:0;box-sizing:border-box}
  body{width:${W}px;height:${H}px;overflow:hidden;font-family:-apple-system,"SF Pro Display","Inter",system-ui,sans-serif;color:#fff;
  background:radial-gradient(90% 120% at 20% 30%, #26305a 0%, #111827 60%, #0b1120 100%);position:relative}
  .l{position:absolute;left:56px;top:0;bottom:0;width:440px;display:flex;flex-direction:column;justify-content:center}
  .l img{width:92px;height:92px;border-radius:22%;box-shadow:0 18px 40px rgba(0,0,0,.4)}
  h1{font-size:64px;font-weight:800;letter-spacing:-.03em;margin-top:22px}
  p{font-size:23px;line-height:1.3;color:rgba(255,255,255,.78);margin-top:10px;font-weight:500}
  .t{position:absolute;left:520px;top:58px;width:560px;height:746px;border-radius:30px;padding:10px;background:linear-gradient(145deg,#3b3f46,#0d0f12 40%,#2a2d33);box-shadow:0 40px 90px rgba(0,0,0,.55);transform:rotate(-4deg)}
  .t img{width:540px;height:726px;border-radius:22px;object-fit:cover;object-position:top}
  .glow{position:absolute;left:700px;top:250px;width:700px;height:700px;transform:translate(-50%,-50%);background:radial-gradient(circle,#2dd4bf33,transparent 60%)}
  </style></head><body><div class="glow"></div><div class="t"><img src="${shot}"></div>
  <div class="l"><img src="${mk}"><h1>Holons</h1><p>Tasks, schedules, roles and shared money for teams that run themselves.</p></div></body></html>`,
    `${OUT}/screenshots/play-feature-1024x500.png`,
  );
}
await b.close();
console.log("composed");
