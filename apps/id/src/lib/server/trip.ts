// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Where a signed-in person stands on the way to their account, and the two
// things a page does about it: finish an app's trip, or finish proving an
// address.

import {
  appReturnUrl,
  provenOfSession,
  sealAppCode,
  type AuthorizeRequest,
  type SessionIdentity,
  type VerifiedSession,
} from "@holons/auth-server";
import {
  planSignIn,
  type JoinPlan,
  type ProvenSignIn,
} from "@holons/core/auth";
import type { IdContext } from "./context";

export type Standing =
  /** The sign-in must first prove an address by code. */
  | { at: "prove"; suggest?: string }
  | { at: "suspended" }
  /** It opens (or will open, or join) an account. */
  | {
      at: "ok";
      plan: Exclude<JoinPlan, { step: "prove-email" }>;
      proven: ProvenSignIn;
    };

/**
 * `fresh`: was this sign-in made just now (`joinsFreshly`)? An address
 * proved in an old session does not JOIN an account: it is proved again.
 */
export async function standingOf(
  ctx: IdContext,
  identity: SessionIdentity,
  fresh: boolean,
): Promise<Standing | null> {
  const proven = provenOfSession(identity);
  if (!proven || !ctx.auth.signer) return null;
  const signer = ctx.auth.signer;
  const plan = await planSignIn(proven, (s) => signer.resolveSignIn(s));
  if (plan.step === "join" && !fresh)
    return {
      at: "prove",
      ...(proven.vouchedEmail ? { suggest: proven.vouchedEmail } : {}),
    };
  if (plan.step === "prove-email")
    return { at: "prove", ...(plan.suggest ? { suggest: plan.suggest } : {}) };
  if (
    (plan.step === "enter" || plan.step === "join") &&
    plan.account.status !== "active"
  )
    return { at: "suspended" };
  return { at: "ok", plan, proven };
}

/**
 * The URL that takes the browser back to the app with its code. The account
 * itself is entered when the app redeems it (/token), never here.
 */
export async function finishUrl(
  ctx: IdContext,
  req: AuthorizeRequest,
  session: VerifiedSession & { token: string },
): Promise<string> {
  const code = await sealAppCode(
    {
      token: session.token,
      app: req.app.id,
      redirect: req.redirect,
      challenge: req.challenge,
    },
    ctx.auth.jwtSecret,
  );
  return appReturnUrl(req.redirect, { code, state: req.state });
}

/** The identity of an OIDC session once its holder proved `email` by code. */
export function withAddress(
  identity: SessionIdentity,
  email: string,
): SessionIdentity | null {
  if (identity.kind !== "custodial" || identity.provider !== "oidc")
    return null;
  return { ...identity, vouchedEmail: email };
}
