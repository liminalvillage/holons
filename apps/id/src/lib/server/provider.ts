// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// What every provider round trip (Google, Microsoft, Telegram) shares: the
// short-lived cookies it leaves with, and what happens when it comes back
// with a proven sign-in — sign this browser in, or, when the person asked to
// ADD the provider to the account they are in, link it.

import { redirect, type Cookies } from "@sveltejs/kit";
import {
  addSignIn,
  provenOfSession,
  transientCookieOptions,
  type SessionIdentity,
} from "@holons/auth-server";
import { safeReturnTo } from "@holons/core/auth";
import { ready, type IdContext } from "./context";
import { currentSession, isRecent, signIn, tripOf } from "./who";

const RETURN = "id_return";
const LINK = "id_link";

/**
 * Before leaving for the provider: where to come back to, and why. `link`
 * ("add this to my account") is only ever true for a form POSTed from this
 * site: were a plain link enough, any page could start one in a signed-in
 * person's browser, and a provider that lets a stranger sign that browser
 * in to THEIR account would then attach it to the victim's.
 */
export async function rememberTrip(
  cookies: Cookies,
  url: URL,
  ctx: IdContext,
  link: boolean,
): Promise<void> {
  const opts = transientCookieOptions(url.protocol === "https:");
  const returnTo = safeReturnTo(url.searchParams.get("returnTo"));
  if (returnTo) cookies.set(RETURN, returnTo, opts);
  else cookies.delete(RETURN, { path: "/" });
  // "Add this to my account" only means something to someone signed in.
  if (link && (await currentSession(cookies, ctx)))
    cookies.set(LINK, "1", opts);
  else cookies.delete(LINK, { path: "/" });
}

/** Where a trip goes back to, and whether it links. */
export interface Trip {
  returnTo: string | null;
  link: boolean;
}

/** The trip `rememberTrip` left in the cookies (and forget it there). */
function takeTrip(cookies: Cookies): Trip {
  const trip = {
    returnTo: cookies.get(RETURN) ?? null,
    link: cookies.get(LINK) === "1",
  };
  cookies.delete(RETURN, { path: "/" });
  cookies.delete(LINK, { path: "/" });
  return trip;
}

/**
 * Back from the provider with `identity` proven: never returns. `trip` is
 * given by a sign-in that keeps its own (a chat app's, ./chat.ts).
 */
export async function arrive(
  cookies: Cookies,
  url: URL,
  ctx: IdContext,
  identity: SessionIdentity,
  trip: Trip = takeTrip(cookies),
): Promise<never> {
  const returnTo = safeReturnTo(trip.returnTo) ?? "/account";
  const link = trip.link;
  if (link) {
    const session = await currentSession(cookies, ctx);
    const mine = session ? provenOfSession(session.identity) : null;
    const added = provenOfSession(identity);
    if (session && mine && added && ready(ctx) && isRecent(session)) {
      const account = await ctx.auth.signer.resolveSignIn(mine.signIn);
      if (account?.status === "active") {
        const res = await addSignIn(
          ctx.auth.signer,
          account.account,
          added.signIn,
        );
        redirect(303, `/account?added=${res.ok ? "ok" : "taken"}`);
      }
    }
    // Signed out meanwhile, or not recently enough: nothing is linked, and
    // the session is NOT replaced by the provider's.
    redirect(303, "/account?added=stale");
  }
  // Left from an app's trip: back on it, this sign-in is the fresh one.
  const back = new URL(returnTo, url.origin);
  await signIn(
    cookies,
    url,
    ctx,
    identity,
    back.pathname === "/authorize" ? tripOf(back.searchParams) : null,
  );
  redirect(303, returnTo);
}
