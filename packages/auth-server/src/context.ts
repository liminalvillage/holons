// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The ONE place a Holons server reads its sign-in configuration. Each app
// (web, kiosk, wequest) builds one `AuthContext` from its env and asks it for
// everything: the session realm and lifetimes, the login policy, the Telegram
// client, and where keys come from. Nothing else reads AUTH_* /
// NOSTR_DERIVATION_* / KEY_CUSTODY / OIDC env.
//
//   AUTH_JWT_SECRET              session + magic-link signing
//   KEY_CUSTODY=signer|env|aws-kms|gcp-kms (org default: signer)
//     signer → SIGNER_URL, SIGNER_API_SECRET, SIGNER_PUBKEY (tenant NIP-46 signer)
//     else   → NOSTR_DERIVATION_SECRET[_PREVIOUS], … (core custodyFromEnv)
//   AUTH_METHODS, AUTH_* policy, HOLONS_EDITION            → core authPolicyFromEnv
//   AUTH_OIDC_PROVIDERS, AUTH_OIDC_<ID>_*                  → core oidcProvidersFromEnv
//   AUTH_SESSION_STORE_PATH      set → file revocation store, unset → memory
//   TELEGRAM_OIDC_CLIENT_ID / _SECRET / _CALLBACK_ORIGIN
//   WHATSAPP_LOGIN_NUMBER / SIGNAL_LOGIN_NUMBER  the chat bots' numbers
//                                (set → sign-in with that app, ./chat-login.ts)
//
// Mail: an app that offers email sign-in passes its transport in
// (./mail.ts `emailTransportFromEnv` builds it from SMTP_* / EMAIL_*).

import {
  authPolicyFromEnv,
  normalizeChatNumber,
  createCustodyKeys,
  createMemoryRevocationStore,
  createSignerControlClient,
  custodyFromEnv,
  oidcProvidersFromEnv,
  publicAuthConfig,
  type AuthPolicy,
  type CustodyClients,
  type CustodyKeys,
  type EmailTransport,
  type EnvLike,
  type OidcProviderConfig,
  type PublicAuthConfig,
  type RotatingCustody,
  type SessionRevocationStore,
  type SignerControlClient,
} from "@holons/core/auth";
import { createFileRevocationStore } from "./revocation-file.js";
import type { SessionContext, SessionRealm } from "./session.js";

export interface AuthContext {
  jwtSecret: string;
  policy: AuthPolicy;
  session: SessionContext;
  /** Null when no custody is configured; `custodyError` says why if it failed. */
  custody: RotatingCustody | null;
  /**
   * Member and service keys from `custody`, each derived once per process.
   * Null exactly when `custody` is.
   */
  keys: CustodyKeys | null;
  custodyError?: string;
  /**
   * The tenant NIP-46 signer (policy.keyCustody === "signer"): custodial
   * keys live there and the browser never receives one. Null when the
   * policy derives keys here, or when the signer is not configured (then
   * custodial sign-in is hidden — it never falls back to derivation).
   */
  signer: SignerControlClient | null;
  /** SIGNER_PUBKEY: the bunker the browser must find in its bunker URL. */
  signerPubkey: string | null;
  oidcProviders: OidcProviderConfig[];
  email: EmailTransport | null;
  telegram: {
    clientId: string;
    clientSecret: string;
    /**
     * TELEGRAM_OIDC_CALLBACK_ORIGIN: the one origin every tenant subdomain
     * routes its OIDC round trip through (one redirect_uri in BotFather).
     * Empty → the request's own origin.
     */
    callbackOrigin: string;
  };
  /**
   * Chat sign-in: the phone number of the deployment's bot on each app
   * (digits, E.164 without +), null when that app is not offered. The bot
   * must share this server's key custody — it vouches for the sender.
   */
  chatLogin: { whatsapp: string | null; signal: string | null };
  /** Misconfigurations worth logging once (never secrets). */
  warnings: string[];
}

export interface AuthContextOptions {
  /** This app's session realm — see `SessionRealm`. */
  realm: SessionRealm;
  /**
   * Pin the edition whatever HOLONS_EDITION says (the web dashboard IS the
   * org edition). Omit to follow the env.
   */
  edition?: "community" | "org";
  /** Revocation store; default: AUTH_SESSION_STORE_PATH file, else memory. */
  store?: SessionRevocationStore;
  /** KMS SDK clients for KEY_CUSTODY=aws-kms|gcp-kms. */
  clients?: CustodyClients;
  /** The app's mail transport, for email sign-in. */
  email?: { transport: EmailTransport | null; error?: string };
  /**
   * False on a surface that signs as members on the server (kiosk, wequest):
   * the signer has no "sign as this member" call, so KEY_CUSTODY=signer is a
   * configuration error there, reported in `custodyError`. Default true.
   */
  signerCustody?: boolean;
}

/** The revocation store an env asks for. Build it once per process. */
export function revocationStoreFromEnv(env: EnvLike): SessionRevocationStore {
  const path = (env.AUTH_SESSION_STORE_PATH || "").trim();
  return path ? createFileRevocationStore(path) : createMemoryRevocationStore();
}

