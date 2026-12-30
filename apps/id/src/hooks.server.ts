// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Every page here is a sign-in or consent page: never inside another site's
// frame, never cached, never leaking its URL (which may carry a code).

import type { Handle, ServerInit } from "@sveltejs/kit";
import { pickLang } from "$lib/i18n";
import { idContext } from "$lib/server/context";
import { checkChat } from "$lib/server/chat";

/** At start: does the signer give the chat sign-in keys? (Logged if not.) */
export const init: ServerInit = () => {
  void checkChat(idContext());
};

export const handle: Handle = async ({ event, resolve }) => {
  event.locals.lang = pickLang(
    event.url.searchParams.get("ui_locales") ??
      event.url.searchParams.get("lang"),
    event.cookies.get("id_lang"),
    event.request.headers.get("accept-language"),
  );
  const asked =
    event.url.searchParams.get("ui_locales") ??
    event.url.searchParams.get("lang");
  if (asked && pickLang(asked) === event.locals.lang)
    event.cookies.set("id_lang", event.locals.lang, {
      path: "/",
      httpOnly: true,
      secure: event.url.protocol === "https:",
      sameSite: "lax",
      maxAge: 365 * 24 * 60 * 60,
    });
  const response = await resolve(event, {
    transformPageChunk: ({ html }) => html.replace("%lang%", event.locals.lang),
  });
  const set = (k: string, v: string) => {
    if (!response.headers.has(k)) response.headers.set(k, v);
  };
  try {
    set("X-Frame-Options", "DENY");
    set("Content-Security-Policy", "frame-ancestors 'none'");
    // Nothing to any other site, but not "no-referrer": with that a browser
    // sends `Origin: null` with our own forms, and SvelteKit refuses them.
    set("Referrer-Policy", "same-origin");
    set("X-Content-Type-Options", "nosniff");
    if (!event.url.pathname.startsWith("/_app/"))
      set("Cache-Control", "no-store");
  } catch {
    /* an immutable response (a redirect made elsewhere): nothing to add */
  }
  return response;
};
