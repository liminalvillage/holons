// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Sign in with WhatsApp (or Signal): the person sends `login <code>` to the
// deployment's bot, and the bot vouches for which account sent it. The
// protocol is @holons/core/auth chat-login.ts; the server half is
// @holons/auth-server chat-login.ts, used as it is. This file wires it:
//
//   start   a code, and its ticket in an httpOnly cookie of this browser
//           (with the code to show and where the trip goes back to);
//   poll    has the bot confirmed? Then the session is made, or the sign-in
//           linked to the account signed in here, as any provider's arrival
//           is (`arrive`), and the browser is told where to go.
//
// The cookie, not the page, holds the sign-in: the person leaves for
// WhatsApp, and the page they come back to (or reload, or reopen) carries on.
//
// What this server lacks is the bots' master secret: it never holds it. The
// two keys the protocol needs from it (the code ids' MAC key and the seal
// key) come from the signer (`IdContext.chat.custody`). The auth-server half
// asks for DERIVED custody because, on a tenant server, the session's key is
// then the very member key the bot uses; here the signer gives that key
// instead, when its lazy import lists the chat app. So the context it is
// handed says "derived" over a custody that can derive nothing.

import { isRedirect, type Cookies } from "@sveltejs/kit";
import {
  chatLoginReady,
  chatLoginRelayReader,
  chatSignInStatus,
  startChatSignIn,
  type AuthContext,
  type ChatLoginReader,
} from "@holons/auth-server";
import {
  chatLoginSealKey,
  isMethodAllowed,
  safeReturnTo,
  type ChatSurface,
} from "@holons/core/auth";
import { ready, type IdContext } from "./context";
import { arrive } from "./provider";
import { currentSession } from "./who";

export const CHAT_APPS: readonly ChatSurface[] = ["whatsapp", "signal"];
export const CHAT_NAMES: Record<ChatSurface, string> = {
  whatsapp: "WhatsApp",
  signal: "Signal",
};

export function isChatApp(v: unknown): v is ChatSurface {
  return typeof v === "string" && (CHAT_APPS as readonly string[]).includes(v);
}

const COOKIE = "id_chat";
/** A little longer than a code lives: an expired code still says so. */
const COOKIE_S = 15 * 60;

/** A chat sign-in under way in this browser. */
export interface PendingChat {
  app: ChatSurface;
  code: string;
  ticket: string;
  /** The bot's number, digits. */
  number: string;
  /** Opens the chat (WhatsApp: the message filled in). */
  url: string;
  /** What to send. */
  text: string;
  /** Unix seconds. */
  exp: number;
  /** Add the app to the account signed in here, rather than sign in. */
  link: boolean;
  /** Where "another way in" goes back to. */
  back: string;
}

const views = new WeakMap<IdContext, AuthContext>();
/** The auth context the chat half runs on (see the header). */
function chatAuth(ctx: IdContext): AuthContext | null {
  if (!ctx.chat.custody) return null;
  const hit = views.get(ctx);
  if (hit) return hit;
  const v: AuthContext = {
    ...ctx.auth,
    custody: ctx.chat.custody,
    policy: { ...ctx.auth.policy, keyCustody: "derived" },
  };
  views.set(ctx, v);
  return v;
}

/** Set when the signer refused the chat keys: it lacks the secret. */
let refused: string | null = null;

/** Can this server sign people in with `app`? */
export function chatOffered(ctx: IdContext, app: ChatSurface): boolean {
  const a = chatAuth(ctx);
  return (
    !refused &&
    !!a &&
    !!ctx.auth.jwtSecret &&
    !!ctx.auth.signer &&
    isMethodAllowed(ctx.auth.policy, app) &&
    chatLoginReady(a, app)
  );
}

/**
 * Ask the signer for the chat keys once, at start: a signer without the
 * secret turns the buttons off and says why in the log.
 */
export async function checkChat(ctx: IdContext): Promise<void> {
  const custody = ctx.chat.custody;
  if (!custody || !CHAT_APPS.some((app) => ctx.auth.chatLogin[app])) return;
  try {
    await chatLoginSealKey(custody);
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err);
    // A refusal is the signer's word; anything else (not up yet) is retried
    // on the first sign-in.
    if (/not shared|no derivation secret/.test(msg)) refused = msg;
    console.error(`[id] chat sign-in: ${msg}`);
  }
}

let liveReader: (ChatLoginReader & { close(): void }) | null = null;
function relayReader(ctx: IdContext): ChatLoginReader {
  liveReader ??= chatLoginRelayReader({
    relays: ctx.chat.relays,
    appName: ctx.chat.appName,
    authors: ctx.chat.authors,
  });
  return liveReader;
}

