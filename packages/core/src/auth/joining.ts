// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Holons ID: when two sign-ins are the same person.
//
// An account is one key; sign-ins point at it (`signer.ts`, accounts). A
// person who comes in by email today and with Google tomorrow should land on
// the same key — but only when something PROVES the two are one person,
// because whoever joins an account holds its key.
//
// The only automatic proof is an email address the provider VOUCHES for:
//
//   - an emailed code proves the address it was sent to;
//   - Google vouches for an address when it says `email_verified` AND the
//     address is one it runs itself: `@gmail.com`, or a Workspace domain
//     (`hd`, equal to the address's domain). For any other address a Google
//     account is merely CLAIMING it (verified once, perhaps long ago);
//   - Microsoft never does: its `email` claim is set by the tenant and need
//     not be an address the person receives mail at;
//   - Telegram has no address at all, nor has WhatsApp or Signal.
//
// A sign-in that is not vouched for and opens no account yet either starts
// its own account (Telegram, WhatsApp, Signal: the key the bot already uses
// for that person)
// or first proves an address by code (Microsoft, a claimed Google address),
// which then joins or starts an account like any vouched one.

import { emailDomain, normalizeEmail } from './magic-link.js';
import type { OidcIdentity } from './oidc.js';
import { signerSubjectId } from './signer.js';
import { chatMemberSubject, type ChatSurface } from './custody.js';

/** What a provider proved about the person at the door. */
export interface ProvenSignIn {
  /** `email:<addr>` | `oidc:<iss|sub>` | `telegram:<id>` | `whatsapp:<id>` | `signal:<id>` (the signer's spelling). */
  signIn: string;
  /** An address proved to be this person's: it joins the account that address opens. */
  vouchedEmail?: string;
  /** An address the provider reports but does not prove: only a suggestion for the code step. */
  claimedEmail?: string;
  /**
   * Must an address be proved (by code) before this sign-in may open an
   * account? True for an OIDC sign-in whose address is only claimed.
   */
  needsEmail: boolean;
}

/** The sign-in id of an address. */
export function emailSignIn(email: string): string {
  const e = normalizeEmail(email);
  if (!e) throw new Error('emailSignIn: invalid email');
  return signerSubjectId({ provider: 'email', subject: e });
}

/** An address proved by a code sent to it. */
export function provenByEmailCode(email: string): ProvenSignIn {
  const e = normalizeEmail(email);
  if (!e) throw new Error('provenByEmailCode: invalid email');
  return { signIn: emailSignIn(e), vouchedEmail: e, needsEmail: false };
}

/** A Telegram account: no address, and never joined to anything by itself. */
export function provenByTelegram(telegramId: string | number): ProvenSignIn {
  const id = String(telegramId ?? '').trim();
  if (!/^\d{1,20}$/.test(id)) throw new Error('provenByTelegram: expected a Telegram user id');
  return { signIn: signerSubjectId({ provider: 'telegram', subject: id }), needsEmail: false };
}

/**
 * A chat account the bot vouched for (`login <code>`, chat-login.ts): like
 * Telegram, no address, and never joined to anything by itself.
 */
export function provenByChat(provider: ChatSurface, subject: string): ProvenSignIn {
  const s = chatMemberSubject(provider, subject);
  return { signIn: signerSubjectId(s), needsEmail: false };
}

const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

/** Does Google itself run this address (so its `email_verified` is its own word)? */
function googleRuns(email: string, claims: Record<string, unknown>): boolean {
  const domain = emailDomain(email);
  if (domain === 'gmail.com' || domain === 'googlemail.com') return true;
  return typeof claims.hd === 'string' && claims.hd.toLowerCase() === domain;
}

/**
 * An OIDC identity whose id_token the server verified and core's
 * `acceptIdTokenClaims` accepted, with the token's claims.
 */
export function provenByOidc(identity: OidcIdentity, claims: Record<string, unknown>): ProvenSignIn {
  const signIn = signerSubjectId({ provider: 'oidc', subject: identity.subject });
  const email = normalizeEmail(identity.email) ?? undefined;
  const vouched =
    !!email &&
    GOOGLE_ISSUERS.includes(identity.issuer) &&
    claims.email_verified === true &&
    // The token's own `email` claim, not an address read from elsewhere.
    normalizeEmail(claims.email) === email &&
    googleRuns(email, claims);
  if (vouched) return { signIn, vouchedEmail: email, needsEmail: false };
  return { signIn, ...(email ? { claimedEmail: email } : {}), needsEmail: true };
}

/** An OIDC sign-in after the person proved an address by code: now vouched. */
export function withProvenEmail(proven: ProvenSignIn, email: string): ProvenSignIn {
  const e = normalizeEmail(email);
  if (!e) throw new Error('withProvenEmail: invalid email');
  return { signIn: proven.signIn, vouchedEmail: e, needsEmail: false };
}

/** The account a sign-in opens, as the signer knows it. */
export interface KnownAccount {
  account: string;
  pubkey: string;
  status: 'active' | 'suspended';
}

/** What to do with a proven sign-in. */
export type JoinPlan =
  /** The sign-in already opens this account. */
  | { step: 'enter'; account: KnownAccount }
  /** Its vouched address opens this account: link the sign-in to it, then enter. */
  | { step: 'join'; account: KnownAccount; link: string }
  /** Nothing yet: open an account for the sign-in, and link `also` (its vouched address) to it. */
  | { step: 'open'; signIn: string; also: string[] }
  /** Prove an address by code first (`suggest`: what the provider claims). */
  | { step: 'prove-email'; suggest?: string };

/**
 * Decide where a proven sign-in goes. Pure: `resolve` is the signer's
 * `resolveSignIn`. Nothing is written here.
 */
export async function planSignIn(
  proven: ProvenSignIn,
  resolve: (signIn: string) => Promise<KnownAccount | null>,
): Promise<JoinPlan> {
  const own = await resolve(proven.signIn);
  if (own) return { step: 'enter', account: own };
  if (proven.needsEmail) return { step: 'prove-email', ...(proven.claimedEmail ? { suggest: proven.claimedEmail } : {}) };
  const viaEmail = proven.vouchedEmail ? emailSignIn(proven.vouchedEmail) : null;
  if (viaEmail && viaEmail !== proven.signIn) {
    const theirs = await resolve(viaEmail);
    if (theirs) return { step: 'join', account: theirs, link: proven.signIn };
    return { step: 'open', signIn: proven.signIn, also: [viaEmail] };
  }
  return { step: 'open', signIn: proven.signIn, also: [] };
}

/** What adding a sign-in to the account one is signed in to comes to. */
export type AddPlan =
  /** Free: link it. */
  | { step: 'link'; signIn: string }
  /** Already one of this account's. */
  | { step: 'already' }
  /** It opens another account. Never merged: one of the two keys would be dropped. */
  | { step: 'taken' };

/**
 * A signed-in person adds another way in. They proved the sign-in itself
 * (a code, a provider round trip), so no address needs vouching: holding the
 * account and the sign-in at once is the proof.
 */
export async function planAddSignIn(
  account: string,
  signIn: string,
  resolve: (signIn: string) => Promise<KnownAccount | null>,
): Promise<AddPlan> {
  const have = await resolve(signIn);
  if (!have) return { step: 'link', signIn };
  return have.account === account ? { step: 'already' } : { step: 'taken' };
}
