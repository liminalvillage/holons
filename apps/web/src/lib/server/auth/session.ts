// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The web dashboard's session cookie. The session rules themselves (mint,
// verify, revoke, lifetimes) are @holons/auth-server, shared with the kiosk
// and wequest; this file only names the web's cookie and realm.

import type { SessionRealm } from "@holons/auth-server";

export const SESSION_COOKIE = "holons_session";

/** JWT issuer + audience: what makes a session the web's and nobody else's. */
export const SESSION_REALM: SessionRealm = {
  issuer: "holons",
  audience: "holons-web",
};

export {
  mintSession,
  readSession,
  revokeAllSessions,
  revokeSession,
  sessionCookieOptions,
  sessionSubject,
  transientCookieOptions,
  verifySessionIdentity,
  type CustodialProfile,
  type CustodialSessionProvider,
  type KeyProvider,
  type SessionContext,
  type SessionIdentity,
  type TelegramProfile,
  type VerifiedSession,
} from "@holons/auth-server";
