// SPDX-License-Identifier: AGPL-3.0-or-later
// playwright-core is not a dependency of the repo. Install it anywhere
// (e.g. `npm i playwright-core@1.47.2` in a scratch dir, which matches the
// cached chromium-1134) and point PLAYWRIGHT_CORE at that folder, or make it
// resolvable from here.
import { createRequire } from "module";
import path from "path";
let mod;
try {
  mod = await import("playwright-core");
} catch {
  const dir = process.env.PLAYWRIGHT_CORE;
  if (!dir)
    throw new Error(
      "playwright-core not found: set PLAYWRIGHT_CORE=<folder that has node_modules/playwright-core>",
    );
  mod = createRequire(path.join(dir, "x.js"))("playwright-core");
}
export const chromium = mod.chromium;

// The local Business stack (stage.mjs) and everything that talks to it.
export const BASE = `http://localhost:${process.env.STORE_WEB_PORT || 5195}`;
const LOCAL = new Set(["localhost", "127.0.0.1"]);

/** A context that can only reach the local stack: every other request is aborted. */
export async function localContext(browser, opts = {}) {
  const ctx = await browser.newContext(opts);
  await ctx.route("**/*", (r) =>
    LOCAL.has(new URL(r.request().url()).hostname) ? r.continue() : r.abort(),
  );
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem("holons.earlyAccessNoticeDismissed", "1");
    } catch {}
    // The store kit is shot in the default (dark) skin, not the whiteboard one.
    try {
      localStorage.removeItem("holons_skin");
    } catch {}
  });
  return ctx;
}

/** Client-side navigation inside the dashboard (a full reload costs a signer connect, rate-limited per hour). */
export async function nav(page, href, wait = 5000) {
  await page.evaluate((h) => {
    const a = document.createElement("a");
    a.href = h;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }, href);
  await page.waitForTimeout(wait);
}

/** Runs `body(hs, ORG, mod)` in the page with the app's own holosphere instance. */
export async function inPage(page, ORG, body, arg) {
  return page.evaluate(
    async ({ ORG, body, arg }) => {
      const res = () =>
        performance.getEntriesByType("resource").map((e) => e.name);
      const mod = async (frag) =>
        import(
          res()
            .filter((n) => n.includes(frag))
            .at(-1) || frag
        );
      const { getHolosphere } = await mod("/src/lib/stores/holosphere.ts");
      let hs = getHolosphere();
      for (let i = 0; i < 60 && !hs; i++) {
        await new Promise((r) => setTimeout(r, 500));
        hs = getHolosphere();
      }
      if (!hs)
        throw new Error("holosphere not ready (signed out or rate-limited?)");
      return await new Function(
        "hs",
        "ORG",
        "mod",
        "arg",
        `return (async () => { ${body} })()`,
      )(hs, ORG, mod, arg);
    },
    { ORG, body, arg },
  );
}
