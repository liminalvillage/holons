// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// /account — a person's Holons ID: the key's public names, the ways in, and
// the way out with the key. Signed out, it is the sign-in page.
//
// Changing who can get in (adding or removing a sign-in) and taking the key
// out need a sign-in made in the last quarter of an hour: a browser left
// open is not enough.

import { fail, redirect, type RequestEvent } from "@sveltejs/kit";
import type { Actions, PageServerLoad } from "./$types";
import {
  addSignIn,
  enterAccount,
  provenOfSession,
  signInView,
} from "@holons/auth-server";
import { emailSignIn, npubOf, type AdoptedKey } from "@holons/core/auth";
import { didOf } from "@holons/core/identity";
import { idContext, ready, type IdContext } from "$lib/server/context";
import {
  checkCode,
  dropTicket,
  pendingEmail,
  sendCode,
} from "$lib/server/code";
import { standingOf, withAddress } from "$lib/server/trip";
import {
  currentSession,
  isRecent,
  methodsFor,
  signIn,
  signOut,
  whoOf,
} from "$lib/server/who";

const HEX64 = /^[0-9a-f]{64}$/;

export const load: PageServerLoad = async (event) => {
  const ctx = idContext();
  const methods = methodsFor(ctx);
  const base = { methods, query: "", hint: "" };
  if (!ready(ctx)) return { ...base, step: "unavailable" as const };
  const session = await currentSession(event.cookies, ctx);
  const sentTo = pendingEmail(event.cookies, ctx);
  if (!session)
    return {
      ...base,
      step: sentTo ? ("code" as const) : ("signin" as const),
      sentTo,
    };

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

  // No account yet and nothing to join: the person chooses how it starts.
  if (standing.plan.step === "open")
    return { ...base, step: "new" as const, who, vault: ctx.auth.signerPubkey };

  // Entering (or joining through a vouched address) writes nothing new the
  // person did not already agree to by signing in.
  const entered = await enterAccount(ctx.auth.signer, standing.proven, {
    fresh: isRecent(session),
  });
  if (!entered.ok) return { ...base, step: "suspended" as const, who };
  const signIns = (await ctx.auth.signer.signIns(entered.account))
    .map(signInView)
    .sort((a, b) => a.linkedAt - b.linkedAt);
  return {
    ...base,
    step: "account" as const,
    who,
    pubkey: entered.pubkey,
    npub: npubOf(entered.pubkey),
    did: didOf(entered.pubkey),
    signIns: signIns.map((s) => ({
      ...s,
      current: s.signIn === standing.proven.signIn,
    })),
    recent: isRecent(session),
    adding: pendingEmail(event.cookies, ctx, "id_add_ticket"),
    added: event.url.searchParams.get("added"),
  };
};

/** The signed-in person's account, for an action. */
async function mine(event: RequestEvent, ctx: IdContext) {
  if (!ready(ctx)) return null;
  const session = await currentSession(event.cookies, ctx);
  const proven = session ? provenOfSession(session.identity) : null;
  if (!session || !proven) return null;
  const account = await ctx.auth.signer.resolveSignIn(proven.signIn);
  if (!account || account.status !== "active") return null;
  return { session, proven, account, signer: ctx.auth.signer };
}

