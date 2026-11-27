// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The ONE place web auth reads its configuration. Routes call
// `authContext()`; nothing else reads AUTH_* / NOSTR_DERIVATION_* / OIDC env.
//
//   AUTH_JWT_SECRET              session + magic-link signing
//   KEY_CUSTODY, NOSTR_DERIVATION_SECRET[_PREVIOUS], …   → core custodyFromEnv
//   HOLONS_EDITION, AUTH_METHODS, AUTH_* policy           → core authPolicyFromEnv
//   AUTH_OIDC_PROVIDERS, AUTH_OIDC_<ID>_*                 → core oidcProvidersFromEnv
//   EMAIL_TRANSPORT, EMAIL_WEBHOOK_*                      → ./email.ts
//   AUTH_SESSION_STORE=memory|file, AUTH_SESSION_STORE_PATH
//   TELEGRAM_OIDC_CLIENT_ID / _SECRET
//   AUTH_KEY_CUSTODY=derived|signer (org default: signer)
//   SIGNER_URL, SIGNER_API_SECRET, SIGNER_PUBKEY        → the tenant NIP-46 signer
//
// Lives under $lib/server, so it is never bundled into the client.

import { env } from "$env/dynamic/private";
import {
  authPolicyFromEnv,
  createMemoryRevocationStore,
  createSignerControlClient,
  custodyFromEnv,
  oidcProvidersFromEnv,
  publicAuthConfig,
  type AuthPolicy,
  type CustodyClients,
  type EmailTransport,
  type EnvLike,
  type OidcProviderConfig,
  type PublicAuthConfig,
  type RotatingCustody,
  type SessionRevocationStore,
  type SignerControlClient,
} from "@holons/core/auth";
import { emailTransportFromEnv } from "./email";
import { createFileRevocationStore } from "./revocationFile";
import type { SessionContext } from "./session";

export interface AuthContext {
  jwtSecret: string;
  policy: AuthPolicy;
  session: SessionContext;
  /** Null when no custody is configured; `custodyError` says why if it failed. */
  custody: RotatingCustody | null;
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
  telegram: { clientId: string; clientSecret: string };
  /** Misconfigurations worth logging once (never secrets). */
  warnings: string[];
}

/**
 * KMS SDK clients the server wires in. None ship by default (no cloud SDK
 * dependency); a deployment that sets KEY_CUSTODY=aws-kms|gcp-kms registers
 * its client here at startup — see docs/identity-custody.md.
 */
const kmsClients: CustodyClients = {};
export function registerKmsClients(clients: CustodyClients): void {
  Object.assign(kmsClients, clients);
}

function storeFromEnv(e: EnvLike): SessionRevocationStore {
  const kind = (e.AUTH_SESSION_STORE || "memory").trim().toLowerCase();
  if (kind === "file") {
    const path = (e.AUTH_SESSION_STORE_PATH || "").trim();
    if (path) return createFileRevocationStore(path);
    console.warn(
      "AUTH_SESSION_STORE=file needs AUTH_SESSION_STORE_PATH; using memory",
    );
  }
  return createMemoryRevocationStore();
}

/** Pure builder (tests pass their own env + store). */
export function buildAuthContext(
  e: EnvLike,
  opts: {
    production: boolean;
    store: SessionRevocationStore;
    clients?: CustodyClients;
  },
): AuthContext {
  const warnings: string[] = [];
  const policy = authPolicyFromEnv(e);
  let custody: RotatingCustody | null = null;
  let custodyError: string | undefined;
  let signer: SignerControlClient | null = null;
  const signerPubkey = (e.SIGNER_PUBKEY || "").trim().toLowerCase() || null;
  if (policy.keyCustody === "signer") {
    // Keys live in the signer: the derivation secret is not read here.
    try {
      if (!e.SIGNER_URL)
        throw new Error(
          "AUTH_KEY_CUSTODY=signer needs SIGNER_URL, SIGNER_API_SECRET and SIGNER_PUBKEY",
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
  const mail = emailTransportFromEnv(e, { production: opts.production });
  if (mail.error) warnings.push(mail.error);
  const jwtSecret = (e.AUTH_JWT_SECRET || "").trim();
  return {
    jwtSecret,
    policy,
    session: { jwtSecret, policy: policy.session, store: opts.store },
    custody,
    custodyError,
    signer,
    signerPubkey,
    oidcProviders: oidc.providers,
    email: mail.transport,
    telegram: {
      clientId: (e.TELEGRAM_OIDC_CLIENT_ID || "").trim(),
      clientSecret: (e.TELEGRAM_OIDC_CLIENT_SECRET || "").trim(),
    },
    warnings,
  };
}

let store: SessionRevocationStore | null = null;
let warned = false;

/** The server's auth context (the revocation store is a process singleton). */
export function authContext(): AuthContext {
  const e = env as EnvLike;
  store ??= storeFromEnv(e);
  const ctx = buildAuthContext(e, {
    production: import.meta.env.PROD,
    store,
    clients: kmsClients,
  });
  if (!warned && ctx.warnings.length) {
    warned = true;
    for (const w of ctx.warnings) console.warn(`[auth] ${w}`);
  }
  return ctx;
}

/**
 * Can this server finish a custodial sign-in? Derived custody needs its
 * KeyCustody; signer custody needs the signer. Never one for the other.
 */
export function custodyReady(ctx: AuthContext): boolean {
  return ctx.policy.keyCustody === "signer" ? !!ctx.signer : !!ctx.custody;
}

/** What the sign-in screen may know. */
export function publicConfigOf(ctx: AuthContext): PublicAuthConfig {
  const custodial = custodyReady(ctx) && !!ctx.jwtSecret;
  return publicAuthConfig(ctx.policy, {
    telegram: custodial && !!ctx.telegram.clientId,
    email: custodial && !!ctx.email,
    oidcProviders: custodial ? ctx.oidcProviders : [],
  });
}
