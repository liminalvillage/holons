// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// /chat/<app> — the code to send the bot, and the wait for it. The page
// polls /chat/<app>/status; these actions are the same steps for a browser
// whose script has not run (or that was away): look now, a new code, or
// another way in.

import { error, fail, redirect } from "@sveltejs/kit";
import type { Actions, PageServerLoad } from "./$types";
import { idContext } from "$lib/server/context";
import {
  CHAT_NAMES,
  dropChat,
  isChatApp,
  pendingChat,
  pollChat,
  startChat,
} from "$lib/server/chat";

function appOf(raw: string) {
  if (!isChatApp(raw)) error(404, "Not found");
  return raw;
}

export const load: PageServerLoad = async ({ params, cookies }) => {
  const app = appOf(params.app);
  const p = pendingChat(cookies);
  const name = CHAT_NAMES[app];
  if (!p || p.app !== app) return { app, name, step: "none" as const };
  return {
    app,
    name,
    step: "wait" as const,
    code: p.code,
    url: p.url,
    text: p.text,
    number: `+${p.number}`,
    expiresAt: p.exp,
    link: p.link,
    back: p.back,
  };
};

export const actions: Actions = {
  /** Has it arrived? */
  check: async ({ params, cookies, url }) => {
    const app = appOf(params.app);
    const out = await pollChat(cookies, url, idContext(), app);
    if (out.state === "done") redirect(303, out.to);
    return fail(out.state === "pending" ? 409 : 410, { state: out.state });
  },

  /** A new code, for the same trip. */
  again: async (event) => {
    const app = appOf(event.params.app);
    const p = pendingChat(event.cookies);
    const started = await startChat(
      event.cookies,
      event.url,
      idContext(),
      app,
      {
        link: !!p?.link,
        returnTo: p?.back ?? null,
        ip: event.getClientAddress(),
      },
    );
    if (!started.ok)
      return fail(started.error === "rate" ? 429 : 404, {
        state: started.error,
      });
    redirect(303, `/chat/${app}`);
  },

  /** Another way in: back where the trip started. */
  cancel: async ({ params, cookies }) => {
    appOf(params.app);
    const back = pendingChat(cookies)?.back ?? "/account";
    dropChat(cookies);
    redirect(303, back);
  },
};
