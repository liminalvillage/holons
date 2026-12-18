// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The two halves of an email code as form actions use them: send one, check
// one. The ticket (core `startEmailCode`) rides in an httpOnly cookie, so the
// page that asked is the page that answers — the reason codes exist.

import type { Cookies, RequestEvent } from "@sveltejs/kit";
import { redeemEmailCode } from "@holons/auth-server";
import {
  EMAIL_CODE_TTL_S,
  emailCodeEmail,
  isEmailAllowed,
  normalizeEmail,
  startEmailCode,
  verifyEmailCodeTicket,
} from "@holons/core/auth";
import type { IdContext } from "./context";

/** The sign-in (or prove-my-address) ticket, and the add-an-address one. */
export type TicketCookie = "id_ticket" | "id_add_ticket";

export type CodeError =
  | "bad-email"
  | "domain"
  | "rate"
  | "send-failed"
  | "off"
  | "wrong"
  | "locked"
  | "expired"
  | "used";

/** The address a code was last sent to from this browser, if still good. */
export function pendingEmail(
  cookies: Cookies,
  ctx: IdContext,
  cookie: TicketCookie = "id_ticket",
): string | null {
  const v = verifyEmailCodeTicket(cookies.get(cookie), {
    secret: ctx.auth.jwtSecret,
  });
  return v.ok ? v.ticket.email : null;
}

export function dropTicket(
  cookies: Cookies,
  cookie: TicketCookie = "id_ticket",
): void {
  cookies.delete(cookie, { path: "/" });
}

/** Mail a code to `rawEmail` and keep its ticket. */
export async function sendCode(
  event: RequestEvent,
  ctx: IdContext,
  rawEmail: unknown,
  opts: { cookie?: TicketCookie; appName?: string } = {},
): Promise<
  { ok: true; email: string } | { ok: false; error: CodeError; email?: string }
> {
  const typed =
    typeof rawEmail === "string" ? rawEmail.trim().slice(0, 254) : "";
  const email = normalizeEmail(typed);
  if (!email) return { ok: false, error: "bad-email", email: typed };
  if (!ctx.auth.email || !ctx.auth.jwtSecret)
    return { ok: false, error: "off", email };
  if (!isEmailAllowed(ctx.auth.policy, email))
    return { ok: false, error: "domain", email };
  if (
    !ctx.limits.sendByIp.hit(event.getClientAddress()) ||
    !ctx.limits.sendByAddress.hit(email)
  )
    return { ok: false, error: "rate", email };
  const started = startEmailCode({ email, secret: ctx.auth.jwtSecret });
  try {
    await ctx.auth.email.send({
      to: email,
      ...emailCodeEmail({
        code: started.code,
        appName: opts.appName ?? ctx.name,
        lang: event.locals.lang,
      }),
    });
  } catch (err) {
    console.error("[id] sending a code failed:", (err as Error)?.message);
    return { ok: false, error: "send-failed", email };
  }
  event.cookies.set(opts.cookie ?? "id_ticket", started.ticket, {
    path: "/",
    httpOnly: true,
    secure: event.url.protocol === "https:",
    sameSite: "lax",
    maxAge: EMAIL_CODE_TTL_S,
  });
  return { ok: true, email };
}

/** Check a typed code against this browser's ticket. */
export async function checkCode(
  event: RequestEvent,
  ctx: IdContext,
  code: unknown,
  cookie: TicketCookie = "id_ticket",
): Promise<
  { ok: true; email: string } | { ok: false; error: CodeError; left?: number }
> {
  if (!ctx.limits.tryByIp.hit(event.getClientAddress()))
    return { ok: false, error: "rate" };
  const res = await redeemEmailCode(event.cookies.get(cookie), code, {
    secret: ctx.auth.jwtSecret,
    store: ctx.auth.session.store,
  });
  if (res.ok) {
    dropTicket(event.cookies, cookie);
    return res;
  }
  if (res.reason === "wrong")
    return { ok: false, error: "wrong", left: res.left };
  // The address has had its tries for today: the ticket stays, to wait with.
  if (res.reason === "paused") return { ok: false, error: "rate" };
  // A dead ticket is no use: the next step is a new code.
  dropTicket(event.cookies, cookie);
  return {
    ok: false,
    error: res.reason === "invalid" ? "expired" : res.reason,
  };
}