const toB64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const fromB64 = (s: string) => Buffer.from(s, "base64url").toString("utf8");

/** The chat sign-in this browser has under way, if any. */
export function pendingChat(cookies: Cookies): PendingChat | null {
  const raw = cookies.get(COOKIE);
  if (!raw) return null;
  try {
    const p = JSON.parse(fromB64(raw)) as PendingChat;
    if (
      !isChatApp(p.app) ||
      typeof p.ticket !== "string" ||
      typeof p.code !== "string" ||
      typeof p.exp !== "number"
    )
      return null;
    return {
      ...p,
      link: p.link === true,
      back: safeReturnTo(p.back) ?? "/account",
    };
  } catch {
    return null;
  }
}

export function dropChat(cookies: Cookies): void {
  cookies.delete(COOKIE, { path: "/" });
}

export type StartResult =
  | { ok: true; pending: PendingChat }
  | { ok: false; error: "off" | "rate" };

/**
 * A new code for this browser. `link` is only ever true for a form posted
 * from this site, and only counts for someone signed in (see `rememberTrip`).
 */
export async function startChat(
  cookies: Cookies,
  url: URL,
  ctx: IdContext,
  app: ChatSurface,
  opts: { link: boolean; returnTo?: string | null; ip: string },
): Promise<StartResult> {
  const a = chatAuth(ctx);
  if (!a || !ready(ctx) || !chatOffered(ctx, app))
    return { ok: false, error: "off" };
  const link = opts.link && !!(await currentSession(cookies, ctx));
  let s: Awaited<ReturnType<typeof startChatSignIn>>;
  try {
    s = await startChatSignIn(a, {
      provider: app,
      returnTo: opts.returnTo ?? undefined,
      client: opts.ip,
      limits: ctx.limits.chat,
    });
  } catch (err) {
    console.error("[id] chat sign-in start failed:", (err as Error)?.message);
    return { ok: false, error: "off" };
  }
  if (!s.ok) return { ok: false, error: s.reason === "rate" ? "rate" : "off" };
  const pending: PendingChat = {
    app,
    code: s.code,
    ticket: s.ticket,
    number: s.number,
    url: s.url,
    text: s.text,
    exp: s.expiresAt,
    link,
    back: link ? "/account" : (safeReturnTo(opts.returnTo) ?? "/account"),
  };
  cookies.set(COOKIE, toB64(JSON.stringify(pending)), {
    path: "/",
    httpOnly: true,
    secure: url.protocol === "https:",
    sameSite: "lax",
    maxAge: COOKIE_S,
  });
  return { ok: true, pending };
}

export type PollResult =
  | { state: "pending"; expiresAt: number }
  | { state: "done"; to: string }
  /** No chat sign-in under way in this browser. */
  | { state: "none" }
  | { state: "off" | "expired" | "used" | "gone" };

/**
 * Has the bot confirmed this browser's code? Done, the browser is signed in
 * (or the app linked) exactly as after a provider's round trip.
 */
export async function pollChat(
  cookies: Cookies,
  url: URL,
  ctx: IdContext,
  app: ChatSurface,
  reader: ChatLoginReader = relayReader(ctx),
): Promise<PollResult> {
  const p = pendingChat(cookies);
  if (!p || p.app !== app) return { state: "none" };
  const a = chatAuth(ctx);
  if (!a || !ready(ctx)) return { state: "off" };
  let out: Awaited<ReturnType<typeof chatSignInStatus>>;
  try {
    out = await chatSignInStatus(a, {
      ticket: p.ticket,
      reader,
      limits: ctx.limits.chat,
    });
  } catch (err) {
    // The signer or the relays are not answering: ask again later.
    console.error("[id] chat sign-in status:", (err as Error)?.message);
    return { state: "pending", expiresAt: p.exp };
  }
  if (!out.ok) {
    if (out.reason === "expired" || out.reason === "used")
      return { state: out.reason };
    return { state: out.reason === "unavailable" ? "off" : "gone" };
  }
  if (out.state === "pending")
    return { state: "pending", expiresAt: out.expiresAt };
  dropChat(cookies);
  try {
    await arrive(cookies, url, ctx, out.identity, {
      returnTo: out.returnTo ?? null,
      link: p.link,
    });
  } catch (e) {
    if (isRedirect(e)) return { state: "done", to: e.location };
    throw e;
  }
  return { state: "done", to: "/account" };
}
