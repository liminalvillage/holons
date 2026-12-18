// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /oidc/<provider>/callback — finish the round trip: check state,
// exchange the code, verify the id_token (signature, audience, nonce), apply
// core's identity rule, and decide what the token PROVES about an address
// (core joining.ts): Google vouches for the addresses it runs, nobody else
// does. The session carries that verdict, never the raw claim.

import { error } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { exchangeOidcCode } from "@holons/auth-server";
import {
  acceptIdTokenClaims,
  isMethodAllowed,
  provenByOidc,
  type OidcIdentity,
} from "@holons/core/auth";
import { idContext, ready } from "$lib/server/context";
import { arrive } from "$lib/server/provider";

export const GET: RequestHandler = async ({ url, params, cookies }) => {
  const ctx = idContext();
  const provider = ctx.auth.oidcProviders.find((p) => p.id === params.provider);
  const savedState = cookies.get("oidc_state");
  const verifier = cookies.get("oidc_verifier");
  const nonce = cookies.get("oidc_nonce");
  for (const c of ["oidc_state", "oidc_verifier", "oidc_nonce"])
    cookies.delete(c, { path: "/" });

  if (!provider || !isMethodAllowed(ctx.auth.policy, "oidc"))
    error(404, "Unknown sign-in provider");
  if (!ready(ctx)) error(503, "Sign-in is not available right now");
  const oauthError = url.searchParams.get("error");
  if (oauthError)
    error(
      401,
      `${provider.label} sign-in was not completed (${oauthError.slice(0, 60)}). Go back and try again.`,
    );
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state)
    error(400, "This sign-in link is incomplete. Go back and try again.");
  if (
    !savedState ||
    !verifier ||
    !nonce ||
    savedState !== `${provider.id}:${state}`
  )
    error(
      400,
      "This sign-in was started in another browser or has expired. Go back and try again.",
    );

  let identity: OidcIdentity;
  let claims: Record<string, unknown>;
  try {
    claims = await exchangeOidcCode({
      provider,
      code,
      redirectUri: `${url.origin}/oidc/${provider.id}/callback`,
      codeVerifier: verifier,
      nonce,
    });
    const verdict = acceptIdTokenClaims(provider, claims, {
      emailDomains: ctx.auth.policy.emailDomains,
    });
    if (!verdict.ok) throw new Error(verdict.reason);
    identity = verdict.identity;
  } catch (e) {
    console.error(
      `[id] sign-in via ${provider.id} failed:`,
      e instanceof Error ? e.message : e,
    );
    error(401, `${provider.label} sign-in failed. Go back and try again.`);
  }

  const proven = provenByOidc(identity, claims);
  return arrive(cookies, url, ctx, {
    kind: "custodial",
    provider: "oidc",
    subject: identity.subject,
    providerId: provider.id,
    ...(proven.vouchedEmail ? { vouchedEmail: proven.vouchedEmail } : {}),
    profile: {
      name: identity.name,
      email: identity.email,
      picture: identity.picture,
    },
  });
};
