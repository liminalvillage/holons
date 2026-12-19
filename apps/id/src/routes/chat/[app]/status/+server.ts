// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// POST /chat/<app>/status — what the waiting page polls: `pending` until the
// bot has confirmed this browser's code, then `done` with where to go (the
// session is set, or the app linked, by this very answer).

import { error, json } from "@sveltejs/kit";
import type { RequestHandler } from "./$types";
import { idContext } from "$lib/server/context";
import { isChatApp, pollChat } from "$lib/server/chat";

export const POST: RequestHandler = async ({ params, cookies, url }) => {
  if (!isChatApp(params.app)) error(404, "Not found");
  return json(await pollChat(cookies, url, idContext(), params.app), {
    headers: { "Cache-Control": "no-store" },
  });
};
