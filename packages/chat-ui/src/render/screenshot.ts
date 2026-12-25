// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Screenshot an HTML card (questCard.ts) into a PNG with the bot's headless
 * Chromium (browser.ts). Without a browser `screenshotCard` throws and the
 * reply goes out without a card.
 */
import { pictureBrowser } from './browser.js';
import { QUEST_CARD_SELECTOR } from './questCard.js';

/** Render a card page and return the card element as PNG bytes. */
export async function screenshotCard(
  page: string,
  selector = QUEST_CARD_SELECTOR
): Promise<Uint8Array> {
  const tab = await (await pictureBrowser()).newPage();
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
