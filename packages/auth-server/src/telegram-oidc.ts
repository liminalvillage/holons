// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Telegram sign-in over OpenID Connect, for every Holons server.
//
// Telegram runs a standard OIDC provider at https://oauth.telegram.org (set up
// via BotFather → Bot Settings → Web Login, which issues a client_id +
// client_secret). We use the Authorization Code flow with PKCE:
//   1. /login redirects the browser to Telegram's authorization_endpoint,
//   2. Telegram redirects back to /callback with an auth code,
//   3. the server exchanges the code (client_secret_post) for an id_token,
//   4. verifies the id_token signature against Telegram's JWKS,
//   5. and mints its own session cookie.
//
// This file holds only Telegram's provider quirks (fixed endpoints, the
// non-standard `id` claim, literal "+" in scope). It reads no env and sets no
// cookie: the app passes its client id/secret in and owns the session.
//
// Discovery: https://oauth.telegram.org/.well-known/openid-configuration

import { createHash, randomBytes } from "node:crypto";
import { jwtVerify, createRemoteJWKSet } from "jose";

/** Who Telegram says signed in. `id` is the numeric Bot-API user id. */
export interface TelegramProfile {
  id: string;
  first_name?: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
}

// ---------------------------------------------------------------------------
// PKCE
// ---------------------------------------------------------------------------

/** A PKCE verifier and its S256 challenge. */
export function generatePkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** Opaque random value (state / nonce) bound to the browser via a cookie. */
export function generateState(): string {
  return randomBytes(16).toString("base64url");
}

// --- Telegram OIDC provider (from the discovery document) ---
const TG_ISSUER = "https://oauth.telegram.org";
const TG_AUTH_ENDPOINT = "https://oauth.telegram.org/auth";
const TG_TOKEN_ENDPOINT = "https://oauth.telegram.org/token";
const TG_JWKS_URI = "https://oauth.telegram.org/.well-known/jwks.json";
const TG_JWKS = createRemoteJWKSet(new URL(TG_JWKS_URI));
export const OIDC_SCOPE = "openid profile";

// ---------------------------------------------------------------------------
// Authorization request
// ---------------------------------------------------------------------------

/** Build the Telegram authorization URL the browser is redirected to. */
export function buildAuthorizationUrl(opts: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scope?: string;
}): string {
  const u = new URL(TG_AUTH_ENDPOINT);
  u.searchParams.set("client_id", opts.clientId);
  u.searchParams.set("redirect_uri", opts.redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", opts.scope ?? OIDC_SCOPE);
  u.searchParams.set("state", opts.state);
  u.searchParams.set("code_challenge", opts.codeChallenge);
  u.searchParams.set("code_challenge_method", "S256");
  // Telegram's scope parser treats "+" literally, so a "+"-encoded space breaks
  // the openid scope (the token response then omits id_token). URLSearchParams
  // encodes spaces as "+", so force "%20". Other params are base64url/digits/a
  // URL with no literal spaces, so this only rewrites the scope separator.
  return u.toString().replace(/\+/g, "%20");
}

// ---------------------------------------------------------------------------
// Code exchange + id_token verification
// ---------------------------------------------------------------------------

/**
 * Exchange an authorization code for an id_token, verify it against Telegram's
 * JWKS, and return the trusted profile. Throws on any failure.
 */
export async function exchangeCodeForProfile(opts: {
  code: string;
  redirectUri: string;
  codeVerifier: string;
  clientId: string;
  clientSecret: string;
}): Promise<TelegramProfile> {
  // client_secret_post: credentials in the form body. Telegram lists
  // client_secret_basic as supported too, but in practice rejects it with
  // invalid_client — the working flow passes client_id/secret in the body.
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: opts.code,
    redirect_uri: opts.redirectUri,
    code_verifier: opts.codeVerifier,
    client_id: opts.clientId,
    client_secret: opts.clientSecret,
  });

  const res = await fetch(TG_TOKEN_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body,
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(
      `Token exchange failed (${res.status}): ${detail.slice(0, 200)}`,
    );
  }

  const tokens = (await res.json()) as {
    id_token?: string;
    error?: string;
    error_description?: string;
  };
  if (!tokens.id_token) {
    const detail = tokens.error
      ? `${tokens.error}${tokens.error_description ? `: ${tokens.error_description}` : ""}`
      : `fields: ${Object.keys(tokens).join(", ")}`;
    throw new Error(`Token response has no id_token (${detail})`);
  }

  return verifyIdToken(tokens.id_token, opts.clientId);
}

/** Verify a Telegram id_token signature + iss/aud and map OIDC claims. */
export async function verifyIdToken(
  idToken: string,
  clientId: string,
): Promise<TelegramProfile> {
  const { payload } = await jwtVerify(idToken, TG_JWKS, {
    issuer: TG_ISSUER,
    audience: clientId,
  });
  // Telegram's id_token carries the numeric Bot-API user id in a non-standard
  // `id` claim; the standard `sub` is a separate opaque subject identifier.
  // We namespace each holon by the Telegram user id (so it matches the user's
  // pre-existing data and the bot's view of them), so read `id` — never `sub`.
  // A token without `id` signs nobody in: `sub` is another number space, and
  // one that happened to be numeric would be someone else's Telegram id (and,
  // where keys are imported by Telegram id, someone else's key).
  const telegramId = payload.id as string | number | undefined;
  if (telegramId == null || !/^\d+$/.test(String(telegramId)))
    throw new Error("id_token carries no Telegram user id");
  return {
    id: String(telegramId),
    // OIDC `profile` scope: name (full), preferred_username, picture.
    first_name: (payload.name as string | undefined) ?? undefined,
    username: (payload.preferred_username as string | undefined) ?? undefined,
    photo_url: (payload.picture as string | undefined) ?? undefined,
  };
}
