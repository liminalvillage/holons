// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// GET or POST /chat/<app>/start — a new code to send the bot
// ($lib/server/chat.ts), then the page that waits for it. POSTed (a form
// on /account) it adds the app to the account already signed in.

import { error, redirect } from "@sveltejs/kit";
import type { RequestEvent, RequestHandler } from "./$types";
import { idContext } from "$lib/server/context";
import { CHAT_NAMES, isChatApp, startChat } from "$lib/server/chat";

const start = async (event: RequestEvent, link: boolean) => {
  const app = event.params.app;
  if (!isChatApp(app)) error(404, "Not found");
  const started = await startChat(event.cookies, event.url, idContext(), app, {
    link,
    returnTo: event.url.searchParams.get("returnTo"),
    ip: event.getClientAddress(),
  });
  if (!started.ok)
    error(
      started.error === "rate" ? 429 : 404,
      started.error === "rate"
        ? "Too many attempts. Wait a while and try again."
        : `${CHAT_NAMES[app]} sign-in is not offered here`,
    );
  redirect(303, `/chat/${app}`);
};

/** Sign in with it. */
export const GET: RequestHandler = (event) => start(event, false);
/**
 * Add it to the account signed in here: only by a form posted from this
 * site (SvelteKit refuses a cross-site form post).
 */
export const POST: RequestHandler = (event) => start(event, true);
