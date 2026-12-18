// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /telegram/callback — finish Telegram's round trip. A Telegram account
// proves an id and no address: it opens its own Holons ID (the key the
// Holons bot already uses for that person) and joins nothing by itself.

import { error } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import {
  exchangeCodeForProfile,
  type TelegramProfile,
} from "@holons/auth-server";
import { isMethodAllowed } from "@holons/core/auth";
import { idContext, ready } from "$lib/server/context";
import { arrive } from "$lib/server/provider";

export const GET: RequestHandler = async ({ url, cookies }) => {
  const ctx = idContext();
  const cfg = ctx.auth.telegram;
  const savedState = cookies.get("tg_state");
  const verifier = cookies.get("tg_verifier");
  cookies.delete("tg_state", { path: "/" });
  cookies.delete("tg_verifier", { path: "/" });

  if (
    !isMethodAllowed(ctx.auth.policy, "telegram") ||
    !cfg.clientId ||
    !cfg.clientSecret
  )
    error(404, "Telegram sign-in is not offered here");
  if (!ready(ctx)) error(503, "Sign-in is not available right now");
  const oauthError = url.searchParams.get("error");
  if (oauthError)
    error(
      401,
      `Telegram sign-in was not completed (${oauthError.slice(0, 60)}). Go back and try again.`,
    );
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state)
    error(400, "This sign-in link is incomplete. Go back and try again.");
  if (!savedState || !verifier || state !== savedState)
    error(
      400,
      "This sign-in was started in another browser or has expired. Go back and try again.",
    );

  let profile: TelegramProfile;
  try {
    profile = await exchangeCodeForProfile({
      code,
      redirectUri: `${url.origin}/telegram/callback`,
      codeVerifier: verifier,
      clientId: cfg.clientId,
      clientSecret: cfg.clientSecret,
    });
  } catch (e) {
    console.error(
      "[id] Telegram sign-in failed:",
      e instanceof Error ? e.message : e,
    );
    error(401, "Telegram sign-in failed. Go back and try again.");
  }
  return arrive(cookies, url, ctx, { kind: "telegram", profile });
};
