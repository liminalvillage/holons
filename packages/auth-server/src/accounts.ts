// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Holons ID: from a proven sign-in to the account it opens. The rule — when
// two sign-ins are one person — is `@holons/core/auth` joining.ts; this file
// carries its verdict out against the signer, which holds the accounts.
//
// A session says which SIGN-IN the person proved (`email:<addr>`,
// `oidc:<iss|sub>`, `telegram:<id>`), exactly as on a tenant server. The
// account is looked up from that, and opened the first time it is needed —
// which is where a person who already has a key may bring it (`key`).

import {
  planAddSignIn,
  planSignIn,
  isChatSurface,
  provenByChat,
  provenByEmailCode,
  provenByTelegram,
  signerSubjectId,
  type AdoptedKey,
  type KnownAccount,
  type ProvenSignIn,
  type SignerControlClient,
  type SignerSignIn,
} from "@holons/core/auth";
import type { SessionIdentity } from "./session.js";

export type EnterRefusal =
  /** The account was suspended. */
  | "suspended"
  /** The sign-in already opens an account that holds another key than the one brought. */
  | "exists"
  /** The key brought already belongs to another account. */
  | "key-taken"
  /** The key brought does not open. */
  | "bad-key"
  /** An address must be proved first (`planSignIn` → prove-email). */
  | "needs-email";

export type EnterResult =
  | {
      ok: true;
      account: string;
      pubkey: string;
      /** The account was made just now. */
      created: boolean;
      /** The sign-in was linked just now to an account its address opened. */
      joined: boolean;
    }
  | { ok: false; reason: EnterRefusal; pubkey?: string };

/** What a session's identity proves, for the joining rule; null for a key session. */
export function provenOfSession(identity: SessionIdentity): ProvenSignIn | null {
  if (identity.kind === "telegram")
    return provenByTelegram(identity.profile.id);
  if (identity.kind !== "custodial") return null;
  if (identity.provider === "email") return provenByEmailCode(identity.subject);
  // A chat account the bot vouched for: like Telegram, no address.
  if (isChatSurface(identity.provider))
    return provenByChat(identity.provider, identity.subject);
  const signIn = signerSubjectId({
    provider: identity.provider,
    subject: identity.subject,
  });
  // An OIDC session carries the address that was vouched for or proved by
  // code when it was minted; without one it may only enter an account its
  // sign-in already opens.
  return identity.vouchedEmail
    ? { signIn, vouchedEmail: identity.vouchedEmail, needsEmail: false }
    : { signIn, needsEmail: true };
}

type Accounts = Pick<
  SignerControlClient,
  "resolveSignIn" | "openAccount" | "linkSignIn" | "unlinkSignIn" | "signIns"
>;

/** Does a brought key disagree with the account's? */
const otherKey = (key: AdoptedKey | undefined, account: KnownAccount) =>
  !!key && String(key.pubkey ?? "").toLowerCase() !== account.pubkey;

function entered(
  account: KnownAccount,
  key: AdoptedKey | undefined,
  how: { created?: boolean; joined?: boolean } = {},
): EnterResult {
  if (account.status !== "active") return { ok: false, reason: "suspended" };
  if (otherKey(key, account))
    return { ok: false, reason: "exists", pubkey: account.pubkey };
  return {
    ok: true,
    account: account.account,
    pubkey: account.pubkey,
    created: !!how.created,
    joined: !!how.joined,
  };
}

/** How recent a sign-in must be for its proved address to join an account. */
export const JOIN_PROOF_S = 15 * 60;

/**
 * The account of a proven sign-in: entered, joined through its vouched
 * address, or opened now (with the key the person brings, when they do).
 * Nothing is written when the answer is a refusal.
 */
