// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Holons ID for apps (KronOS, KairOS, the MCP server…): an app sends the
// person to Holons ID to sign in, and gets back what it needs to act as
// them. The round trip is OAuth's Authorization Code with PKCE, under its
// standard names, plus one thing OAuth has no word for: the app names a
// CLIENT KEY it made, and what comes back is bound to that key.
//
//   app:     clientKey, verifier = random; challenge = b64url(sha256(verifier))
//   browser: /authorize?client_id=<id>&redirect_uri=<uri>&response_type=code
//              &code_challenge=<c>&code_challenge_method=S256&state=<s>
//   person:  signs in (email code, Google, …); an app that is not ours also
//            asks to be allowed
//   server:  → <redirect_uri>?code=<sealed>&state=<s>     (or ?error=…&state=<s>)
//   app:     POST /token {client_id, redirect_uri, code, code_verifier, client_pubkey}
//
// What /token answers depends on the app (`custody`):
//
//   device   our own apps: the account's key, sealed to the client key
//            (`@holons/core/auth` `openReleasedKey`). The app signs on the
//            device from then on, offline too.
//   signer   any other app: a NIP-46 connection for the client key
//            (`bunker://…`). The key stays in the signer; the grant can be
//            revoked and ends with the session.
//
// The apps are named by the deploy (HOLONS_APP_CLIENTS), each with the exact
// redirect URIs it may return to, so a link can never send a code elsewhere.
// The client key is named only at the exchange, by whoever holds the
// verifier: a forged link that a person follows still sends its code to the
// real app, which never asked and drops it. The code is sealed (A256GCM, a
// key derived from AUTH_JWT_SECRET for this use alone, so a native-app
// handoff and an app code never open each other), lives two minutes, opens
// once, and carries the session it was made in, which must still be live.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { CompactEncrypt, compactDecrypt } from "jose";
import { NATIVE_ORIGINS } from "./native.js";

/** Where an app's signatures are made. */
export type AppCustody = "device" | "signer";

/** One app this deploy lets sign in with Holons ID. */
export interface AppClient {
  id: string;
  /** Shown to the person: "Sign in to <name>". */
  name: string;
  /** Exact redirect URIs (origin + path, or an app scheme; no query, no fragment). */
  redirects: string[];
  /**
   * A phone app: its page is served from the device, and what it returns
   * through is a link the phone gives to that app (an https link the system
   * verified as the app's, or the app's own scheme). Said by the entry
   * (`"native": true`), and true of any entry that returns through a scheme.
   */
  native: boolean;
  /** `device`: the key is handed to the app, sealed. Only for our own apps. */
  custody: AppCustody;
  /** Ours: signing in is the consent. Another's: the person is asked to allow it. */
  firstParty: boolean;
  /**
   * The sign-in methods this app shows (`email`, `telegram`, an OIDC
   * provider id such as `google`); null = every one the server offers. The
   * iPhone app lists `["email"]` until Sign in with Apple is offered beside
   * the others.
   */
  methods: string[] | null;
}

const APP_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const METHOD = /^[a-z0-9][a-z0-9-]{0,31}$/;

/**
 * `HOLONS_APP_CLIENTS`, a JSON object:
 *   {"kronos":{"name":"KronOS","redirects":["https://kronos.example.org/"],
 *              "custody":"device","firstParty":true},
 *    "kronos-app":{"name":"KronOS","native":true,
 *              "redirects":["https://kronos.example.org/app/auth"],
 *              "custody":"device","firstParty":true,"methods":["email"]}}
 * An entry that does not parse is left out (and logged), never guessed at —
 * and so is one that asks for the key (`custody: device`) without being ours,
 * or that would have the key sent to an app nobody can tell from another:
 *
 * A phone lets ANY app register a scheme such as `it.rigenerativa.kronos://`,
 * so an app that returns through one cannot be told from a copy that runs
 * the same trip and redeems the code itself. For a revocable signer
 * connection the person is asked first, and that is the usual OAuth trade.
 * For the key itself it is not good enough: an app that holds the key
 * (`custody: device`) returns over https only — on a phone, a link the
 * system verified as that app's (iOS Associated Domains, Android App Links).
 * `devSchemes` lifts this for a developer's own machine, never in production.
 */
