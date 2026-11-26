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
//
// Lives under $lib/server, so it is never bundled into the client.

import { env } from "$env/dynamic/private";
import {
  authPolicyFromEnv,
  createMemoryRevocationStore,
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
  try {
    custody = custodyFromEnv(e, opts.clients ?? {});
  } catch (err) {
    custodyError = err instanceof Error ? err.message : String(err);
    warnings.push(custodyError);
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

/** What the sign-in screen may know. */
export function publicConfigOf(ctx: AuthContext): PublicAuthConfig {
  const custodial = !!ctx.custody && !!ctx.jwtSecret;
  return publicAuthConfig(ctx.policy, {
    telegram: custodial && !!ctx.telegram.clientId,
    email: custodial && !!ctx.email,
    oidcProviders: custodial ? ctx.oidcProviders : [],
  });
}
