// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Captures the raw store screens from the running kiosk dev server on the
// fictional demo hub (see kiosk.mjs / demo.js — no relay is ever reached):
// iPhone 6.9" at 440×956 @3x and iPad 13" at 1032×1376 @2x, warm-paper
// (light) palette. compose.mjs then frames them with the headlines.
//
//   node shots.mjs <outDir> [name…]     writes <outDir>/hi/{p,d}-*.png
import fs from "fs";
import { launch, openBoard } from "./kiosk.mjs";

const S = process.argv[2];
const only = process.argv.slice(3);
if (!S) throw new Error("usage: node shots.mjs <outDir> [name…]");
fs.mkdirSync(`${S}/hi`, { recursive: true });

const wheel = (dy) => async (p, W, H) => {
  await p.mouse.move(W / 2, H * 0.6);
  await p.mouse.wheel(0, dy);
  await p.waitForTimeout(900);
};
const click = (text) => async (p) => {
  await p.getByText(text, { exact: false }).first().click();
  await p.waitForTimeout(1600);
};

// name, tab, localStorage, action
const phone = [
  ["p-tasks", "tasks", { kiosk_task_view: "cards" }],
  ["p-calendar", "calendar", { kiosk_cal_view: "week" }],
  ["p-choose", "tasks", { kiosk_task_view: "cards" }, click("Choose")],
  ["p-offers", "offers", { kiosk_offers_view: "supply" }],
  ["p-library", "library", { kiosk_library_view: "cards" }, wheel(700)],
  ["p-stock", "stock", { kiosk_stock_view: "shelf" }],
  [
    "p-balances",
    "flows",
    { kiosk_flows_view: "balances", kiosk_flows_unit: "eur" },
  ],
  ["p-roles", "roles", { kiosk_roles_view: "cards" }],
  [
    "p-detail",
    "tasks",
    { kiosk_task_view: "cards" },
    click("Fix the greenhouse door"),
  ],
];
const pad = [
  ["d-tasks", "tasks", { kiosk_task_view: "cards" }],
  ["d-calendar", "calendar", { kiosk_cal_view: "week" }],
  ["d-flows", "flows", { kiosk_flows_view: "graph", kiosk_flows_unit: "all" }],
  ["d-offers", "offers", { kiosk_offers_view: "supply" }],
  ["d-graph", "tasks", { kiosk_task_view: "graph" }],
];

const b = await launch();
async function cap([name, tab, ls, act], W, H, dpr) {
  if (only.length && !only.includes(name)) return;
  const { ctx, page } = await openBoard(b, { tab, W, H, dpr, ls });
  if (act) await act(page, W, H);
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${S}/hi/${name}.png` });
  await ctx.close();
  console.log(name);
}
const batch = async (list, ...dims) => {
  for (let i = 0; i < list.length; i += 3)
    await Promise.all(list.slice(i, i + 3).map((s) => cap(s, ...dims)));
};
await batch(phone, 440, 956, 3);
await batch(pad, 1032, 1376, 2);
await b.close();
