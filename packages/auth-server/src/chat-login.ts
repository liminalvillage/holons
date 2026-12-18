// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Sign in with WhatsApp or Signal: the server half (the protocol, and why it
// is sound, is @holons/core/auth chat-login.ts). Each app wires two routes:
//
//   POST start  {provider, returnTo?, native?}
//               → {code, ticket, url, number, text, expiresAt}
//               The page shows the code and a link to the bot; the browser
//               keeps the ticket.
//   POST status {ticket}
//               → pending until the bot has seen `login <code>` from the
//               person's account, then the identity to mint a session for.
//
// The relay read is a port (`reader`): the app owns its holosphere.

import { createRateLimiter, type RateLimiter } from "./rate-limit.js";
import {
  chatLinkSecret,
  chatLoginSealKey,
  chatLoginText,
  chatLoginUrl,
  isChatSurface,
  isMethodAllowed,
  openChatLogin,
  openChatLoginAmong,
  readChatLogin,
  readChatLogins,
  startChatLogin,
  verifyChatLoginTicket,
  type ChatSurface,
  type KeyCustody,
} from "@holons/core/auth";
import { chatLoginReady, type AuthContext } from "./context.js";
import type { SessionIdentity } from "./session.js";

/** Reads the shared link-code namespace (a holosphere's `get`). */
export interface ChatLoginReader {
  get(holon: string, lens: string, key: string): Promise<unknown>;
  /**
   * Every record under that key, newest first, where the store keeps one
   * per author (relays): the confirmation is then the one whose seal opens,
   * and a stranger's record beside it changes nothing.
   */
  all?(holon: string, lens: string, key: string): Promise<unknown[]>;
}

export type ChatLoginFailure = {
  ok: false;
  status: number;
  error: string;
  /** Why, for a page that words it itself. */
  reason?: "unavailable" | "invalid" | "expired" | "used" | "gone" | "rate";
};

/**
 * The two limits every server that offers chat sign-in keeps (one object
 * per process, handed to both calls): codes made per caller, and status
 * polls per sign-in, since each poll is a question to the relays.
 */
export interface ChatLoginLimits {
  start: RateLimiter;
  poll: RateLimiter;
}

export function createChatLoginLimits(): ChatLoginLimits {
  return {
    start: createRateLimiter({ limit: 12, windowMs: 10 * 60_000 }),
    // The waiting pages ask every 2.5 s.
    poll: createRateLimiter({ limit: 2, windowMs: 2000 }),
  };
}

const NAMES: Record<ChatSurface, string> = {
  whatsapp: "WhatsApp",
  signal: "Signal",
};

// The two custody-derived secrets, once per custody (KMS custody pays a round trip).
const secrets = new WeakMap<
  KeyCustody,
  Promise<{ idSecret: string; sealKey: Uint8Array }>
>();
function secretsOf(custody: KeyCustody) {
  let hit = secrets.get(custody);
  if (!hit) {
    hit = Promise.all([
      chatLinkSecret(custody),
      chatLoginSealKey(custody),
    ]).then(([idSecret, sealKey]) => ({ idSecret, sealKey }));
    hit.catch(() => secrets.delete(custody));
    secrets.set(custody, hit);
  }
  return hit;
}

function unavailable(app: string): ChatLoginFailure {
  return {
    ok: false,
    status: 404,
    error: `${app} sign-in is not available on this server.`,
    reason: "unavailable",
  };
}

/** Start a chat sign-in for the browser (or native app) that asked. */
export async function startChatSignIn(
  ctx: AuthContext,
  input: {
    provider: unknown;
    returnTo?: unknown;
    nativeChallenge?: string;
    /** Who asks (an address), for `limits.start`. */
    client?: string;
    limits?: ChatLoginLimits;
  },
): Promise<
  | {
      ok: true;
      provider: ChatSurface;
      code: string;
      ticket: string;
      /** Opens the chat with the bot (WhatsApp: text filled in). */
      url: string;
      /** The bot's number, digits (E.164 without +). */
      number: string;
      /** What to send. */
      text: string;
      /** Unix seconds. */
      expiresAt: number;
    }
  | ChatLoginFailure