export const actions: Actions = {
  email: async (event) => {
    const ctx = idContext();
    const form = await event.request.formData();
    const sent = await sendCode(event, ctx, form.get("email"));
    if (!sent.ok)
      return fail(sent.error === "rate" ? 429 : 400, {
        error: sent.error,
        email: sent.email,
      });
    redirect(303, "/account");
  },

  code: async (event) => {
    const ctx = idContext();
    if (!ready(ctx)) return fail(503, { error: "off" as const });
    const form = await event.request.formData();
    const checked = await checkCode(event, ctx, form.get("code"));
    if (!checked.ok)
      return fail(checked.error === "rate" ? 429 : 400, {
        error: checked.error,
        left: checked.left,
      });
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
    );
    redirect(303, "/account");
  },

  back: async (event) => {
    dropTicket(event.cookies);
    redirect(303, "/account");
  },

  /** A new Holons ID, with a new key — or with the key the person brings. */
  create: async (event) => {
    const ctx = idContext();
    if (!ready(ctx)) return fail(503, { error: "off" as const });
    const session = await currentSession(event.cookies, ctx);
    const standing = session
      ? await standingOf(ctx, session.identity, isRecent(session))
      : null;
    if (!session || standing?.at !== "ok") redirect(303, "/account");
    const form = await event.request.formData();
    let key: AdoptedKey | undefined;
    if (form.has("pubkey")) {
      const pubkey = String(form.get("pubkey") ?? "").toLowerCase();
      const sealed = String(form.get("sealed") ?? "");
      if (!HEX64.test(pubkey) || !sealed || sealed.length > 2048)
        return fail(400, { error: "bad-key" as const });
      key = { pubkey, sealed };
    }
    const entered = await enterAccount(ctx.auth.signer, standing.proven, {
      key,
      fresh: isRecent(session),
    });
    if (!entered.ok)
      return fail(409, {
        error:
          entered.reason === "key-taken"
            ? ("key-taken" as const)
            : entered.reason === "exists"
              ? ("exists" as const)
              : ("bad-key" as const),
      });
    redirect(303, "/account");
  },

  /** Add an address: mail it a code… */
  addEmail: async (event) => {
    const ctx = idContext();
    const me = await mine(event, ctx);
    if (!me) redirect(303, "/account");
    if (!isRecent(me.session)) return fail(403, { error: "stale" as const });
    const form = await event.request.formData();
    const sent = await sendCode(event, ctx, form.get("email"), {
      cookie: "id_add_ticket",
    });
    if (!sent.ok)
      return fail(sent.error === "rate" ? 429 : 400, {
        addError: sent.error,
        addEmail: sent.email,
      });
    redirect(303, "/account");
  },

  /** …and link it once the code comes back. */
  addCode: async (event) => {
    const ctx = idContext();
    const me = await mine(event, ctx);
    if (!me) redirect(303, "/account");
    if (!isRecent(me.session)) return fail(403, { error: "stale" as const });
    const form = await event.request.formData();
    const checked = await checkCode(
      event,
      ctx,
      form.get("code"),
      "id_add_ticket",
    );
    if (!checked.ok)
      return fail(checked.error === "rate" ? 429 : 400, {
        addError: checked.error,
        left: checked.left,
      });
    const res = await addSignIn(
      me.signer,
      me.account.account,
      emailSignIn(checked.email),
    );
    redirect(303, `/account?added=${res.ok ? "ok" : "taken"}`);
  },

  addBack: async (event) => {
    dropTicket(event.cookies, "id_add_ticket");
    redirect(303, "/account");
  },

  /** Remove a way in: never the last, never the one in use right now. */
  remove: async (event) => {
    const ctx = idContext();
    const me = await mine(event, ctx);
    if (!me) redirect(303, "/account");
    if (!isRecent(me.session)) return fail(403, { error: "stale" as const });
    const form = await event.request.formData();
    const signInId = String(form.get("signIn") ?? "");
    if (signInId === me.proven.signIn)
      return fail(400, { error: "in-use" as const });
    const res = await me.signer.unlinkSignIn(me.account.account, signInId);
    if (!res.ok)
      return fail(400, {
        error: res.reason === "last" ? ("last" as const) : ("gone" as const),
      });
    // Whoever was signed in that way is signed out.
    await ctx.auth.session.store.bumpSubjectVersion(signInId);
    redirect(303, "/account");
  },

  /** Sign in again (for a change that needs a recent sign-in). */
  again: async (event) => {
    await signOut(event.cookies, idContext());
    redirect(303, "/account");
  },

  signout: async (event) => {
    await signOut(event.cookies, idContext());
    redirect(303, "/account");
  },

  /** Every browser, every way in; and every app that signs through the signer. */
  signoutAll: async (event) => {
    const ctx = idContext();
    const me = await mine(event, ctx);
    if (me) {
      for (const s of await me.signer.signIns(me.account.account))
        await ctx.auth.session.store.bumpSubjectVersion(s.signIn);
      try {
        await me.signer.revoke({ subject: me.account.account, all: true });
      } catch (err) {
        console.error(
          "[id] revoking app connections failed:",
          (err as Error)?.message,
        );
      }
    }
    await signOut(event.cookies, ctx);
    redirect(303, "/account");
  },
};
