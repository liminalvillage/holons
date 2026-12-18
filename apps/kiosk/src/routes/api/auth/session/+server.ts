// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET    /api/auth/session — return the logged-in identity from the session
//                            cookie (or a dev user in non-prod): a Telegram
//                            profile — plus its derived signing key when
//                            NOSTR_DERIVATION_SECRET is set, so a Telegram
//                            login is linked wherever its chat is — a
//                            bare key user (pubkey + provider), or a
//                            WhatsApp / Signal sign-in: a key user whose
//                            key is derived here, like Telegram's.
// DELETE /api/auth/session — log out: revoke this session (or, with
//                            ?scope=all, every session of this person)
//                            and clear the cookie.

import { json } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { parseDevTelegramUser } from "@holons/core/auth";
import {
  isNativeOrigin,
  revokeAllSessions,
  revokeSession,
} from "@holons/auth-server";
import type { RequestHandler } from "./$types";
import {
  authContext,
  chatKeyFor,
  cookieDomain,
  SESSION_COOKIE,
  type TelegramProfile,
  memberKeyFor,
  readKioskSession,
  setSessionCookie,
} from "$lib/server/telegramAuth";

// Logging out in dev used to be a no-op you couldn't see: DELETE cleared the
// cookie, and the very next session read handed back a freshly minted dev user,
// so a reload silently signed you back in and the logged-out state was
// untestable locally. DELETE now leaves this marker, and the auto-login stands
// down while it is set; a real login (the OIDC callback) clears it.
const DEV_LOGOUT_COOKIE = "kiosk_dev_logout";

function devProfile(): TelegramProfile | null {
  if (import.meta.env.PROD) return null;
  return parseDevTelegramUser(env.DEV_TELEGRAM_USER);
}

export const GET: RequestHandler = async ({ url, cookies, request }) => {
  const session = await readKioskSession(cookies.get(SESSION_COOKIE));
  if (session) {
    const { identity } = session;
    // Sliding session: re-mint on every restore so active users never hit the
    // token's expiry — only the policy's idle time of complete absence logs
    // you out. The previous claims carry an absolute lifetime forward.
    const renewed = await setSessionCookie(
      cookies,
      url,
      identity,
      session.claims,
    );
    // A native app holds its session as a bearer token, not the cookie:
    // hand it the renewed one.
    const native = isNativeOrigin(request.headers.get("origin"))
      ? { session: renewed }
      : {};
    if (identity.kind === "custodial") {
      const derived = await chatKeyFor(identity);
      if (!derived) return json({ user: null }, { status: 401 });
      return json({
        key: { pubkey: derived.nostrPublicKey, provider: identity.provider },
        nostrPrivateKey: derived.nostrPrivateKey,
        ...native,
      });
    }
    return json(
      identity.kind === "telegram"
        ? {
            user: identity.profile,
            ...(await memberKeyFor(identity.profile)),
            ...native,
          }
        : {
            key: { pubkey: identity.pubkey, provider: identity.provider },
            ...native,
          },
    );
  }

  // Dev-only auto-login so editing works locally without a real round-trip —
  // unless this browser has deliberately logged out (see DELETE).
  const dev = cookies.get(DEV_LOGOUT_COOKIE) ? null : devProfile();
  if (dev) {
    await setSessionCookie(cookies, url, { kind: "telegram", profile: dev });
    return json({ user: dev, ...(await memberKeyFor(dev)) });
  }

  return json({ user: null }, { status: 401 });
};

export const DELETE: RequestHandler = async ({ url, cookies }) => {
  const ctx = authContext();
  const session = await readKioskSession(cookies.get(SESSION_COOKIE), ctx);
  const everywhere = url.searchParams.get("scope") === "all";
  // A cleared cookie alone leaves a copied token valid until it expires.
  if (session)
    await (everywhere
      ? revokeAllSessions(session.identity, ctx.session)
      : revokeSession(session, ctx.session));
  const domain = cookieDomain(url.hostname);
  cookies.delete(SESSION_COOKIE, { path: "/", ...(domain ? { domain } : {}) });
  // Hold the dev auto-login off until someone logs in for real, so "log out"
  // means the same thing locally as it does in production.
  if (!import.meta.env.PROD)
    cookies.set(DEV_LOGOUT_COOKIE, "1", {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: url.protocol === "https:",
      maxAge: 60 * 60 * 24 * 365,
      ...(domain ? { domain } : {}),
    });
  return json({ ok: true });
};
