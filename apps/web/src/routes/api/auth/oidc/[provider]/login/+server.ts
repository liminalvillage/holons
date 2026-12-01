// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /api/auth/oidc/<provider>/login — start Authorization Code + PKCE with
// a configured OIDC provider (google, microsoft, or any AUTH_OIDC_PROVIDERS
// id). PKCE verifier, state and nonce ride in short-lived httpOnly cookies.

import { rememberNativeLogin } from "$lib/server/auth/native";
import { error, redirect } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { isMethodAllowed, safeReturnTo } from "@holons/core/auth";
import { authContext, custodyReady } from "$lib/server/auth/context";
import {
  buildOidcAuthorizationUrl,
  discover,
  generatePkce,
  generateState,
} from "$lib/server/auth/oidc";
import { transientCookieOptions } from "$lib/server/auth/session";

export const GET: RequestHandler = async ({ url, params, cookies }) => {
  const ctx = authContext();
  const provider = ctx.oidcProviders.find((p) => p.id === params.provider);
  if (!provider || !isMethodAllowed(ctx.policy, "oidc"))
    error(404, "Unknown sign-in provider");
  if (!custodyReady(ctx) || !ctx.jwtSecret)
    error(500, "Sign-in is not configured on this server");

  let endpoint: string;
  try {
    endpoint = (await discover(provider)).authorization_endpoint;
  } catch (e) {
    console.error("OIDC discovery failed:", e);
    error(502, `${provider.label} sign-in is unavailable right now`);
  }

  const { verifier, challenge } = generatePkce();
  const state = generateState();
  const nonce = generateState();
  const opts = transientCookieOptions(url.protocol === "https:");
  cookies.set("oidc_verifier", verifier, opts);
  cookies.set("oidc_state", `${provider.id}:${state}`, opts);
  cookies.set("oidc_nonce", nonce, opts);
  // Started by the native app in the system browser (`?native=<challenge>`).
  rememberNativeLogin(url, cookies);
  const returnTo = safeReturnTo(url.searchParams.get("returnTo"));
  if (returnTo) cookies.set("oidc_return", returnTo, opts);

  redirect(
    302,
    buildOidcAuthorizationUrl({
      endpoint,
      clientId: provider.clientId,
      redirectUri: `${url.origin}/api/auth/oidc/${provider.id}/callback`,
      scope: provider.scope,
      state,
      nonce,
      codeChallenge: challenge,
    }),
  );
};
