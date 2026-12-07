// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET /api/auth/chat — which chat apps this server signs people in with
// (`{ whatsapp, signal }`): a bot number is configured, the policy allows it
// and the custody can derive the account's key. The login card shows only
// these. See @holons/auth-server chat-login.

import { json } from "@sveltejs/kit";
import { chatLoginReady } from "@holons/auth-server";
import { isMethodAllowed } from "@holons/core/auth";
import type { RequestHandler } from "./$types";
import { authContext } from "$lib/server/telegramAuth";

export const GET: RequestHandler = async () => {
  const ctx = authContext();
  const on = (app: "whatsapp" | "signal") =>
    isMethodAllowed(ctx.policy, app) && chatLoginReady(ctx, app);
  return json({ whatsapp: on("whatsapp"), signal: on("signal") });
};