> {
  const provider = input.provider;
  if (!isChatSurface(provider))
    return { ok: false, status: 400, error: "Unknown chat app." };
  if (
    !isMethodAllowed(ctx.policy, provider) ||
    !chatLoginReady(ctx, provider)
  )
    return unavailable(NAMES[provider]);
  if (input.limits && !input.limits.start.hit(input.client || "unknown"))
    return {
      ok: false,
      status: 429,
      error: "Too many sign-in attempts. Wait a few minutes and try again.",
      reason: "rate",
    };
  const number = ctx.chatLogin[provider]!;
  const { idSecret } = await secretsOf(ctx.custody!);
  const { code, ticket, expiresAt } = startChatLogin({
    provider,
    idSecret,
    ticketSecret: ctx.jwtSecret,
    returnTo: input.returnTo,
    nativeChallenge: input.nativeChallenge,
  });
  return {
    ok: true,
    provider,
    code,
    ticket,
    url: chatLoginUrl(provider, number, code),
    number,
    text: chatLoginText(code),
    expiresAt,
  };
}

/**
 * Has the bot seen the code yet? Once it has, burn it (single use) and say
 * who signed in: the chat account, or — when the account is linked to a
 * Telegram person and this server takes Telegram sign-ins — that person.
 */
export async function chatSignInStatus(
  ctx: AuthContext,
  input: { ticket: unknown; reader: ChatLoginReader; limits?: ChatLoginLimits },
): Promise<
  | { ok: true; state: "pending"; expiresAt: number }
  | {
      ok: true;
      state: "done";
      identity: SessionIdentity;
      returnTo?: string;
      nativeChallenge?: string;
    }
  | ChatLoginFailure
> {
  const v = verifyChatLoginTicket(input.ticket, { secret: ctx.jwtSecret });
  if (!v.ok) {
    return v.reason === "expired"
      ? {
          ok: false,
          status: 410,
          error: "This sign-in code has expired. Start again.",
          reason: "expired",
        }
      : {
          ok: false,
          status: 400,
          error: "This sign-in is not valid.",
          reason: "invalid",
        };
  }
  const t = v.ticket;
  if (
    !isMethodAllowed(ctx.policy, t.provider) ||
    !chatLoginReady(ctx, t.provider)
  )
    return unavailable(NAMES[t.provider]);
  // Asked faster than a page asks: still waiting, and the relays are spared.
  if (input.limits && !input.limits.poll.hit(t.id))
    return { ok: true, state: "pending", expiresAt: t.exp };
  const { sealKey } = await secretsOf(ctx.custody!);
  const sealed = { id: t.id, provider: t.provider, sealKey };
  const opened = input.reader.all
    ? await openChatLoginAmong(await readChatLogins(input.reader, t.id), sealed)
    : await openChatLogin(await readChatLogin(input.reader, t.id), sealed);
  if (!opened.ok) {
    if (opened.reason === "pending")
      return { ok: true, state: "pending", expiresAt: t.exp };
    return {
      ok: false,
      status: 410,
      error: "This sign-in code can no longer be used. Start again.",
      reason: opened.reason === "expired" ? "expired" : "gone",
    };
  }
  // Single use. Remembered until the ticket expires: no status call with
  // it is accepted after that anyway.
  if (!(await ctx.session.store.consume(`chatlogin:${t.id}`, t.exp)))
    return {
      ok: false,
      status: 410,
      error: "This sign-in code was already used. Start again.",
      reason: "used",
    };
  const { grant } = opened;
  const identity: SessionIdentity =
    grant.person && isMethodAllowed(ctx.policy, "telegram")
      ? { kind: "telegram", profile: { id: grant.person } }
      : {
          kind: "custodial",
          provider: grant.provider,
          subject: grant.subject,
          // No stand-in name: the person is named by their profile (kind 0,
          // a hub record), like any key; "WhatsApp's Holon" is no name.
          profile: {},
        };
  return {
    ok: true,
    state: "done",
    identity,
    ...(t.rt ? { returnTo: t.rt } : {}),
    ...(t.chal ? { nativeChallenge: t.chal } : {}),
  };
}
