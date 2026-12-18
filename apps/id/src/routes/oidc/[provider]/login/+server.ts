// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET or POST /oidc/<provider>/login — start Authorization Code + PKCE with a
// configured OpenID provider (google, microsoft, …). Verifier, state and
// nonce ride in short-lived httpOnly cookies. POSTed (a form on /account) it
// adds the provider to the account already signed in, instead of signing in
// with it.

import { error, redirect } from "@sveltejs/kit";
import type { RequestEvent, RequestHandler } from "./$types";
import {
  buildOidcAuthorizationUrl,
  discover,
  generatePkce,
  generateState,
  transientCookieOptions,
} from "@holons/auth-server";
import { isMethodAllowed } from "@holons/core/auth";
import { idContext, ready } from "$lib/server/context";
import { rememberTrip } from "$lib/server/provider";

const start = async ({ url, params, cookies }: RequestEvent, link: boolean) => {
  const ctx = idContext();
  const provider = ctx.auth.oidcProviders.find((p) => p.id === params.provider);
  if (!provider || !isMethodAllowed(ctx.auth.policy, "oidc"))
    error(404, "Unknown sign-in provider");
  if (!ready(ctx)) error(503, "Sign-in is not available right now");

  let endpoint: string;
  try {
    endpoint = (await discover(provider)).authorization_endpoint;
  } catch (e) {
    console.error("[id] OIDC discovery failed:", e);
    error(502, `${provider.label} sign-in is unavailable right now`);
  }

  const { verifier, challenge } = generatePkce();
  const state = generateState();
  const nonce = generateState();
  const opts = transientCookieOptions(url.protocol === "https:");
  cookies.set("oidc_verifier", verifier, opts);
  cookies.set("oidc_state", `${provider.id}:${state}`, opts);
  cookies.set("oidc_nonce", nonce, opts);
  await rememberTrip(cookies, url, ctx, link);

  redirect(
    303,
    buildOidcAuthorizationUrl({
      endpoint,
      clientId: provider.clientId,
      redirectUri: `${url.origin}/oidc/${provider.id}/callback`,
      scope: provider.scope,
      state,
      nonce,
      codeChallenge: challenge,
    }),
  );
};

/** Sign in with it. */
export const GET: RequestHandler = (event) => start(event, false);
/**
 * Add it to the account signed in here: only by a form posted from this
 * site (SvelteKit refuses a cross-site form post).
 */
export const POST: RequestHandler = (event) => start(event, true);
