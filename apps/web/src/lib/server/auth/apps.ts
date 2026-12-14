// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// "Sign in with Holons" for other apps (KronOS, KairOS…): an app that has no
// key of the person's asks this server's tenant signer to sign for them. The
// person's key never leaves the signer; the app gets a NIP-46 connection for
// a client key it made itself, and the grant ends with this session's.
//
//   app:     clientKey, verifier = random; challenge = b64url(sha256(verifier))
//   browser: /apps/connect?app=<id>&redirect_uri=<uri>&challenge=<c>&state=<s>
//   person:  signs in here, sees which app asks, and allows it
//   server:  → <redirect_uri>?holons_code=<sealed>&state=<s>
//   app:     POST /api/auth/app/token {app, redirectUri, code, verifier, clientPubkey}
//            → { bunker, pubkey, expiresAt }   (the signer authorized clientPubkey)
//
// The apps are named by the deploy (HOLONS_APP_CLIENTS), each with the exact
// redirect URIs it may return to, so a link can never send a code elsewhere.
// The client key is named only at the exchange, by whoever holds the
// verifier: a forged link that a person allows still sends its code to the
// real app, which never asked and drops it. The code is sealed (A256GCM, a
// key derived from AUTH_JWT_SECRET for this use alone, so a native-app
// handoff and an app code never open each other), lives two minutes, and
// carries the session it was made in, which must still be live to redeem it.

import { createHash, timingSafeEqual } from "node:crypto";
import { CompactEncrypt, compactDecrypt } from "jose";

/** One app this deploy lets sign in with Holons. */
export interface AppClient {
  id: string;
  /** Shown on the consent page: "Allow <name> to act as you?" */
  name: string;
  /** Exact redirect URIs (origin + path; no query, no fragment). */
  redirects: string[];
}

const APP_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * `HOLONS_APP_CLIENTS`, a JSON object:
 *   {"kronos":{"name":"KronOS","redirects":["https://kronos.example.org/"]}}
 * Entries that do not parse are left out (and logged), never guessed at.
 */
export function parseAppClients(
  raw: string | undefined,
): Map<string, AppClient> {
  const out = new Map<string, AppClient>();
  if (!raw?.trim()) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.error(
      "[auth] HOLONS_APP_CLIENTS is not JSON; no app may sign in with Holons",
    );
    return out;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return out;
  for (const [id, v] of Object.entries(parsed as Record<string, unknown>)) {
    const e = v as { name?: unknown; redirects?: unknown };
    const redirects = Array.isArray(e?.redirects)
      ? e.redirects.map(normalRedirect).filter((r): r is string => !!r)
      : [];
    if (
      !APP_ID.test(id) ||
      typeof e?.name !== "string" ||
      !e.name.trim() ||
      !redirects.length
    ) {
      console.error(
        `[auth] HOLONS_APP_CLIENTS: entry "${id}" left out (needs a name and redirects)`,
      );
      continue;
    }
    out.set(id, { id, name: e.name.trim().slice(0, 80), redirects });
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
  if (u.protocol === "https:" || u.protocol === "http:")
    return u.origin + u.pathname;
  // An app's own scheme (kronos://auth): kept as written.
  return /^[a-z][a-z0-9+.-]*:\/\/[^?#]*$/.test(raw) ? raw : null;
}

/** The app and its redirect, when both are configured; else null. */
export function appRedirect(
  clients: Map<string, AppClient>,
  appId: unknown,
  redirectUri: unknown,
): { app: AppClient; redirect: string } | null {
  if (typeof appId !== "string") return null;
  const app = clients.get(appId);
  const redirect = normalRedirect(redirectUri);
  if (!app || !redirect || redirect !== redirectUri) return null;
  return app.redirects.includes(redirect) ? { app, redirect } : null;
}

/** The origins the apps' pages run on: the ones /api/auth/app/token answers CORS for. */
export function appOrigins(clients: Map<string, AppClient>): Set<string> {
  const out = new Set<string>();
  for (const app of clients.values())
    for (const r of app.redirects) {
      try {
        const u = new URL(r);
        if (u.protocol === "https:" || u.protocol === "http:")
          out.add(u.origin);
      } catch {
        /* not a URL */
      }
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

/** Lifetime of a code, seconds. */
export const APP_CODE_TTL_S = 120;

const keyOf = (jwtSecret: string) =>
  new Uint8Array(
    createHash("sha256").update(`holons-app-code:${jwtSecret}`).digest(),
  );

interface CodePayload {
  /** The session the person allowed the app in. */
  tok: string;
  app: string;
  ruri: string;
  chal: string;
  cexp: number;
}

/** Seal the person's consent for the trip back to the app. */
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
  };
  return new CompactEncrypt(new TextEncoder().encode(JSON.stringify(payload)))
    .setProtectedHeader({ alg: "dir", enc: "A256GCM", cty: "holons-app-code" })
    .encrypt(keyOf(jwtSecret));
}

/**
 * Redeem a code: the session token it was made in, when the code is intact,
 * fresh, for this app and redirect, and the verifier matches; else null.
 */
export async function openAppCode(
  code: unknown,
  want: { app: string; redirect: string; verifier: unknown },
  jwtSecret: string,
  now = Math.floor(Date.now() / 1000),
): Promise<string | null> {
  if (!jwtSecret || typeof code !== "string" || !code || code.length > 8192)
    return null;
  if (typeof want.verifier !== "string" || !VERIFIER.test(want.verifier))
    return null;
  let p: CodePayload;
  try {
    const { plaintext } = await compactDecrypt(code, keyOf(jwtSecret));
    p = JSON.parse(new TextDecoder().decode(plaintext));
  } catch {
    return null;
  }
  if (typeof p?.tok !== "string" || typeof p.chal !== "string") return null;
  if (!(p.cexp >= now) || p.app !== want.app || p.ruri !== want.redirect)
    return null;
  const a = Buffer.from(p.chal);
  const b = Buffer.from(challengeOf(want.verifier));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return p.tok;
}

/** Where the browser goes after Allow (or Cancel, with `error`). */
export function appReturnUrl(
  redirect: string,
  params: { code?: string; error?: string; state: string },
): string {
  const q = new URLSearchParams();
  if (params.code) q.set("holons_code", params.code);
  if (params.error) q.set("holons_error", params.error);
  q.set("state", params.state);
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
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}
