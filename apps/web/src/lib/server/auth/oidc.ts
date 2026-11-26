// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The network half of OpenID Connect sign-in: PKCE, discovery, the
// Authorization Code exchange and id_token signature verification.
// Provider config and the identity rule (issuer, subject claim, email
// domains) live in @holons/core/auth — this file only moves bytes.
//
// Telegram's OIDC quirks (non-standard `id` claim, literal "+" in scope)
// stay in ../telegramAuth.ts; it reuses the PKCE helpers from here.

import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import type { OidcProviderConfig } from "@holons/core/auth";

/** Generate a PKCE verifier and its S256 challenge. */
export function generatePkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** Opaque random value (state / nonce) bound to the browser via a cookie. */
export function generateState(): string {
  return randomBytes(16).toString("base64url");
}

export interface OidcDiscovery {
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

type FetchFn = typeof fetch;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const discoveryCache = new Map<string, { at: number; doc: OidcDiscovery }>();
const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

/** Fetch (and cache for an hour) a provider's discovery document. */
export async function discover(
  provider: OidcProviderConfig,
  fetchFn: FetchFn = fetch,
): Promise<OidcDiscovery> {
  const hit = discoveryCache.get(provider.discoveryUrl);
  if (hit && Date.now() - hit.at < DISCOVERY_TTL_MS) return hit.doc;
  const res = await fetchFn(provider.discoveryUrl, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok)
    throw new Error(`OIDC discovery failed for ${provider.id} (${res.status})`);
  const doc = (await res.json()) as Partial<OidcDiscovery>;
  for (const k of [
    "authorization_endpoint",
    "token_endpoint",
    "jwks_uri",
  ] as const) {
    if (typeof doc[k] !== "string" || !doc[k]!.startsWith("https://")) {
      throw new Error(`OIDC discovery for ${provider.id}: bad ${k}`);
    }
  }
  const clean = doc as OidcDiscovery;
  discoveryCache.set(provider.discoveryUrl, { at: Date.now(), doc: clean });
  return clean;
}

/** Build the authorization redirect. */
export function buildOidcAuthorizationUrl(opts: {
  endpoint: string;
  clientId: string;
  redirectUri: string;
  scope: string;
  state: string;
  nonce: string;
  codeChallenge: string;
}): string {
  const u = new URL(opts.endpoint);
  u.searchParams.set("client_id", opts.clientId);
  u.searchParams.set("redirect_uri", opts.redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", opts.scope);
  u.searchParams.set("state", opts.state);
  u.searchParams.set("nonce", opts.nonce);
  u.searchParams.set("code_challenge", opts.codeChallenge);
  u.searchParams.set("code_challenge_method", "S256");
  return u.toString();
}

/**
 * Exchange the code, verify the id_token signature (provider JWKS), audience,
 * expiry and nonce. Returns the raw claims; the caller applies core's
 * `acceptIdTokenClaims` for issuer + subject + domain rules (the issuer may be
 * a per-tenant template, so it is checked there, not here).
 */
export async function exchangeOidcCode(opts: {
  provider: OidcProviderConfig;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  nonce: string;
  fetchFn?: FetchFn;
}): Promise<JWTPayload> {
  const fetchFn = opts.fetchFn ?? fetch;
  const doc = await discover(opts.provider, fetchFn);
  const res = await fetchFn(doc.token_endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: opts.code,
      redirect_uri: opts.redirectUri,
      code_verifier: opts.codeVerifier,
      client_id: opts.provider.clientId,
      client_secret: opts.provider.clientSecret,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `Token exchange failed (${res.status}): ${detail.slice(0, 200)}`,
    );
  }
  const tokens = (await res.json()) as { id_token?: string; error?: string };
  if (!tokens.id_token)
    throw new Error(`Token response has no id_token (${tokens.error ?? "?"})`);

  let jwks = jwksCache.get(doc.jwks_uri);
  if (!jwks) {
    jwks = createRemoteJWKSet(new URL(doc.jwks_uri));
    jwksCache.set(doc.jwks_uri, jwks);
  }
  const { payload } = await jwtVerify(tokens.id_token, jwks, {
    audience: opts.provider.clientId,
  });
  if (payload.nonce !== opts.nonce) throw new Error("id_token nonce mismatch");
  return payload;
}
