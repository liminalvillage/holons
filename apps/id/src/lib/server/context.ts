// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Holons ID's configuration, read once. Everything about sign-in comes from
// the shared builder (@holons/auth-server `buildAuthContext`, where each
// variable is documented); this file adds what is the ID service's own:
//
//   - keys ALWAYS live in the signer (KEY_CUSTODY is pinned): an account is
//     a key in the vault, and this server never derives or stores one;
//   - its secrets and its store go by their OWN names, and must not be
//     another Holons server's. Whoever can mint an ID session, or call the
//     ID signer, can ask for any account's key: sharing either secret with
//     the Business site, the kiosk or a bot would make a break-in there a
//     break-in here.
//       ID_JWT_SECRET           signs ID sessions (never AUTH_JWT_SECRET's value)
//       ID_SIGNER_URL           the ID signer's control API
//       ID_SIGNER_API_SECRET    its HMAC secret (never another signer's)
//       ID_SIGNER_PUBKEY        its key: brought keys are sealed to it
//       ID_SESSION_STORE_PATH   revocations, spent codes and guess counts,
//                               on disk. Required in production: in memory
//                               a restart would forget every sign-out.
//   - HOLONS_APP_CLIENTS      the apps that may sign people in here
//   - ID_RELAYS               relays named in a key's DID document
//                             (default: HOLOSPHERE_RELAYS)
//   - ID_NAME                 what the service calls itself (default "Holons ID")
//   - WHATSAPP_LOGIN_NUMBER / SIGNAL_LOGIN_NUMBER   the bots' numbers: sign in
//                             with that app (./chat.ts). The bots' confirmations
//                             are read where they write them: HOLOSPHERE_RELAYS
//                             and HOLONS_APP, as the bots read them.
//   - CHAT_LOGIN_AUTHORS      optional: the bots' public keys (hex, commas).
//                             Then only their records are read at all.
//
// Lives under $lib/server, so it is never bundled into the client.

import { env } from "$env/dynamic/private";
import {
  appOrigins,
  buildAuthContext,
  createChatLoginLimits,
  createRateLimiter,
  type ChatLoginLimits,
  custodyReady,
  emailTransportFromEnv,
  parseAppClients,
  revocationStoreFromEnv,
  type AppClient,
  type AuthContext,
  type RateLimiter,
} from "@holons/auth-server";
import {
  chatRelaysFromEnv,
  signerSharedCustody,
  withRotation,
  type EnvLike,
  type RotatingCustody,
  type SignerControlClient,
} from "@holons/core/auth";

export const SESSION_COOKIE = "holons_id";

export interface IdContext {
  auth: AuthContext;
  name: string;
  clients: Map<string, AppClient>;
  /** Origins /token and /config answer CORS for. */
  origins: Set<string>;
  relays: string[];
  /** Why nobody may sign in yet (a secret shared or missing, no store). */
  problems: string[];
  /** Sign-in with a chat app (./chat.ts). */
  chat: {
    /** The two chat sign-in keys, asked of the signer; null when no bot number is set. */
    custody: RotatingCustody | null;
    /** Where the bots write their confirmations. */
    relays: string[];
    appName: string;
    /** The bots' public keys, when pinned (CHAT_LOGIN_AUTHORS); else any. */
    authors: string[];
  };
  limits: {
    /** Codes mailed, per caller and per address. */
    sendByIp: RateLimiter;
    sendByAddress: RateLimiter;
    /** Codes tried, per caller (a ticket has its own count). */
    tryByIp: RateLimiter;
    tokenByIp: RateLimiter;
    keyByIp: RateLimiter;
    /** Passkey links and sign-ins, per caller. */
    passkeyByIp: RateLimiter;
    /** Chat sign-in: codes per caller, polls per sign-in (auth-server). */
    chat: ChatLoginLimits;
  };
}

const TEN_MIN = 10 * 60 * 1000;