export async function enterAccount(
  signer: Accounts,
  proven: ProvenSignIn,
  opts: {
    key?: AdoptedKey;
    /**
     * Was the address proved in a sign-in made just now? `false` refuses to
     * JOIN an account through it (`needs-email`): a session can live for
     * weeks, and a proof that old must not open an account made, or a
     * sign-in removed, since. Entering one's own account is not a join.
     */
    fresh?: boolean;
  } = {},
): Promise<EnterResult> {
  const plan = await planSignIn(proven, (s) => signer.resolveSignIn(s));
  switch (plan.step) {
    case "prove-email":
      return { ok: false, reason: "needs-email" };
    case "enter":
      return entered(plan.account, opts.key);
    case "join": {
      if (opts.fresh === false) return { ok: false, reason: "needs-email" };
      // Refuse before linking: a person who brought another key has not
      // agreed to land on this one.
      const first = entered(plan.account, opts.key, { joined: true });
      if (!first.ok) return first;
      const linked = await signer.linkSignIn(plan.account.account, plan.link);
      if (linked.ok) return first;
      // Lost a race: someone linked this sign-in elsewhere meanwhile.
      const now = await signer.resolveSignIn(proven.signIn);
      return now ? entered(now, opts.key) : { ok: false, reason: "exists" };
    }
    case "open": {
      const opened = await signer.openAccount({
        signIn: plan.signIn,
        ...(opts.key ? { key: opts.key } : {}),
      });
      if (!opened.ok) return { ok: false, reason: opened.reason };
      // Its vouched address becomes a way in too. Taken meanwhile by another
      // account: that account keeps it, this one stands without.
      for (const also of plan.also)
        await signer.linkSignIn(opened.account, also);
      return entered(
        { account: opened.account, pubkey: opened.pubkey, status: "active" },
        opts.key,
        { created: opened.created },
      );
    }
  }
}

export type AddSignInResult =
  | { ok: true; already: boolean }
  /** It opens another account; the two are never merged. */
  | { ok: false; reason: "taken" };

/** A signed-in person adds another way in to their account. */
export async function addSignIn(
  signer: Accounts,
  account: string,
  signIn: string,
): Promise<AddSignInResult> {
  const plan = await planAddSignIn(account, signIn, (s) =>
    signer.resolveSignIn(s),
  );
  if (plan.step === "already") return { ok: true, already: true };
  if (plan.step === "taken") return { ok: false, reason: "taken" };
  const linked = await signer.linkSignIn(account, plan.signIn);
  return linked.ok
    ? { ok: true, already: false }
    : { ok: false, reason: "taken" };
}

/** How a sign-in is shown on the account page: what kind, and a few words. */
export interface SignInView {
  signIn: string;
  kind: "email" | "telegram" | "oidc" | "passkey" | "other";
  /** An address for email; for the rest the page names the provider. */
  label: string;
  /** For OIDC: the issuer, to name the provider by. */
  issuer?: string;
  linkedAt: number;
}

/** A sign-in id as the account page shows it. Never the provider's own id of the person. */
export function signInView(s: SignInSignInLike): SignInView {
  const at = s.signIn.indexOf(":");
  const provider = s.signIn.slice(0, at);
  const subject = s.signIn.slice(at + 1);
  if (provider === "email")
    return { signIn: s.signIn, kind: "email", label: subject, linkedAt: s.linkedAt };
  if (provider === "telegram")
    return { signIn: s.signIn, kind: "telegram", label: "Telegram", linkedAt: s.linkedAt };
  // A passkey an app added (core passkey-signin.ts): named, its key never shown.
  if (provider === "passkey")
    return { signIn: s.signIn, kind: "passkey", label: "Passkey", linkedAt: s.linkedAt };
  if (provider === "oidc") {
    const issuer = subject.slice(0, subject.lastIndexOf("|"));
    return { signIn: s.signIn, kind: "oidc", label: issuerName(issuer), issuer, linkedAt: s.linkedAt };
  }
  if (provider === "whatsapp" || provider === "signal")
    return {
      signIn: s.signIn,
      kind: "other",
      label: provider === "whatsapp" ? "WhatsApp" : "Signal",
      linkedAt: s.linkedAt,
    };
  return { signIn: s.signIn, kind: "other", label: provider, linkedAt: s.linkedAt };
}

type SignInSignInLike = Pick<SignerSignIn, "signIn" | "linkedAt">;

/** A provider's name from its issuer URL. */
export function issuerName(issuer: string): string {
  let host = issuer;
  try {
    host = new URL(issuer).hostname;
  } catch {
    /* not a URL: shown as written */
  }
  if (host === "accounts.google.com") return "Google";
  if (host === "login.microsoftonline.com") return "Microsoft";
  if (host === "appleid.apple.com") return "Apple";
  return host;
}
