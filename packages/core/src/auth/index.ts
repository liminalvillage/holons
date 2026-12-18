// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

/**
 * `@holons/core/auth` — provider-agnostic identity rules.
 *
 * Holons has one signing identity model (a Nostr keypair) and several ways to
 * obtain one: server-custodied (Telegram, email magic link, OIDC — derived by
 * a `KeyCustody`), a passkey, the user's own Nostr key, or an Ethereum
 * wallet. This domain owns the parts that must agree across every UI — how
 * entropy or a verified subject becomes a key, how a key proves itself to a
 * server, session lifetime/revocation, and the deployment auth policy
 * (community vs org edition). Browser/OS specifics (WebAuthn calls,
 * `window.ethereum`) and network flows (OIDC discovery, SMTP) stay in the
 * UIs/servers.
 *
 * Note: `@holons/core/identity` is *name* resolution and unrelated to auth.
 */

export type AuthProvider = 'telegram' | 'email' | 'oidc' | 'whatsapp' | 'signal' | 'passkey' | 'nostr' | 'ethereum';

export interface AuthIdentity {
  provider: AuthProvider;
  /** 64-char hex Nostr pubkey — the signing identity. */
  pubkey: string;
  /**
   * Provider-side subject: Telegram id, normalized email, `oidcSubject(iss, sub)`,
   * chat account id (WhatsApp LID, Signal ACI), `0x…` address, passkey
   * credential id.
   */
  subject?: string;
  /** Short human label for menus (e.g. `@handle`, `0x12…abcd`, `npub1…`). */
  label?: string;
}

/**
 * Holon id: a Telegram user keeps their numeric id (pre-existing data);
 * every other identity — email, OIDC, chat apps and key-based — is its
 * pubkey hex.
 */
export function holonIdForIdentity(identity: AuthIdentity): string {
  return identity.provider === 'telegram' && identity.subject ? identity.subject : identity.pubkey;
}

export {
  IDENTITY_DERIVATION_PREFIX,
  IDENTITY_PROVIDER_CONTEXT,
  SHIFT_COORDINATOR_CONTEXT,
  BILLING_CONTEXT,
  ETH_IDENTITY_MESSAGE,
  PASSKEY_PRF_SALT,
  deriveIdentityProviderKey,
  deriveNostrKeyFromEntropy,
  deriveShiftCoordinatorKey,
  deriveTelegramNostrKey,
  entropyFromBytes,
  WHATSAPP_MEMBER_CONTEXT,
  SIGNAL_MEMBER_CONTEXT,
  type DerivedNostrKey,
} from './derive.js';

export {
  NIP98_KIND,
  NIP98_MAX_AGE_S,
  buildAuthEventTemplate,
  signAuthEvent,
  verifyAuthEvent,
  type AuthEventTarget,
  type AuthEventVerdict,
} from './nip98.js';

export { PIN_MAX_LENGTH, PIN_MIN_LENGTH, isPin, openSecretKey, sealSecretKey } from './pin.js';

export {
  CUSTODIAL_PROVIDERS,
  CHAT_SURFACES,
  chatMemberSubject,
  custodialDerivationMessage,
  deriveCustodialKey,
  deriveCustodialKeySync,
  createMacCustody,
  createSecretCustody,
  createAwsKmsCustody,
  createGcpKmsCustody,
  withRotation,
  planKeyRotation,
  custodyFromEnv,
  signerCustodyFromEnv,
  KEK_DERIVATION_PREFIX,
  SERVICE_KEY_NAMES,
  type CustodialProvider,
  type CustodialSubject,
  type ChatSurface,
  type ChatMemberSubject,
  type ServiceKeyName,
  type ServiceSubject,
  type KeySubject,
  type MacFn,
  type SyncMacFn,
  type KeyCustody,
  type RotatingCustody,
  type KeyRotationPlan,
  type AwsKmsMacClient,
  type GcpKmsMacClient,
  type CustodyClients,
  type EnvLike,
} from './custody.js';

export { createCustodyKeys, type CustodyKeys, type CustodyKeysOptions } from './custody-keys.js';

export { chatLinkSecret, CHAT_LINK_CODE_CONTEXT } from './link-secret.js';

export {
  CHAT_LOGIN_LENS,
  CHAT_LOGIN_SEAL_CONTEXT,
  CHAT_LOGIN_TTL_S,
  CHAT_LOGIN_CONFIRM_TTL_S,
  isChatSurface,
  newChatLoginCode,
  chatLoginId,
  chatLoginText,
  parseChatLoginCommand,
  normalizeChatNumber,
  chatLoginUrl,
  startChatLogin,
  verifyChatLoginTicket,
  chatLoginSealKey,
  confirmChatLogin,
  openChatLogin,
  openChatLoginAmong,
  isChatLoginRecord,
  storeChatLogin,
  readChatLogin,
  readChatLogins,
  type ChatLoginTicket,
  type ChatLoginTicketVerdict,
  type ChatLoginGrant,
  type ChatLoginRecord,
  type ChatLoginOpenVerdict,
} from './chat-login.js';

export {
  HOLOSPHERE_RECORD_KIND,
  DEFAULT_HOLONS_APP,
  holosphereRecordFilter,
  chatLoginFilter,
  recordOfEvents,
  recordsOfEvents,
  RECORD_READ_LIMIT,
  relayRecordReader,
  chatRelaysFromEnv,
} from './chat-login-wire.js';

export {
  SIGNER_SHARED_CONTEXTS,
  SIGNER_SHARED_KEY_PATH,
  isSignerSharedContext,
  signerSharedCustody,
} from './signer-shared.js';