/** Pure builder: tests pass their own env. */
export function buildIdContext(
  raw: EnvLike,
  opts: { production: boolean },
): IdContext {
  const own = (name: string) => (raw[name] || "").trim();
  const problems: string[] = [];
  const jwt = own("ID_JWT_SECRET");
  if (!jwt) problems.push("ID_JWT_SECRET is not set");
  else if (jwt === own("AUTH_JWT_SECRET"))
    problems.push(
      "ID_JWT_SECRET has the value of AUTH_JWT_SECRET: give Holons ID a secret no other server holds",
    );
  const signerSecret = own("ID_SIGNER_API_SECRET");
  if (!signerSecret || !own("ID_SIGNER_URL"))
    problems.push("ID_SIGNER_URL and ID_SIGNER_API_SECRET are not both set");
  else if (signerSecret === own("SIGNER_API_SECRET"))
    problems.push(
      "ID_SIGNER_API_SECRET has the value of SIGNER_API_SECRET: Holons ID needs a signer of its own",
    );
  const storePath = own("ID_SESSION_STORE_PATH");
  if (!storePath && opts.production)
    problems.push(
      "ID_SESSION_STORE_PATH is not set: without it a restart forgets sign-outs, removed sign-ins and spent codes",
    );
  const sound = problems.length === 0;
  const e: EnvLike = {
    ...raw,
    KEY_CUSTODY: "signer",
    AUTH_JWT_SECRET: sound ? jwt : "",
    SIGNER_URL: own("ID_SIGNER_URL"),
    SIGNER_API_SECRET: sound ? signerSecret : "",
    SIGNER_PUBKEY: own("ID_SIGNER_PUBKEY"),
    AUTH_SESSION_STORE_PATH: storePath,
  };
  const auth = buildAuthContext(e, {
    realm: { issuer: "holons-id", audience: "holons-id" },
    // The community policy: people stay signed in, every method may be on.
    edition: "community",
    store: revocationStoreFromEnv(e),
    email: emailTransportFromEnv(e, { production: opts.production }),
  });
  const clients = parseAppClients(e.HOLONS_APP_CLIENTS, undefined, {
    // A developer's simulator has no verified link to return over.
    devSchemes: !opts.production && e.ID_DEV_APP_SCHEMES === "1",
  });
  const relays = (
    e.ID_RELAYS ||
    e.HOLOSPHERE_RELAYS ||
    e.VITE_HOLOSPHERE_RELAYS ||
    ""
  )
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);
  // The chat sign-in keys come from the bots' master secret, which only the
  // signer holds: this custody asks the signer for those two keys and can
  // derive nothing (@holons/core/auth signer-shared.ts).
  const chatNumbers = !!(auth.chatLogin.whatsapp || auth.chatLogin.signal);
  let chatCustody: RotatingCustody | null = null;
  if (sound && chatNumbers) {
    try {
      chatCustody = withRotation(
        signerSharedCustody({
          url: own("ID_SIGNER_URL"),
          secret: signerSecret,
        }),
      );
    } catch (err) {
      auth.warnings.push(
        `chat sign-in is off: ${(err as Error)?.message ?? err}`,
      );
    }
  }
  const where = chatRelaysFromEnv(e);
  return {
    auth,
    chat: { custody: chatCustody, ...where },
    name: (e.ID_NAME || "").trim() || "Holons ID",
    clients,
    origins: appOrigins(clients),
    relays,
    problems,
    limits: {
      sendByIp: createRateLimiter({ limit: 12, windowMs: TEN_MIN }),
      sendByAddress: createRateLimiter({ limit: 4, windowMs: TEN_MIN }),
      tryByIp: createRateLimiter({ limit: 40, windowMs: TEN_MIN }),
      tokenByIp: createRateLimiter({ limit: 60, windowMs: TEN_MIN }),
      keyByIp: createRateLimiter({ limit: 10, windowMs: TEN_MIN }),
      passkeyByIp: createRateLimiter({ limit: 30, windowMs: TEN_MIN }),
      chat: createChatLoginLimits(),
    },
  };
}

let cached: IdContext | null = null;

export function idContext(): IdContext {
  if (cached) return cached;
  cached = buildIdContext(env as EnvLike, { production: import.meta.env.PROD });
  for (const p of cached.problems) console.error(`[id] sign-in is off: ${p}`);
  for (const w of cached.auth.warnings) console.warn(`[id] ${w}`);
  if (!cached.clients.size)
    console.warn(
      "[id] HOLONS_APP_CLIENTS names no app: nobody can sign in to one",
    );
  return cached;
}

/** Can anyone sign in at all? Needs the session secret and the signer. */
export function ready(
  ctx: IdContext,
): ctx is IdContext & { auth: AuthContext & { signer: SignerControlClient } } {
  return (
    ctx.problems.length === 0 &&
    !!ctx.auth.jwtSecret &&
    custodyReady(ctx.auth) &&
    !!ctx.auth.signer
  );
}
