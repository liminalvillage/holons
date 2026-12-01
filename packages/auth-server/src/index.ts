// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

/**
 * `@holons/auth-server` — the server half of sign-in, shared by the SvelteKit
 * apps. Anything a browser must also agree on belongs in `@holons/core/auth`.
 */

export {
  OIDC_SCOPE,
  buildAuthorizationUrl,
  exchangeCodeForProfile,
  generatePkce,
  generateState,
  verifyIdToken,
  type TelegramProfile,
} from "./telegram-oidc.js";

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
  type SessionRealm,
  type VerifiedSession,
} from "./session.js";

export { createFileRevocationStore } from "./revocation-file.js";

export {
  buildSessionResponse,
  custodialSubjectOf,
  type SessionResponse,
} from "./session-response.js";

export {
  buildAuthContext,
  custodyReady,
  publicConfigOf,
  revocationStoreFromEnv,
  type AuthContext,
  type AuthContextOptions,
} from "./context.js";

export {
  HANDOFF_TTL_S,
  NATIVE_LOGIN_COOKIE,
  NATIVE_ORIGINS,
  bearerToken,
  isNativeChallenge,
  isNativeOrigin,
  nativeCallbackUrl,
  nativeChallengeOf,
  nativeCorsHeaders,
  nativeErrorUrl,
  newNativeVerifier,
  openNativeHandoff,
  sealNativeHandoff,
} from "./native.js";
