// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Dev auto-login: one server-only variable names the Telegram user a dev
// server signs in as, so local dev works without a real Telegram login.
//
//   DEV_TELEGRAM_USER=<id>:<first name>[:<last name>[:<username>]]
//
// Callers gate on a non-production build; this only parses. Server-only on
// purpose (no VITE_ prefix), so the dev identity never ships in a bundle.

export interface DevTelegramUser {
  id: string;
  first_name: string;
  last_name?: string;
  username?: string;
}

/** Parse DEV_TELEGRAM_USER; null when unset or missing the id/first name. */
export function parseDevTelegramUser(value: string | undefined): DevTelegramUser | null {
  const [id = '', first = '', last = '', username = ''] = (value || '').split(':').map((s) => s.trim());
  if (!/^\d+$/.test(id) || !first) return null;
  return {
    id,
    first_name: first,
    ...(last ? { last_name: last } : {}),
    ...(username ? { username: username.replace(/^@/, '') } : {}),
  };
}
