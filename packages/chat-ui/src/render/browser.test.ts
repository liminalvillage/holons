// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const launch = vi.fn();
vi.mock('puppeteer', () => ({ default: { launch } }));

let closePictureBrowser: typeof import('./browser.js').closePictureBrowser;
let pictureBrowser: typeof import('./browser.js').pictureBrowser;

/** A browser that can be killed under the bot. */
function fakeBrowser() {
  let onGone = () => {};
  const browser = {
    connected: true,
    once: (_event: string, listener: () => void) => {
      onGone = listener;
    },
    close: vi.fn(async () => browser.die()),
    die: () => {
      browser.connected = false;
      onGone();
    },
  };
  return browser;
}

let host: string;
let tmp: string;

beforeEach(async () => {
  host = mkdtempSync(join(tmpdir(), 'browser-test-'));
  tmp = join(host, 'tmp');
  mkdirSync(tmp);
  vi.stubEnv('TMPDIR', tmp);
  vi.stubEnv('DISABLE_PUPPETEER', '');
  vi.useFakeTimers({ toFake: ['Date'] });
  launch.mockReset();
  launch.mockImplementation(async () => fakeBrowser());
  // A bot of its own per test: the browser and a failed start are remembered.
  vi.resetModules();
  ({ closePictureBrowser, pictureBrowser } = await import('./browser.js'));
});

afterEach(async () => {
  await closePictureBrowser();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(host, { recursive: true, force: true });
});

describe('pictureBrowser', () => {
  it('starts one browser for everybody who asks at once', async () => {
    const [a, b] = await Promise.all([pictureBrowser(), pictureBrowser()]);
    expect(a).toBe(b);
    expect(await pictureBrowser()).toBe(a);
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('starts a new one, once, after the old one died', async () => {
    const first = (await pictureBrowser()) as unknown as ReturnType<
      typeof fakeBrowser
    >;
    first.die();
    const [a, b] = await Promise.all([pictureBrowser(), pictureBrowser()]);
    expect(a).not.toBe(first);
    expect(a).toBe(b);
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('tries again a minute after a failed start, not on every picture', async () => {
    launch.mockRejectedValueOnce(new Error('Target closed'));
    await expect(pictureBrowser()).rejects.toThrow('Target closed');
    await expect(pictureBrowser()).rejects.toThrow('Target closed');
    expect(launch).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await pictureBrowser()).connected).toBe(true);
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it('never starts when pictures are switched off', async () => {
    vi.stubEnv('DISABLE_PUPPETEER', 'true');
    await expect(pictureBrowser()).rejects.toThrow('switched off');
    expect(launch).not.toHaveBeenCalled();
  });

  it('leaves no profile behind: not when it closes, dies or fails to start', async () => {
    await pictureBrowser();
    expect(readdirSync(tmp)).toHaveLength(1);
    await closePictureBrowser();
    expect(readdirSync(tmp)).toEqual([]);

    const next = await pictureBrowser();
    (next as unknown as ReturnType<typeof fakeBrowser>).die();
    expect(readdirSync(tmp)).toEqual([]);

    launch.mockRejectedValueOnce(new Error('Target closed'));
    await expect(pictureBrowser()).rejects.toThrow();
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('removes the profiles of bots that are gone, and nothing else', async () => {
    const gone = spawnSync(process.execPath, ['-e', '']).pid;
    const folder = (name: string) => {
      mkdirSync(join(tmp, name));
      writeFileSync(join(tmp, name, 'Local State'), '{}');
      return join(tmp, name);
    };
    const leftover = folder(`holons-pictures-${gone}-a1b2c3`);
    const running = folder(`holons-pictures-${process.ppid}-a1b2c3`);
    const unnumbered = folder('holons-pictures-x');
    const other = folder(`somebody-else-${gone}-a1b2c3`);
    await pictureBrowser();
    expect(existsSync(leftover)).toBe(false);
    expect(existsSync(running)).toBe(true);
    expect(existsSync(unnumbered)).toBe(true);
    expect(existsSync(other)).toBe(true);
  });
});
