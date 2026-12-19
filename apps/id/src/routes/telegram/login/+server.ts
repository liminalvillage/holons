// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET or POST /telegram/login — start Telegram's OIDC round trip (PKCE).
// POSTed (a form on /account) it adds Telegram to the account already
// signed in.

import { error, redirect } from "@sveltejs/kit";
import type { RequestEvent, RequestHandler } from "./$types";
import {
  buildAuthorizationUrl,
  generatePkce,
  generateState,
  transientCookieOptions,
} from "@holons/auth-server";
import { isMethodAllowed } from "@holons/core/auth";
import { idContext, ready } from "$lib/server/context";
import { rememberTrip } from "$lib/server/provider";

const start = async ({ url, cookies }: RequestEvent, link: boolean) => {
  const ctx = idContext();
  const cfg = ctx.auth.telegram;
  if (
    !isMethodAllowed(ctx.auth.policy, "telegram") ||
    !cfg.clientId ||
    !cfg.clientSecret
  )
    error(404, "Telegram sign-in is not offered here");
  if (!ready(ctx)) error(503, "Sign-in is not available right now");
  const { verifier, challenge } = generatePkce();
  const state = generateState();
  const opts = transientCookieOptions(url.protocol === "https:");
  cookies.set("tg_verifier", verifier, opts);
  cookies.set("tg_state", state, opts);
  await rememberTrip(cookies, url, ctx, link);
  redirect(
    303,
    buildAuthorizationUrl({
      clientId: cfg.clientId,
      redirectUri: `${url.origin}/telegram/callback`,
      state,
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
