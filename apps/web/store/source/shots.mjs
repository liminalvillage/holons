// SPDX-License-Identifier: AGPL-3.0-or-later
// Captures the raw store screens from the staged local stack (stage.mjs):
// iPhone 6.9" at 440×956 @3x and iPad 13" at 1032×1376 @2x, dark skin.
// One page load per device (the signer connect is rate-limited per hour);
// every screen after the first is reached by client-side navigation.
// compose.mjs then frames them with the headlines.
//
//   node shots.mjs <workDir> [phone|pad]     writes <workDir>/hi/{p,d}-*.png
import fs from "fs";
import { chromium, localContext, nav, BASE } from "./pw.mjs";

const W = process.argv[2],
  only = process.argv[3];
fs.mkdirSync(`${W}/hi`, { recursive: true });
const ORG = fs.readFileSync(`${W}/org.txt`, "utf8").trim();

// [name, route, actions]. An action is a click selector, a number (scrollY),
// or a function run in the page.
const PHONE = [
  ["p-tasks", "tasks", []],
  ["p-roles", "roles", ['button[aria-label="List"], button[title="List"]']],
  ["p-expenses", "expenses", []],
  ["p-between", "flows", ['button:has-text("Between people")', 120]],
  ["p-balances", "flows", ['button:has-text("Balances")', 120]],
  ["p-status", "status", [0]],
  ["p-library", "library", []],
  ["p-shopping", "shopping", []],
];
const PAD = [
  ["d-tasks", "tasks", []],
  ["d-movement", "flows", ['button:has-text("Movement")']],
  ["d-expenses", "expenses", []],
  ["d-roles", "roles", []],
  ["d-calendar", "calendar", ['button[role=tab]:has-text("Week")']],
  ["d-between", "flows", ['button:has-text("Between people")']],
  ["d-status", "status", []],
  ["d-library", "library", []],
];

// The floating feedback button sits over content in a still: hidden for the shots.
const CSS = `button[aria-label*="eedback" i], .feedback-button { display: none !important; }`;

async function run(list, vw, vh, dpr) {
  const b = await chromium.launch();
  const ctx = await localContext(b, {
    viewport: { width: vw, height: vh },
    deviceScaleFactor: dpr,
    isMobile: vw < 700,
    hasTouch: true,
    storageState: `${W}/state.json`,
  });
  const p = await ctx.newPage();
  await p.goto(`${BASE}/${ORG}/tasks`, { waitUntil: "domcontentloaded" });
  await p.waitForTimeout(8000);
  for (const [name, route, actions] of list) {
    await nav(p, `/${ORG}/${route}`, 6000);
    await p.addStyleTag({ content: CSS }).catch(() => {});
    for (const a of actions) {
      if (typeof a === "number")
        await p.evaluate((y) => {
          window.scrollTo(0, y);
          document.querySelector("main")?.scrollTo?.(0, y);
        }, a);
      else
        await p
          .click(a, { timeout: 4000 })
          .catch(() => console.log("  (no", a + ")"));
      await p.waitForTimeout(1800);
    }
    await p.waitForTimeout(1200);
    await p.screenshot({ path: `${W}/hi/${name}.png` });
    console.log(name);
  }
  await b.close();
}
if (!only || only === "phone") await run(PHONE, 440, 956, 3);
if (!only || only === "pad") await run(PAD, 1032, 1376, 2);
