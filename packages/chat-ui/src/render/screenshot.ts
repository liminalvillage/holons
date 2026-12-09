// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Screenshot an HTML card (questCard.ts) into a PNG with headless Chromium:
 * the same engine and settings the Telegram bot uses, so the images match.
 * puppeteer is an optional dependency, loaded on first use; without it (or
 * without a browser) `screenshotCard` throws and the reply goes out without
 * a card.
 */
import { QUEST_CARD_SELECTOR } from './questCard.js';

type Browser = {
  connected: boolean;
  newPage(): Promise<Page>;
  close(): Promise<void>;
};
type Page = {
  setViewport(v: {
    width: number;
    height: number;
    deviceScaleFactor: number;
  }): Promise<void>;
  setContent(html: string, o: { waitUntil: string }): Promise<void>;
  waitForSelector(s: string, o: { timeout: number }): Promise<unknown>;
  evaluate(expression: string): Promise<unknown>;
  $(s: string): Promise<{
    screenshot(o: { type: 'png' }): Promise<Uint8Array>;
  } | null>;
  close(): Promise<void>;
};

let browser: Promise<Browser> | null = null;

async function launch(): Promise<Browser> {
  const puppeteer = (await import('puppeteer')).default;
  return (await puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'],
  })) as unknown as Browser;
}

async function getBrowser(): Promise<Browser> {
  if (browser) {
    const b = await browser.catch(() => null);
    if (b?.connected) return b;
  }
  browser = launch();
  return browser;
}

/** Render a card page and return the card element as PNG bytes. */
export async function screenshotCard(
  page: string,
  selector = QUEST_CARD_SELECTOR
): Promise<Uint8Array> {
  const tab = await (await getBrowser()).newPage();
  try {
    // Same viewport and scale as the Telegram bot's quest cards (2x: crisp on phones).
    await tab.setViewport({ width: 800, height: 600, deviceScaleFactor: 2 });
    await tab.setContent(page, { waitUntil: 'domcontentloaded' });
    await tab.waitForSelector(selector, { timeout: 2000 }).catch(() => {});
    // Wait for embedded pictures (runs in the page, hence a string).
    await tab
      .evaluate(
        `Promise.all(Array.from(document.images).map(img =>
          img.complete && img.naturalWidth > 0
            ? null
            : Promise.race([
                img.decode().catch(() => {}),
                new Promise(res => setTimeout(res, 1500)),
              ])))`
      )
      .catch(() => {});
    const el = await tab.$(selector);
    if (!el) throw new Error(`card element ${selector} not found`);
    return new Uint8Array(await el.screenshot({ type: 'png' }));
  } finally {
    await tab.close().catch(() => {});
  }
}

/** Close the browser (shutdown, tests). */
export async function closeCardBrowser(): Promise<void> {
  const b = browser;
  browser = null;
  if (b) await (await b.catch(() => null))?.close().catch(() => {});
}
