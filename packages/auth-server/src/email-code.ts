// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Email sign-in by code, the server half: what must be REMEMBERED about a
// ticket (the rules and the ticket itself are `@holons/core/auth`
// email-code.ts). Two things, both in the revocation store the sessions
// already use:
//
//   - the guesses spent on it. Six digits are a million codes; a ticket
//     takes EMAIL_CODE_ATTEMPTS of them and is then dead, right code or not;
//   - that it was used: the right code opens it once;
//   - the tries made on its ADDRESS today. A ticket's five guesses would
//     otherwise renew with every new code: asked for often enough, an inbox
//     nobody watches falls to guessing within months. An address takes
//     EMAIL_CODE_TRIES_PER_DAY tries a day, right or wrong, across tickets.
//
// On a single node that store is a file; several instances need a shared
// one, or each would count its own guesses.

import { createHash } from "node:crypto";
import {
  EMAIL_CODE_ATTEMPTS,
  emailCodeMatches,
  normalizeEmailCode,
  verifyEmailCodeTicket,
  type SessionRevocationStore,
} from "@holons/core/auth";

export type EmailCodeFailure =
  /** Not a ticket of ours. */
  | "invalid"
  | "expired"
  /** Not the code; `left` guesses remain. */
  | "wrong"
  /** Out of guesses: ask for a new code. */
  | "locked"
  /** The address has had its tries for today: wait. */
  | "paused"
  /** Already used. */
  | "used";

export type EmailCodeResult =
  | { ok: true; email: string }
  | { ok: false; reason: EmailCodeFailure; left?: number };

/**
 * Tries an address takes in a day (UTC), across every code sent to it. A
 * person signs in a handful of times a day at most; a guesser gets 30 in a
 * million.
 */
export const EMAIL_CODE_TRIES_PER_DAY = 30;
const DAY_S = 24 * 60 * 60;

/**
 * Redeem a code against its ticket. Every guess that looks like a code
 * spends one of the ticket's attempts BEFORE it is compared, so guesses
 * raced in parallel cannot outrun the count.
 */
export async function redeemEmailCode(
  ticket: unknown,
  code: unknown,
  ctx: { secret: string; store: SessionRevocationStore; now?: number },
): Promise<EmailCodeResult> {
  const verdict = verifyEmailCodeTicket(ticket, {
    secret: ctx.secret,
    now: ctx.now,
  });
  if (!verdict.ok)
    return {
      ok: false,
      reason: verdict.reason === "expired" ? "expired" : "invalid",
    };
  const t = verdict.ticket;
  // Not six digits: a slip of the hand, not a guess.
  if (!normalizeEmailCode(code))
    return { ok: false, reason: "wrong", left: EMAIL_CODE_ATTEMPTS };
  let attempt = 0;
  for (let i = 1; i <= EMAIL_CODE_ATTEMPTS && !attempt; i++) {
    if (await ctx.store.consume(`emailcode:${t.nonce}:try:${i}`, t.exp))
      attempt = i;
  }
  if (!attempt) return { ok: false, reason: "locked" };
  // …and one of its address's tries for today, counted the same way.
  const now = ctx.now ?? Math.floor(Date.now() / 1000);
  const day = Math.floor(now / DAY_S);
  const address = createHash("sha256")
    .update(t.email)
    .digest("base64url")
    .slice(0, 22);
  let today = 0;
  for (let i = 1; i <= EMAIL_CODE_TRIES_PER_DAY && !today; i++) {
    if (
      await ctx.store.consume(
        `emailcode:day:${day}:${address}:${i}`,
        (day + 1) * DAY_S,
      )
    )
      today = i;
  }
  if (!today) return { ok: false, reason: "paused" };
  if (!emailCodeMatches(t, code, ctx.secret)) {
    const left = EMAIL_CODE_ATTEMPTS - attempt;
    return left > 0
      ? { ok: false, reason: "wrong", left }
      : { ok: false, reason: "locked" };
  }
  if (!(await ctx.store.consume(`emailcode:${t.nonce}:used`, t.exp)))
    return { ok: false, reason: "used" };
  return { ok: true, email: t.email };
}