export function parseAppClients(
  raw: string | undefined,
  log: (msg: string) => void = (m) => console.error(m),
  opts: { devSchemes?: boolean } = {},
): Map<string, AppClient> {
  const out = new Map<string, AppClient>();
  if (!raw?.trim()) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    log("[auth] HOLONS_APP_CLIENTS is not JSON; no app may sign in with Holons ID");
    return out;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return out;
  for (const [id, v] of Object.entries(parsed as Record<string, unknown>)) {
    const e = (v ?? {}) as {
      name?: unknown;
      redirects?: unknown;
      custody?: unknown;
      firstParty?: unknown;
      methods?: unknown;
      native?: unknown;
    };
    const skip = (why: string) =>
      log(`[auth] HOLONS_APP_CLIENTS: entry "${id}" left out (${why})`);
    const given = Array.isArray(e.redirects) ? e.redirects : [];
    const redirects = given
      .map(normalRedirect)
      .filter((r): r is string => !!r);
    if (!APP_ID.test(id) || typeof e.name !== "string" || !e.name.trim()) {
      skip("needs a lowercase id and a name");
      continue;
    }
    // Every redirect must be usable: one silently dropped would be an app
    // that half works.
    if (!redirects.length || redirects.length !== given.length) {
      skip("needs redirects, each without a query or fragment");
      continue;
    }
    if (e.custody !== undefined && e.custody !== "device" && e.custody !== "signer") {
      skip('custody is "device" or "signer"');
      continue;
    }
    const custody: AppCustody = e.custody === "device" ? "device" : "signer";
    const firstParty = e.firstParty === true;
    if (custody === "device" && !firstParty) {
      skip("only one of our own apps (firstParty) may hold the key");
      continue;
    }
    const byScheme = redirects.some((r) => !/^https?:\/\//.test(r));
    if (custody === "device" && byScheme && !opts.devSchemes) {
      skip(
        "an app that holds the key returns over an https link the phone verifies as its own, not through a scheme any app can claim",
      );
      continue;
    }
    if (e.native !== undefined && typeof e.native !== "boolean") {
      skip("native is true or false");
      continue;
    }
    const native = e.native === true || byScheme;
    let methods: string[] | null = null;
    if (e.methods !== undefined && e.methods !== null) {
      if (
        !Array.isArray(e.methods) ||
        !e.methods.length ||
        !e.methods.every((m) => typeof m === "string" && METHOD.test(m))
      ) {
        skip("methods is a list of sign-in method ids");
        continue;
      }
      methods = [...new Set(e.methods as string[])];
    }
    out.set(id, {
      id,
      name: e.name.trim().slice(0, 80),
      redirects,
      native,
      custody,
      firstParty,
      methods,
    });
  }
  return out;
}

/** A redirect URI as compared: http(s) or an app scheme, no query or fragment. */
function normalRedirect(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.search || u.hash || u.username || u.password) return null;
  if (u.protocol === "https:") return u.origin + u.pathname;
  // Plain http only for a developer's own machine.
  if (u.protocol === "http:")
    return u.hostname === "localhost" || u.hostname === "127.0.0.1"
      ? u.origin + u.pathname
      : null;
  // An app's own scheme (it.rigenerativa.kronos://auth): kept as written.
  // Never a scheme a browser acts on by itself.
  if (/^(javascript|data|vbscript|file|blob|about|ws|wss|ftp):/i.test(raw))
    return null;
  return /^[a-z][a-z0-9+.-]*:\/\/[^?#\s]*$/.test(raw) ? raw : null;
}

/** The app and its redirect, when both are configured; else null. */
export function appRedirect(
  clients: Map<string, AppClient>,
  clientId: unknown,
  redirectUri: unknown,
): { app: AppClient; redirect: string } | null {
  if (typeof clientId !== "string") return null;
  const app = clients.get(clientId);
  const redirect = normalRedirect(redirectUri);
  if (!app || !redirect || redirect !== redirectUri) return null;
  return app.redirects.includes(redirect) ? { app, redirect } : null;
}

/** May `method` (`email`, `telegram`, an OIDC provider id) be shown to this app? */
export function appOffers(app: Pick<AppClient, "methods">, method: string): boolean {
  return !app.methods || app.methods.includes(method);
}

/**
 * The origins the apps' pages run on: the ones /token answers CORS for. A
 * phone app is served from the device (capacitor://localhost,
 * https://localhost), wherever its return link points: the site that link
 * names is not where the app's page runs, and gets no answer.
 */
export function appOrigins(clients: Map<string, AppClient>): Set<string> {
  const out = new Set<string>();
  for (const app of clients.values()) {
    if (app.native) {
      for (const o of NATIVE_ORIGINS) out.add(o);
      continue;
    }
    for (const r of app.redirects) out.add(new URL(r).origin);
  }
  return out;
}

/** A challenge is b64url(sha256(verifier)): 43 url-safe characters. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
/** A verifier: 43–128 url-safe characters (RFC 7636 §4.1). */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
/** What `state` may be: the app's own, echoed back untouched. */
const STATE = /^[A-Za-z0-9._~-]{1,128}$/;

export const isChallenge = (v: unknown): v is string =>
  typeof v === "string" && CHALLENGE.test(v);
export const isState = (v: unknown): v is string =>
  typeof v === "string" && STATE.test(v);
export const challengeOf = (verifier: string) =>
  createHash("sha256").update(verifier).digest("base64url");

/** What an app asked for at /authorize, once it holds up. */
export interface AuthorizeRequest {
  app: AppClient;
  redirect: string;
  challenge: string;
  state: string;
  /** An address to start with (`login_hint`), as the app wrote it. */
  loginHint?: string;
  /** A sign-in method the person already chose in the app (`method`). */
  method?: string;
}

export type AuthorizeVerdict =
  | { ok: true; request: AuthorizeRequest }
  /**
   * `client`: unknown app or redirect — say so on the page, and NEVER send
   * the browser to the redirect it named. Any other reason is the app's
   * mistake and goes back to its (now trusted) redirect as `error`.
   */
  | { ok: false; reason: "client" }
  | { ok: false; reason: "invalid_request"; redirect: string; state?: string };

/** Read an /authorize query. */
export function authorizeRequest(
  clients: Map<string, AppClient>,
  q: URLSearchParams,
): AuthorizeVerdict {
  const found = appRedirect(clients, q.get("client_id"), q.get("redirect_uri"));
  if (!found) return { ok: false, reason: "client" };
  const state = q.get("state");
  const challenge = q.get("code_challenge");
  if (
    q.get("response_type") !== "code" ||
    q.get("code_challenge_method") !== "S256" ||
    !isChallenge(challenge) ||
    !isState(state)
  )
    return {
      ok: false,
      reason: "invalid_request",
      redirect: found.redirect,
      ...(isState(state) ? { state } : {}),
    };
  const hint = q.get("login_hint")?.trim();
  const method = q.get("method")?.trim().toLowerCase();
  return {
    ok: true,
    request: {
      app: found.app,
      redirect: found.redirect,
      challenge,
      state,
      ...(hint && hint.length <= 254 ? { loginHint: hint } : {}),
      ...(method && METHOD.test(method) && appOffers(found.app, method)
        ? { method }
        : {}),
    },
  };
}

/** Lifetime of a code, seconds. */
export const APP_CODE_TTL_S = 120;

const keyOf = (jwtSecret: string) =>
  new Uint8Array(
    createHash("sha256").update(`holons-app-code:${jwtSecret}`).digest(),
  );

interface CodePayload {
  /** The session the person signed in to (and allowed the app in). */
  tok: string;
  app: string;
  ruri: string;
  chal: string;
  cexp: number;
  /** Names this code, to open it once. */
  jti: string;
}

/** Seal the person's sign-in for the trip back to the app. */
export async function sealAppCode(
  grant: { token: string; app: string; redirect: string; challenge: string },
  jwtSecret: string,
  now = Math.floor(Date.now() / 1000),
): Promise<string> {
  if (!jwtSecret) throw new Error("AUTH_JWT_SECRET is not configured");
  if (!isChallenge(grant.challenge))
    throw new Error("app code: malformed challenge");
  const payload: CodePayload = {
    tok: grant.token,
    app: grant.app,
    ruri: grant.redirect,
    chal: grant.challenge,
    cexp: now + APP_CODE_TTL_S,
    jti: randomBytes(16).toString("base64url"),
  };
  return new CompactEncrypt(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", cty: "holons-app-code" })
    .encrypt(keyOf(jwtSecret));
}

/** A code that opened: the session it was made in, and what names it. */
export interface OpenedAppCode {
  token: string;
  /** Burn this (`SessionRevocationStore.consume`) so the code opens once. */
  id: string;
  /** Unix seconds: how long the burn must be remembered. */
  expiresAt: number;
}

/**
 * Redeem a code: intact, fresh, for this app and redirect, and the verifier
 * matches; else null. Single use is the caller's (`id`).
 */
export async function openAppCode(
  code: unknown,
  want: { app: string; redirect: string; verifier: unknown },
  jwtSecret: string,
  now = Math.floor(Date.now() / 1000),
): Promise<OpenedAppCode | null> {
  if (!jwtSecret || typeof code !== "string" || !code || code.length > 8192)
    return null;
  if (typeof want.verifier !== "string" || !VERIFIER.test(want.verifier))
    return null;
  let p: CodePayload;
  try {
    const { plaintext, protectedHeader } = await compactDecrypt(
      code,
      keyOf(jwtSecret),
    );
    if (protectedHeader.cty !== "holons-app-code") return null;
    p = JSON.parse(new TextDecoder().decode(plaintext));
  } catch {
    return null;
  }
  if (
    typeof p?.tok !== "string" ||
    typeof p.chal !== "string" ||
    typeof p.jti !== "string" ||
    !p.jti
  )
    return null;
  if (!(p.cexp >= now) || p.app !== want.app || p.ruri !== want.redirect)
    return null;
  const a = Buffer.from(p.chal);
  const b = Buffer.from(challengeOf(want.verifier));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return { token: p.tok, id: `appcode:${p.jti}`, expiresAt: p.cexp };
}

/** Where the browser goes back to the app, with a code or an OAuth error. */
export function appReturnUrl(
  redirect: string,
  params: { code?: string; error?: string; state?: string },
): string {
  const q = new URLSearchParams();
  if (params.code) q.set("code", params.code);
  if (params.error) q.set("error", params.error);
  if (params.state) q.set("state", params.state);
  return `${redirect}?${q.toString()}`;
}

/** CORS headers for one of the apps' origins, or none. */
export function appCorsHeaders(
  origins: Set<string>,
  origin: string | null,
): Record<string, string> {
  if (!origin || !origins.has(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}