/** Pure builder: tests pass their own env + store. */
export function buildAuthContext(
  raw: EnvLike,
  opts: AuthContextOptions,
): AuthContext {
  if (!opts?.realm?.issuer || !opts.realm.audience)
    throw new Error("buildAuthContext: a session realm is required");
  const e: EnvLike = opts.edition
    ? { ...raw, HOLONS_EDITION: opts.edition, VITE_HOLONS_EDITION: opts.edition }
    : raw;
  const warnings: string[] = [];
  const policy = authPolicyFromEnv(e);
  let custody: RotatingCustody | null = null;
  let custodyError: string | undefined;
  let signer: SignerControlClient | null = null;
  const signerPubkey = (e.SIGNER_PUBKEY || "").trim().toLowerCase() || null;
  if (policy.keyCustody === "signer") {
    // Keys live in the signer: the derivation secret is not read here.
    try {
      if (opts.signerCustody === false)
        throw new Error(
          "KEY_CUSTODY=signer is not supported on this surface: it signs as members on the server, and the signer cannot do that. Signer custody is for the web dashboard only",
        );
      if (!e.SIGNER_URL)
        throw new Error(
          "KEY_CUSTODY=signer needs SIGNER_URL, SIGNER_API_SECRET and SIGNER_PUBKEY",
        );
      if (!signerPubkey || !/^[0-9a-f]{64}$/.test(signerPubkey))
        throw new Error(
          "SIGNER_PUBKEY must be the signer's 64-hex bunker pubkey",
        );
      signer = createSignerControlClient({
        url: e.SIGNER_URL,
        secret: (e.SIGNER_API_SECRET || "").trim(),
        signerPubkey,
      });
    } catch (err) {
      custodyError = err instanceof Error ? err.message : String(err);
      warnings.push(custodyError);
    }
  } else {
    try {
      custody = custodyFromEnv(e, opts.clients ?? {});
    } catch (err) {
      custodyError = err instanceof Error ? err.message : String(err);
      warnings.push(custodyError);
    }
  }
  const oidc = oidcProvidersFromEnv(e);
  warnings.push(...oidc.errors);
  if (opts.email?.error) warnings.push(opts.email.error);
  const jwtSecret = (e.AUTH_JWT_SECRET || "").trim();
  const chatNumber = (name: "WHATSAPP_LOGIN_NUMBER" | "SIGNAL_LOGIN_NUMBER") => {
    const raw = (e[name] || "").trim();
    if (!raw) return null;
    const n = normalizeChatNumber(raw);
    if (!n) warnings.push(`${name} is not a phone number; that sign-in is off`);
    return n;
  };
  return {
    jwtSecret,
    policy,
    session: {
      issuer: opts.realm.issuer,
      audience: opts.realm.audience,
      jwtSecret,
      policy: policy.session,
      store: opts.store ?? revocationStoreFromEnv(e),
    },
    custody,
    keys: custody ? createCustodyKeys(custody) : null,
    custodyError,
    signer,
    signerPubkey,
    oidcProviders: oidc.providers,
    email: opts.email?.transport ?? null,
    telegram: {
      // .trim() guards against a trailing newline pasted into the env var: a
      // non-empty-but-wrong secret would otherwise fail as invalid_client.
      clientId: (e.TELEGRAM_OIDC_CLIENT_ID || "").trim(),
      clientSecret: (e.TELEGRAM_OIDC_CLIENT_SECRET || "").trim(),
      callbackOrigin: (e.TELEGRAM_OIDC_CALLBACK_ORIGIN || "")
        .trim()
        .replace(/\/$/, ""),
    },
    chatLogin: {
      whatsapp: chatNumber("WHATSAPP_LOGIN_NUMBER"),
      signal: chatNumber("SIGNAL_LOGIN_NUMBER"),
    },
    warnings,
  };
}

/**
 * Can this server finish a custodial sign-in? Derived custody needs its
 * KeyCustody; signer custody needs the signer. Never one for the other.
 */
export function custodyReady(ctx: AuthContext): boolean {
  return ctx.policy.keyCustody === "signer" ? !!ctx.signer : !!ctx.custody;
}

/**
 * Can this server finish a chat sign-in on `app`? It needs the bot's number
 * and DERIVED custody: the seal key the bot writes under, and the very
 * member key the bot uses for the account (a signer would mint another).
 */
export function chatLoginReady(
  ctx: AuthContext,
  app: "whatsapp" | "signal",
): boolean {
  return (
    !!ctx.chatLogin?.[app] &&
    !!ctx.custody &&
    ctx.policy.keyCustody === "derived" &&
    !!ctx.jwtSecret
  );
}

/** What the sign-in screen may know. */
export function publicConfigOf(ctx: AuthContext): PublicAuthConfig {
  const custodial = custodyReady(ctx) && !!ctx.jwtSecret;
  return publicAuthConfig(ctx.policy, {
    telegram: custodial && !!ctx.telegram.clientId,
    email: custodial && !!ctx.email,
    oidcProviders: custodial ? ctx.oidcProviders : [],
    whatsapp: chatLoginReady(ctx, "whatsapp"),
    signal: chatLoginReady(ctx, "signal"),
  });
}
