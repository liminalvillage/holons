// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /api/auth/oidc/<provider>/callback — finish the OIDC flow: check state,
// exchange the code, verify the id_token (signature, audience, nonce), apply
// core's identity rule (issuer, stable subject claim, org email domains) and
// set the session cookie for `oidc:<iss|sub>`. The client then restores via
// /api/auth/session and receives its custodial signing key.

import { error, redirect } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import {
  acceptIdTokenClaims,
  isMethodAllowed,
  safeReturnTo,
  type OidcIdentity,
} from "@holons/core/auth";
import { authContext } from "$lib/server/auth/context";
import {
  nativeFailureUrl,
  nativeReturnUrl,
  rememberNativeLogin,
  takeNativeLogin,
} from "$lib/server/auth/native";
import { exchangeOidcCode } from "$lib/server/auth/oidc";
import {
  mintSession,
  sessionCookieOptions,
  SESSION_COOKIE,
} from "$lib/server/auth/session";

export const GET: RequestHandler = async ({ url, params, cookies }) => {
  const ctx = authContext();
  const provider = ctx.oidcProviders.find((p) => p.id === params.provider);
  const savedState = cookies.get("oidc_state");
  const verifier = cookies.get("oidc_verifier");
  const nonce = cookies.get("oidc_nonce");
  const savedReturnTo = cookies.get("oidc_return");
  for (const c of ["oidc_state", "oidc_verifier", "oidc_nonce", "oidc_return"])
    cookies.delete(c, { path: "/" });
  const native = takeNativeLogin(cookies);

  if (!provider || !isMethodAllowed(ctx.policy, "oidc"))
    error(404, "Unknown sign-in provider");
  const oauthError = url.searchParams.get("error");
  if (oauthError && native) redirect(303, nativeFailureUrl(oauthError));
  if (oauthError) error(401, `${provider.label} sign-in error: ${oauthError}`);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) error(400, "Sign-in callback: missing code or state");
  if (!savedState || !verifier || !nonce) {
    error(
      400,
      "Sign-in callback: login cookies were not sent back. Start a fresh sign-in from the button.",
    );
  }
  if (savedState !== `${provider.id}:${state}`)
    error(400, "Sign-in callback: state mismatch — start a fresh sign-in.");

  let identity: OidcIdentity;
  try {
    const claims = await exchangeOidcCode({
      provider,
      code,
      redirectUri: `${url.origin}/api/auth/oidc/${provider.id}/callback`,
      codeVerifier: verifier,
      nonce,
    });
    const verdict = acceptIdTokenClaims(provider, claims, {
      emailDomains: ctx.policy.emailDomains,
    });
    if (!verdict.ok) throw new Error(verdict.reason);
    identity = verdict.identity;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    console.error(`OIDC sign-in via ${provider.id} failed:`, reason);
    error(401, `${provider.label} sign-in failed: ${reason}`);
  }

  const { token, expiresAt } = await mintSession(
    {
      kind: "custodial",
      provider: "oidc",
      subject: identity.subject,
      providerId: provider.id,
      profile: {
        name: identity.name,
        email: identity.email,
        picture: identity.picture,
      },
    },
    ctx.session,
  );
  cookies.set(
    SESSION_COOKIE,
    token,
    sessionCookieOptions(url.protocol === "https:", expiresAt),
  );
  // The native app started this login: the session goes back into the app.
  if (native)
    redirect(
      303,
      await nativeReturnUrl(native, { token, expiresAt }, ctx.jwtSecret),
    );
  redirect(303, safeReturnTo(savedReturnTo) ?? "/");
};
