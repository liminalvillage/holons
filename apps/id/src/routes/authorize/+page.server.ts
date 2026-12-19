// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// /authorize — where an app sends a person to sign in (the trip is drawn in
// @holons/auth-server clients.ts). The page shows one step at a time:
//
//   signin    no session: an address, or a provider
//   code      a code was mailed: type it
//   prove     signed in with a provider that does not vouch for an address:
//             prove one by code before an account may open
//   continue  signed in already, one of our own apps: one tap
//   consent   signed in, someone else's app: allow it or not
//
// and leaves by sending the browser back to the app with a sealed code. No
// account is opened here; that happens when the app redeems the code.

import { fail, redirect, type RequestEvent } from "@sveltejs/kit";
import type { Actions, PageServerLoad } from "./$types";
import {
  appReturnUrl,
  authorizeRequest,
  type AuthorizeRequest,
} from "@holons/auth-server";
import { normalizeEmail } from "@holons/core/auth";
import { idContext, ready } from "$lib/server/context";
import {
  checkCode,
  dropTicket,
  pendingEmail,
  sendCode,
} from "$lib/server/code";
import { finishUrl, standingOf, withAddress } from "$lib/server/trip";
import {
  currentSession,
  methodsFor,
  signIn,
  signOut,
  takeFresh,
  tripOf,
  isRecent,
  whoOf,
} from "$lib/server/who";

/** The request this page is for, or nothing an action may act on. */
function asked(event: RequestEvent): AuthorizeRequest | null {
  const v = authorizeRequest(idContext().clients, event.url.searchParams);
  return v.ok ? v.request : null;
}

/** This page again, same request (without the form action's own `?/name` key). */
function here(event: RequestEvent, drop: string[] = []): string {
  const q = new URLSearchParams();
  for (const [k, v] of event.url.searchParams)
    if (!k.startsWith("/") && !drop.includes(k)) q.append(k, v);
  return `/authorize?${q}`;
}

export const load: PageServerLoad = async (event) => {
  const ctx = idContext();
  const verdict = authorizeRequest(ctx.clients, event.url.searchParams);
  if (!verdict.ok) {
    // An unknown app or redirect: say so here. Its redirect is never followed.
    if (verdict.reason === "client") return { step: "unknown-app" as const };
    redirect(
      303,
      appReturnUrl(verdict.redirect, {
        error: "invalid_request",
        state: verdict.state,
      }),
    );
  }
  const req = verdict.request;
  const methods = methodsFor(ctx, req.app);
  const base = {
    app: { name: req.app.name, firstParty: req.app.firstParty },
    methods,
    query: here(event).slice("/authorize?".length),
    hint: normalizeEmail(req.loginHint) ?? "",
  };
  if (!ready(ctx)) return { ...base, step: "unavailable" as const };

  const session = await currentSession(event.cookies, ctx);
  const sentTo = pendingEmail(event.cookies, ctx);
  if (!session) {
    // The app's own sheet already offered the choice: go straight there.
    if (!sentTo && req.method) {
      const returnTo = encodeURIComponent(here(event, ["method"]));
      if (req.method === "telegram" && methods.telegram)
        redirect(303, `/telegram/login?returnTo=${returnTo}`);
      if (methods.providers.some((p) => p.id === req.method))
        redirect(303, `/oidc/${req.method}/login?returnTo=${returnTo}`);
      if (methods.chats.some((c) => c.id === req.method))
        redirect(303, `/chat/${req.method}/start?returnTo=${returnTo}`);
    }
    return {
      ...base,
      step: sentTo ? ("code" as const) : ("signin" as const),
      sentTo,
    };
  }

  const who = whoOf(session.identity, ctx);
  let standing;
  try {
    standing = await standingOf(ctx, session.identity, isRecent(session));
  } catch (err) {
    console.error("[id] signer unreachable:", (err as Error)?.message);
    return { ...base, step: "unavailable" as const };
  }
  if (!standing) return { ...base, step: "signin" as const, sentTo: null };
  if (standing.at === "suspended")
    return { ...base, step: "suspended" as const, who };
  if (standing.at === "prove")
    return {
      ...base,
      step: sentTo ? ("code" as const) : ("prove" as const),
      sentTo,
      who,
      hint: standing.suggest ?? "",
    };

  // They signed in a moment ago, for this: one of our own apps needs no more.
  if (
    takeFresh(event.cookies, tripOf(event.url.searchParams)) &&
    req.app.firstParty
  )
    redirect(303, await finishUrl(ctx, req, session));
  return {
    ...base,
    step: req.app.firstParty ? ("continue" as const) : ("consent" as const),
    who,
  };
};

export const actions: Actions = {
  /** Mail a code to the address typed. */
  email: async (event) => {
    const ctx = idContext();
    const req = asked(event);
    if (!req) return fail(400, { error: "gone" as const });
    const form = await event.request.formData();
    const sent = await sendCode(event, ctx, form.get("email"), {
      appName: req.app.name,
    });
    if (!sent.ok)
      return fail(sent.error === "rate" ? 429 : 400, {
        error: sent.error,
        email: sent.email,
      });
    redirect(303, here(event));
  },

  /** Check the code; signed in (or address proved), go on. */
  code: async (event) => {
    const ctx = idContext();
    const req = asked(event);
    if (!req || !ready(ctx)) return fail(400, { error: "gone" as const });
    const form = await event.request.formData();
    const checked = await checkCode(event, ctx, form.get("code"));
    if (!checked.ok)
      return fail(checked.error === "rate" ? 429 : 400, {
        error: checked.error,
        left: checked.left,
      });

    // Someone signed in with a provider that vouches for no address was
    // proving one: the session they have gains it. Anyone else signs in by
    // this address.
    const session = await currentSession(event.cookies, ctx);
    const standing = session
      ? await standingOf(ctx, session.identity, isRecent(session))
      : null;
    const proved =
      session && standing?.at === "prove"
        ? withAddress(session.identity, checked.email)
        : null;
    await signIn(
      event.cookies,
      event.url,
      ctx,
      proved ?? {
        kind: "custodial",
        provider: "email",
        subject: checked.email,
        profile: { email: checked.email },
      },
      tripOf(event.url.searchParams),
    );
    redirect(303, here(event));
  },

  /** Another address, or another way in. */
  back: async (event) => {
    dropTicket(event.cookies);
    redirect(303, here(event));
  },

  /** One of our own apps, already signed in: go on. */
  continue: async (event) => go(event, true),
  /** Someone else's app: the person allows it. */
  allow: async (event) => go(event, false),

  deny: async (event) => {
    const req = asked(event);
    if (!req) return fail(400, { error: "gone" as const });
    redirect(
      303,
      appReturnUrl(req.redirect, { error: "access_denied", state: req.state }),
    );
  },

  /** Use another account: sign this one out here. */
  switch: async (event) => {
    await signOut(event.cookies, idContext());
    dropTicket(event.cookies);
    redirect(303, here(event));
  },
};

async function go(event: RequestEvent, firstPartyOnly: boolean) {
  const ctx = idContext();
  const req = asked(event);
  if (!req || !ready(ctx)) return fail(400, { error: "gone" as const });
  // "Continue" is not consent: only our own apps go on with it.
  if (firstPartyOnly && !req.app.firstParty)
    return fail(400, { error: "gone" as const });
  const session = await currentSession(event.cookies, ctx);
  const standing = session
    ? await standingOf(ctx, session.identity, isRecent(session))
    : null;
  if (!session || standing?.at !== "ok") redirect(303, here(event));
  redirect(303, await finishUrl(ctx, req, session));
}
