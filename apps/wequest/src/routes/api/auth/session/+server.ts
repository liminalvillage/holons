// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET    /api/auth/session — return the logged-in Telegram profile from the
//                            session cookie (or a dev user in non-prod).
// DELETE /api/auth/session — log out (clear the cookie).

import { json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { parseDevTelegramUser } from "@holons/core/auth";
import type { RequestHandler } from "./$types";
import {
  cookieDomain,
  SESSION_COOKIE,
  type TelegramProfile,
  readTelegramSession,
  setSessionCookie,
} from "$lib/server/telegramAuth";

function devProfile(): TelegramProfile | null {
  if (import.meta.env.PROD) return null;
  return parseDevTelegramUser(env.DEV_TELEGRAM_USER);
}

export const GET: RequestHandler = async ({ url, cookies }) => {
  const session = await readTelegramSession(cookies.get(SESSION_COOKIE));
  if (session) {
    // Sliding session: re-mint on every restore so active users never hit the
    // token's expiry — only the policy's idle time of complete absence logs
    // you out. The previous claims carry an absolute lifetime forward.
    await setSessionCookie(cookies, url, session.profile, session.claims);
    return json({ user: session.profile });
  }

  // Dev-only auto-login so the app works locally without a real round-trip.
  const dev = devProfile();
  if (dev) {
    await setSessionCookie(cookies, url, dev);
    return json({ user: dev });
  }

  return json({ user: null }, { status: 401 });
};

export const DELETE: RequestHandler = async ({ url, cookies }) => {
  const domain = cookieDomain(url.hostname);
  cookies.delete(SESSION_COOKIE, { path: "/", ...(domain ? { domain } : {}) });
  return json({ ok: true });
};
