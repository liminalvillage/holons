// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Shared harness for the store captures: a headless browser that can reach
// NOTHING but localhost (every other hostname resolves to NOTFOUND, so no
// relay, no CDN, no Telegram), pointed at a kiosk dev server started with
// dead relays and a scratch namespace (see ../README.md). The demo hub is
// written into the page's own local store by demo.js and the page reloaded,
// so the board paints from that store exactly as it would from a warm cache.
import { createRequire } from "module";
import { PEOPLE } from "./demo.js";

/** playwright-core from this tree, else from $PW_DIR (a scratch install). */
export async function playwright() {
  try {
    return await import("playwright-core");
  } catch {
    const dir = process.env.PW_DIR;
    if (!dir)
      throw new Error(
        "playwright-core not found: npm i playwright-core in a scratch dir and set PW_DIR=<that dir>",
      );
    return createRequire(dir.replace(/\/?$/, "/"))("playwright-core");
  }
}

export const BASE = process.env.KIOSK_URL || "http://localhost:5283";
export const APP = "HubsStoreDemo";
export const HUB = "-1009990001234";
/** Core's compiled modules as the dev server serves them (the app's own instances). */
const CORE =
  "/@fs" + new URL("../../../../packages/core/dist/", import.meta.url).pathname;

export async function launch(extraArgs = []) {
  const { chromium } = await playwright();
  return chromium.launch({
    args: [
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost",
      ...extraArgs,
    ],
  });
}

/** Avatars: a soft initials disc per fictional person, never a network fetch. */
const HUES = [12, 32, 150, 190, 210, 265, 330, 95, 45, 175, 230, 300];
function avatarSvg(id) {
  const n = Number(String(id).replace(/\D/g, "").slice(-2)) || 0;
  const p = PEOPLE.find(([pid]) => pid === String(id));
  const ini = p ? p[1][0] + p[2][0] : "•";
  const h = HUES[n % HUES.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h},62%,72%)"/><stop offset="1" stop-color="hsl(${h + 25},55%,52%)"/></linearGradient></defs><rect width="128" height="128" fill="url(#g)"/><text x="64" y="80" font-family="-apple-system,system-ui,sans-serif" font-size="50" font-weight="700" fill="#fff" text-anchor="middle">${ini}</text></svg>`;
}

/**
 * A fresh context on a seeded demo hub. `tab` is the board tab to land on.
 * Options: theme ('light'|'dark'), user (log the demo member in), local
 * storage overrides (`ls`), viewport size and scale.
 */
export const NOW = process.env.DEMO_NOW || "2026-12-02T10:40:00";

export async function openBoard(
  browser,
  {
    tab = "tasks",
    W = 440,
    H = 956,
    dpr = 3,
    theme = "light",
    user = true,
    ls = {},
    path,
    now = NOW,
  } = {},
) {
  const ctx = await browser.newContext({
    viewport: { width: W, height: H },
    deviceScaleFactor: dpr,
    isMobile: W < 700,
    hasTouch: true,
  });
  // One fixed morning for every capture, so the calendar's "now" line and
  // the relative dates read the same on every run.
  // (A shifted Date, not Playwright's clock: that one also fakes the
  // performance timeline the module lookup below reads.)
  if (now)
    await ctx.addInitScript((target) => {
      const Real = Date;
      const delta = new Real(target).getTime() - Real.now();
      function Shifted(...a) {
        if (!new.target) return new Real(Real.now() + delta).toString();
        return a.length ? new Real(...a) : new Real(Real.now() + delta);
      }
      Shifted.prototype = Real.prototype;
      Shifted.now = () => Real.now() + delta;
      Shifted.parse = Real.parse;
      Shifted.UTC = Real.UTC;
      window.Date = Shifted;
    }, now);
  await ctx.addInitScript(() => performance.setResourceTimingBufferSize(20000));
  await ctx.addInitScript(
    ([theme, ls]) => {
      const set = {
        kiosk_add_tip: "1",
        kiosk_theme: theme,
        kiosk_theme_resolved: theme,
        kiosk_lang: "en",
        kiosk_flows: "1",
        ...ls,
      };
      for (const [k, v] of Object.entries(set)) localStorage.setItem(k, v);
    },
    [theme, ls],
  );
  await ctx.route("**/api/avatar/**", (r) => {
    const id = decodeURIComponent(
      new URL(r.request().url()).pathname.split("/").pop() || "",
    );
    return r.fulfill({
      status: 200,
      contentType: "image/svg+xml",
      body: avatarSvg(id),
    });
  });
  await ctx.route("**/api/auth/**", (r) =>
    r.fulfill({ status: 401, body: "" }),
  );
  const p = await ctx.newPage();
  const url = `${BASE}/${path ?? `${HUB}/${tab}`}?app=${APP}`;
  await p.goto(url, { waitUntil: "load" });
  await p.waitForFunction(() => !!window.__kiosk, null, { timeout: 30000 });
  await p.waitForTimeout(1200);
  await p.evaluate(async (base) => {
    const m = await import("/store/source/demo.js");
    await m.seed(window.__kiosk, base);
  }, CORE);
  await p.waitForTimeout(600);
  await p.reload({ waitUntil: "load" });
  await p.waitForFunction(() => !!window.__kiosk, null, { timeout: 30000 });
  if (user) await login(p);
  await p.waitForTimeout(1800);
  return { ctx, page: p };
}

/** The app's own module instance (HMR may have stamped it `?t=`). */
export async function appModule(page, suffix) {
  return page.evaluate(
    (suffix) =>
      performance
        .getEntriesByType("resource")
        .map((r) => r.name)
        .find((n) => n.split("?")[0].endsWith(suffix)),
    suffix,
  );
}

export async function login(page) {
  const url = await appModule(page, "/src/lib/auth.ts");
  await page.evaluate(async (url) => {
    const m = await import(url);
    const d = await import("/store/source/demo.js");
    m.currentUser.set(d.DEMO_USER);
  }, url);
}

export async function setStore(
  page,
  name,
  value,
  suffix = "/src/lib/stores.ts",
) {
  const url = await appModule(page, suffix);
  await page.evaluate(
    async ([url, name, value]) => {
      const m = await import(url);
      m[name].set(value);
    },
    [url, name, value],
  );
}
