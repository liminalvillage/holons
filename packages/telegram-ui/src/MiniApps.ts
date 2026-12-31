// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

/**
 * @fileoverview Each service as its own Telegram Mini App, the way Elinor is
 * one app for shifts. A service is registered with BotFather (/newapp) under
 * its kiosk tab id as the short name, pointing at that tab's path on this
 * bot's kiosk (KIOSK_ADDRESS, utils/kiosk.js) — `tasks` →
 * https://app.holons.io/tasks on @HolonsBot, https://hubs.network/tasks on
 * @HubsNetwork_bot — and the bot's buttons open it on a holon with
 * `t.me/<bot>/<service>?startapp=<holon id>`. The kiosk reads the holon from
 * the start param and logs the person in from the launch itself, which only
 * a kiosk that holds this bot's token can verify (BOT_TOKEN / BOT_TOKENS on
 * that deploy).
 *
 * Telegram can't tell us which short names a bot has registered, so the
 * services that are live are listed in MINI_APPS (comma-separated, e.g.
 * `MINI_APPS=tasks`); an unlisted one keeps its old link. The list is per
 * bot: one that shares an .env with another and has registered nothing sets
 * `MINI_APPS=` in its own.
 */

import i18next from 'i18next';
import { Markup } from 'telegraf';
import type {
  InlineKeyboardButton,
  MenuButton,
  MenuButtonWebApp,
} from 'telegraf/types';
import { kioskAddress } from '../utils/kiosk.js';

/** The services this bot has registered as Mini Apps (MINI_APPS). */
export function miniApps(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set(
    String(env.MINI_APPS ?? '')
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * The link that opens `service` as a Mini App on `holonId`, or null when the
 * service isn't registered or the holon can't ride as a start param
 * (Telegram allows `[A-Za-z0-9_-]{1,512}`).
 */
export function miniAppUrl(
  botUsername: string | undefined,
  service: string,
  holonId: string | number,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  const holon = String(holonId ?? '').trim();
  if (!botUsername || !miniApps(env).has(service)) return null;
  if (!/^[A-Za-z0-9_-]{1,512}$/.test(holon)) return null;
  return `https://t.me/${botUsername}/${service}?startapp=${holon}`;
}

/** The locale key of each service's Open button label. */
const LABEL_KEYS: Record<string, [key: string, fallback: string]> = {
  tasks: ['openTasksApp', 'Open tasks'],
  calendar: ['openCalendarApp', 'Open calendar'],
  shifts: ['openShiftsApp', 'Open shifts'],
  library: ['openLibraryApp', 'Open library'],
  checklists: ['openChecklistsApp', 'Open lists'],
  roles: ['openRolesApp', 'Open roles'],
  stock: ['openStockApp', 'Open stock'],
  offers: ['openOffersApp', 'Open needs & offers'],
  flows: ['openFlowsApp', 'Open flows'],
  status: ['openStatusApp', 'Open status'],
  onboarding: ['openOnboardingApp', 'Open onboarding'],
};

/**
 * The inline button that opens `service` as a Mini App on `holonId` — the
 * one Open button every listing command carries — or null when the service
 * isn't registered (MINI_APPS), so the caller keeps its old link.
 */
export function miniAppButton(
  ctx: { botInfo?: { username?: string } },
  service: string,
  holonId: string | number,
  lng: string
): InlineKeyboardButton.UrlButton | null {
  const url = miniAppUrl(ctx.botInfo?.username, service, holonId);
  return url ? openButton(service, url, lng) : null;
}

function openButton(
  service: string,
  url: string,
  lng: string
): InlineKeyboardButton.UrlButton {
  const [key, defaultValue] = LABEL_KEYS[service] ?? [
    'openApp',
    `Open ${service}`,
  ];
  return Markup.button.url(`✅ ${i18next.t(key, { lng, defaultValue })}`, url);
}

/**
 * Every registered service's Open button for `holonId`, two to a row — the
 * pinned apps message (AppsPin.ts) — in the order the kiosk lists its tabs,
 * then any other registered short name. Empty when nothing is registered.
 */
export function miniAppsKeyboard(
  botUsername: string | undefined,
  holonId: string | number,
  lng: string,
  env: NodeJS.ProcessEnv = process.env
): InlineKeyboardButton.UrlButton[][] {
  const registered = miniApps(env);
  const ordered = [
    ...Object.keys(LABEL_KEYS).filter(s => registered.has(s)),
    ...[...registered].filter(s => !(s in LABEL_KEYS)),
  ];
  const buttons = ordered.flatMap(service => {
    const url = miniAppUrl(botUsername, service, holonId, env);
    return url ? [openButton(service, url, lng)] : [];
  });
  const rows: InlineKeyboardButton.UrlButton[][] = [];
  for (let i = 0; i < buttons.length; i += 2)
    rows.push(buttons.slice(i, i + 2));
  return rows;
}

/**
 * The private-chat menu button: with Mini Apps registered (MINI_APPS) it
 * opens this bot's kiosk on the person's own holon, every service a tab
 * away; otherwise the dashboard.
 */
export function appsMenuButton(
  dashboardAddress: string,
  env: NodeJS.ProcessEnv = process.env
): MenuButtonWebApp {
  const apps = miniApps(env).size > 0;
  return {
    type: 'web_app',
    text: apps ? 'Apps' : 'Dashboard',
    web_app: { url: apps ? kioskAddress(env) : dashboardAddress },
  };
}

/** The one call of Telegraf's this needs: it reads `menuButton`, camelCase. */
interface MenuButtonSetter {
  setChatMenuButton(extra: { menuButton: MenuButton }): Promise<unknown>;
}

/**
 * Make `appsMenuButton` the bot's default menu button. Telegraf takes the
 * button as `menuButton` — handed the Bot API's `menu_button` it sends none,
 * which RESETS the button to the command list on every start.
 */
export async function setAppsMenuButton(
  telegram: MenuButtonSetter,
  dashboardAddress: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<MenuButtonWebApp> {
  const menuButton = appsMenuButton(dashboardAddress, env);
  await telegram.setChatMenuButton({ menuButton });
  return menuButton;
}

/** When a failed try is repeated: a start-up hiccup first, then an outage. */
export const MENU_BUTTON_RETRY_MS: readonly number[] = [
  30_000,
  5 * 60_000,
  30 * 60_000,
];

/**
 * `setAppsMenuButton`, kept at until it lands. The bot sets the button once,
 * as it starts — the moment the box is busiest — and a single request lost
 * then left the command list in place until the next restart. The first try
 * is awaited; later ones run on unref'd timers, so they never hold a
 * shutdown. `report` hears every outcome: the button, or the error and how
 * long until the next try (null when there is none).
 */
export async function keepAppsMenuButton(
  telegram: MenuButtonSetter,
  dashboardAddress: string,
  report: (
    outcome:
      | { button: MenuButtonWebApp }
      | { error: unknown; retryInMs: number | null }
  ) => void,
  {
    env = process.env,
    retryMs = MENU_BUTTON_RETRY_MS,
  }: { env?: NodeJS.ProcessEnv; retryMs?: readonly number[] } = {}
): Promise<void> {
  const attempt = async (n: number): Promise<void> => {
    try {
      report({
        button: await setAppsMenuButton(telegram, dashboardAddress, env),
      });
    } catch (error) {
      const retryInMs = retryMs[n] ?? null;
      report({ error, retryInMs });
      if (retryInMs != null)
        setTimeout(() => void attempt(n + 1), retryInMs).unref?.();
    }
  };
  await attempt(0);
}
