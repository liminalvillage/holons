// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * `@holons/chat-ui/browser`: the one headless Chromium a bot draws its
 * pictures with, whichever chat it answers in.
 *
 * It starts on first use and is kept. When it dies, or never started, the
 * next picture tries again, at most once a minute, so a bad moment on the
 * host costs a few pictures and not every picture until the bot restarts.
 *
 * Its profile folder carries the process id of its bot. A bot that is
 * killed cannot remove its own, so each start removes those whose process
 * is gone: on a host with a small temp folder they fill it, and Chromium
 * does not start without free space there.
 *
 * puppeteer is an optional dependency, loaded on first use.
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'puppeteer';

const PROFILE_PREFIX = 'holons-pictures-';
const RETRY_MS = 60_000;

const LAUNCH_OPTIONS = {
  // The build without a window to draw: half the memory, same pictures.
  headless: 'shell' as const,
  // Tall quest boards (1400x3000+) legitimately need >8s to lay out and
  // rasterize on low-RAM hosts, so an aggressive fast-fail kills healthy
  // renders mid-capture.
  protocolTimeout: 30_000,
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--disable-gpu',
    '--no-first-run',
    // Emoji and font rendering
    '--font-render-hinting=none',
    '--disable-font-subpixel-positioning',
    '--enable-features=FontAccess',
    '--disable-web-security', // Allow access to system fonts
    '--allow-running-insecure-content',
    '--force-color-profile=srgb',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
  ],
};

let current: Promise<Browser> | null = null;
let failure: { at: number; error: Error } | null = null;

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it runs, as someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function removeFolder(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // Still being written to: the next start removes it.
  }
}

/** Remove the profiles nobody uses: this only runs when this process has no browser. */
function removeLeftovers(): void {
  for (const name of readdirSync(tmpdir())) {
    if (!name.startsWith(PROFILE_PREFIX)) continue;
    const pid = Number(name.slice(PROFILE_PREFIX.length).split('-')[0]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (pid === process.pid || !isRunning(pid)) {
      removeFolder(join(tmpdir(), name));
    }
  }
}

async function launch(): Promise<Browser> {
  const puppeteer = (await import('puppeteer')).default;
  removeLeftovers();
  const userDataDir = mkdtempSync(
    join(tmpdir(), `${PROFILE_PREFIX}${process.pid}-`)
  );
  try {
    const browser = await puppeteer.launch({ ...LAUNCH_OPTIONS, userDataDir });
    browser.once('disconnected', () => removeFolder(userDataDir));
    return browser;
  } catch (err) {
    removeFolder(userDataDir);
    throw err;
  }
}

/**
 * The running browser, started if need be. Throws when there is none to be
 * had: switched off with DISABLE_PUPPETEER=true, not installed, or failed to
 * start within the last minute.
 */
export async function pictureBrowser(): Promise<Browser> {
  if (process.env.DISABLE_PUPPETEER === 'true') {
    throw new Error('pictures are switched off (DISABLE_PUPPETEER)');
  }
  // Until a browser is found alive, or a start is under way that every
  // caller shares.
  while (current) {
    const waited = current;
    const browser = await waited.catch(() => null);
    if (browser?.connected) return browser;
    if (current === waited) current = null;
  }
  if (failure && Date.now() - failure.at < RETRY_MS) throw failure.error;
  const starting = launch();
  current = starting;
  try {
    const browser = await starting;
    failure = null;
    return browser;
  } catch (err) {
    failure = { at: Date.now(), error: err as Error };
    if (current === starting) current = null;
    throw err;
  }
}

/** Close the browser: at shutdown, or because it stopped answering. The next picture starts a new one. */
export async function closePictureBrowser(): Promise<void> {
  const closing = current;
  current = null;
  const browser = await closing?.catch(() => null);
  await browser?.close().catch(() => {});
}
