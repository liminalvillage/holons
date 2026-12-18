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
  chatLoginReady,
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
  nativeMagicHandoff,
  newNativeVerifier,
  openNativeHandoff,
  sealNativeHandoff,
} from "./native.js";

export {
  chatSignInStatus,
  createChatLoginLimits,
  startChatSignIn,
  type ChatLoginFailure,
  type ChatLoginLimits,
  type ChatLoginReader,
} from "./chat-login.js";
export {
  chatLoginHolosphereReader,
  chatLoginRelayReader,
  type ChatLoginHolosphere,
  type ChatRelayReaderOptions,
} from "./chat-reader.js";

export { isMediaRoute, mediaGrantFor, mediaUrlAuthorized } from "./media.js";

export {
  APPLE_TEAM_ID,
  appleAppSiteAssociation,
  assetLinks,
  parseCertFingerprints,
  wellKnownJson,
  type AppLinkComponent,
} from "./app-links.js";

export {
  buildOidcAuthorizationUrl,
  discover,
  exchangeOidcCode,
  type OidcDiscovery,
} from "./oidc.js";

export { createRateLimiter, type RateLimiter } from "./rate-limit.js";

export {
  APP_CODE_TTL_S,
  appCorsHeaders,
  appOffers,
  appOrigins,
  appRedirect,
  appReturnUrl,
  authorizeRequest,
  challengeOf,
  isChallenge,
  isState,
  openAppCode,
  parseAppClients,
  sealAppCode,
  type AppClient,
  type AppCustody,
  type AuthorizeRequest,
  type AuthorizeVerdict,
  type OpenedAppCode,
} from "./clients.js";

export {
  redeemEmailCode,
  EMAIL_CODE_TRIES_PER_DAY,
  type EmailCodeFailure,
  type EmailCodeResult,
} from "./email-code.js";

export {
  addSignIn,
  enterAccount,
  JOIN_PROOF_S,
  issuerName,
  provenOfSession,
  signInView,
  type AddSignInResult,
  type EnterRefusal,
  type EnterResult,
  type SignInView,
} from "./accounts.js";

export {
  createConsoleEmailTransport,
  createSmtpEmailTransport,
  createWebhookEmailTransport,
  emailTransportFromEnv,
} from "./mail.js";

export {
  linkPasskey,
  openWithPasskey,
  type PasskeyDeps,
  type PasskeyResponse,
} from "./passkey.js";

export {
  exchangeAppCode,
  type TokenDeps,
  type TokenRequest,
  type TokenResponse,
} from "./token.js";