export {
  COMMUNITY_SESSION_POLICY,
  BUSINESS_SESSION_POLICY,
  createMemoryRevocationStore,
  checkSession,
  sessionAuthTime,
  sessionExpiry,
  newSessionId,
  type SessionPolicy,
  type SessionClaims,
  type SessionRevocationStore,
  type MemoryRevocationStore,
  type RevocationSnapshot,
  type SessionVerdict,
} from './session.js';

export {
  MAGIC_LINK_TTL_S,
  normalizeEmail,
  emailDomain,
  safeReturnTo,
  createMagicLinkToken,
  verifyMagicLinkToken,
  magicLinkEmail,
  magicLinkUrl,
  NATIVE_MAGIC_PATH,
  type EmailMessage,
  type EmailTransport,
  type MagicLinkPayload,
  type MagicLinkVerdict,
} from './magic-link.js';

export {
  MEDIA_GRANT_TTL_S,
  MEDIA_GRANT_WINDOW_S,
  MEDIA_PARAMS,
  MEDIA_ROUTES,
  mediaGrantLive,
  mediaSubjectTag,
  mintMediaGrant,
  signMediaUrl,
  verifyMediaUrl,
  type MediaGrant,
} from './media-url.js';

export {
  oidcProvidersFromEnv,
  oidcSubject,
  acceptIdTokenClaims,
  type OidcProviderConfig,
  type OidcIdentity,
  type OidcClaimsVerdict,
} from './oidc.js';

export { parseDevTelegramUser, type DevTelegramUser } from './dev-login.js';

export {
  LOGIN_METHODS,
  SELF_CUSTODY_METHODS,
  DEFAULT_PUBLIC_AUTH_CONFIG,
  resolveAuthPolicy,
  authPolicyFromEnv,
  isMethodAllowed,
  isEmailAllowed,
  publicAuthConfig,
  type LoginMethod,
  type AuthPolicy,
  type AuthPolicyInput,
  type KeyCustodyMode,
  type PublicAuthConfig,
} from './policy.js';

export {
  passkeySignIn,
  parsePasskeySignIn,
  isPasskeySignIn,
  passkeyLinkTemplates,
  signPasskeyLink,
  verifyPasskeyLink,
  passkeyOpenTemplate,
  signPasskeyOpen,
  verifyPasskeyOpen,
  type PasskeyLinkVerdict,
  type PasskeyOpenVerdict,
} from './passkey-signin.js';

export {
  NIP46_KIND,
  SIGNER_DEFAULT_KINDS,
  SIGNER_ROLE_KINDS,
  CONTROL_AUTH_SCHEME,
  CONTROL_MAX_SKEW_S,
  KEY_ROTATION_TAG,
  KEY_ROTATION_KIND,
  signerSubjectId,
  parseSignerSubjectId,
  isSignerRole,
  signerKindsFor,
  signControlRequest,
  verifyControlRequest,
  bunkerUrl,
  parseBunkerUrl,
  keyRotationTemplate,
  verifyKeyRotationProof,
  createSignerControlClient,
  ACCOUNT_SUBJECT_PREFIX,
  isAccountSubjectId,
  isSignerSubjectId,
  newAccountSubjectId,
  sealReleasedKey,
  openReleasedKey,
  sealAdoptedKey,
  openAdoptedKey,
  SEALED_KEY_PLAINTEXT,
  type AdoptedKey,
  type SignerAccount,
  type SignerOpenRefusal,
  type SignerOpenResponse,
  type SignerLinkResponse,
  type SignerUnlinkResponse,
  type SignerSignIn,
  type SignerReleaseResponse,
  type SignerControlClient,
  type SignerRotateResponse,
  type SignerRole,
  type ControlVerdict,
  type SignerAuthorizeRequest,
  type SignerAuthorizeResponse,
  type SignerRevokeRequest,
  type BunkerPointerLike,
} from './signer.js';

export {
  BACKUP_PASSWORD_MIN,
  backupPasswordProblem,
  keyBackupFileName,
  npubOf,
  nsecOf,
  openKeyBackup,
  pubkeyOfSecret,
  sealKeyBackup,
  type BackupPasswordProblem,
  type KeyBackup,
} from './keyexport.js';

export {
  EMAIL_CODE_TTL_S,
  EMAIL_CODE_ATTEMPTS,
  EMAIL_CODE_DIGITS,
  newEmailCode,
  normalizeEmailCode,
  startEmailCode,
  verifyEmailCodeTicket,
  emailCodeMatches,
  emailCodeEmail,
  emailCodeLanguage,
  type EmailCodeTicket,
  type EmailCodeTicketVerdict,
  type EmailCodeLanguage,
} from './email-code.js';

export {
  emailSignIn,
  provenByEmailCode,
  provenByOidc,
  provenByTelegram,
  provenByChat,
  withProvenEmail,
  planSignIn,
  planAddSignIn,
  type ProvenSignIn,
  type KnownAccount,
  type JoinPlan,
  type AddPlan,
} from './joining.js';

// ── Holons ID: the client half, for apps that keep the key on the device ──
export {
  holonsIdOrigin,
  beginHolonsIdTrip,
  readHolonsIdReturn,
  tripFor,
  readHolonsIdToken,
  holonsIdTokenRequest,
  finishHolonsIdTrip,
  readHolonsIdConfig,
  pkceChallenge,
  HolonsIdError,
  HOLONS_ID_TRIP_TTL_MS,
  type HolonsIdTrip,
  type HolonsIdStart,
  type HolonsIdProblem,
  type HolonsIdKey,
  type HolonsIdConfig,
} from './holons-id.js';
