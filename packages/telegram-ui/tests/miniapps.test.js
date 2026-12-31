// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect, vi } from 'vitest';
import {
  miniApps,
  miniAppUrl,
  miniAppButton,
  appsMenuButton,
  setAppsMenuButton,
  keepAppsMenuButton,
} from '../src/MiniApps.ts';
import { kioskAddress, kioskUrl } from '../utils/kiosk.js';

describe('miniApps', () => {
  it('lists the registered services from MINI_APPS', () => {
    expect([...miniApps({ MINI_APPS: ' Tasks, calendar ,' })]).toEqual([
      'tasks',
      'calendar',
    ]);
    expect(miniApps({}).size).toBe(0);
  });
});

describe('miniAppUrl', () => {
  const env = { MINI_APPS: 'tasks' };

  it('opens a registered service on the holon', () => {
    expect(miniAppUrl('HolonsBot', 'tasks', -1001234567890, env)).toBe(
      'https://t.me/HolonsBot/tasks?startapp=-1001234567890'
    );
    expect(
      miniAppUrl('HolonsBot', 'tasks', 'holon_fig33pftaepw96i4', env)
    ).toBe('https://t.me/HolonsBot/tasks?startapp=holon_fig33pftaepw96i4');
  });

  it('is null for an unregistered service, no bot, or an unsendable holon', () => {
    expect(miniAppUrl('HolonsBot', 'calendar', -100123, env)).toBeNull();
    expect(miniAppUrl(undefined, 'tasks', -100123, env)).toBeNull();
    expect(miniAppUrl('HolonsBot', 'tasks', '<id>/settings', env)).toBeNull();
  });
});

describe('miniAppButton', () => {
  const ctx = { botInfo: { username: 'HolonsBot' } };

  it('opens the service when registered, else is null', () => {
    process.env.MINI_APPS = 'library';
    try {
      const btn = miniAppButton(ctx, 'library', -100123, 'en');
      expect(btn.url).toBe('https://t.me/HolonsBot/library?startapp=-100123');
      expect(btn.text.startsWith('✅ ')).toBe(true);
      expect(miniAppButton(ctx, 'roles', -100123, 'en')).toBeNull();
    } finally {
      delete process.env.MINI_APPS;
    }
  });
});

describe('kioskAddress', () => {
  it("is this bot's own kiosk, hubs.network when none is named", () => {
    expect(kioskAddress({})).toBe('https://hubs.network');
    expect(kioskAddress({ KIOSK_ADDRESS: ' ' })).toBe('https://hubs.network');
    expect(kioskAddress({ KIOSK_ADDRESS: 'https://app.holons.io/' })).toBe(
      'https://app.holons.io'
    );
  });

  it('links a holon, and a page of it, on that kiosk', () => {
    const env = { KIOSK_ADDRESS: 'https://app.holons.io' };
    expect(kioskUrl(-100123, '', env)).toBe('https://app.holons.io/-100123');
    expect(kioskUrl('a b', 'dna?edit', env)).toBe(
      'https://app.holons.io/a%20b/dna?edit'
    );
  });
});

describe('the menu button', () => {
  const DASH = 'https://dashboard.holons.io';

  it("opens this bot's kiosk once Mini Apps are registered", () => {
    expect(
      appsMenuButton(DASH, {
        MINI_APPS: 'tasks',
        KIOSK_ADDRESS: 'https://app.holons.io',
      })
    ).toEqual({
      type: 'web_app',
      text: 'Apps',
      web_app: { url: 'https://app.holons.io' },
    });
    expect(appsMenuButton(DASH, {})).toEqual({
      type: 'web_app',
      text: 'Dashboard',
      web_app: { url: DASH },
    });
  });

  it('reaches Telegram: Telegraf reads `menuButton`, not `menu_button`', async () => {
    // Telegraf 4's own method, as it is written (telegram.js): a button
    // handed over under any other name is sent as none, which resets it.
    const sent = [];
    const telegram = {
      setChatMenuButton({ chatId, menuButton } = {}) {
        sent.push({ chat_id: chatId, menu_button: menuButton });
        return Promise.resolve(true);
      },
    };
    await setAppsMenuButton(telegram, DASH, { MINI_APPS: 'tasks' });
    expect(sent).toEqual([
      {
        chat_id: undefined,
        menu_button: {
          type: 'web_app',
          text: 'Apps',
          web_app: { url: 'https://hubs.network' },
        },
      },
    ]);
  });

  it('is tried again after a failed start, and then left alone', async () => {
    vi.useFakeTimers();
    try {
      let fail = 2;
      const telegram = {
        setChatMenuButton: vi.fn(async () => {
          if (fail-- > 0) throw new Error('request failed');
          return true;
        }),
      };
      const seen = [];
      await keepAppsMenuButton(
        telegram,
        DASH,
        o => seen.push('button' in o ? o.button.text : o.retryInMs),
        { env: { MINI_APPS: 'tasks' }, retryMs: [1000, 5000] }
      );
      // The first try is awaited and lost; the bot starts regardless.
      expect(seen).toEqual([1000]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(seen).toEqual([1000, 5000]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(seen).toEqual([1000, 5000, 'Apps']);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(telegram.setChatMenuButton).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up once the tries are spent', async () => {
    vi.useFakeTimers();
    try {
      const telegram = {
        setChatMenuButton: vi.fn(async () => {
          throw new Error('request failed');
        }),
      };
      const seen = [];
      await keepAppsMenuButton(telegram, DASH, o => seen.push(o.retryInMs), {
        env: {},
        retryMs: [1000],
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(seen).toEqual([1000, null]);
      expect(telegram.setChatMenuButton).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
