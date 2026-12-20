// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Who is signed in here. The map is public; signing in is what makes it
// yours — your seats, your wallet, what you can collect;
// viewing is always open. Two kinds of identity resolve into ONE store:
//
//  - Telegram (suggested): OpenID Connect via our serverless endpoints (see
//    src/lib/server/telegramAuth.ts and src/routes/api/auth/*) — the browser
//    is redirected to Telegram and back, the server verifies the id_token and
//    sets an httpOnly session cookie.
//  - Your own key (nsec import or Ethereum wallet, see src/lib/login/*): the
//    key is resolved client-side, ownership is proven to the server with a
//    NIP-98 event (POST /api/auth/key) for the same session cookie, and the
//    key is adopted in-memory as this session's signing identity.
//
// By default we never hold a Telegram user's signing key — writes are signed
// by the kiosk's own device key (see holosphere.ts) and record the user as the
// actor via `actingAs`, mirroring how the bot writes on behalf of chat
// members. A key login (nsec, passkey, wallet) adopts the user's own key for
// the session (sessionKey.ts); a person's several keys are tied together by
// kind-31926 attestations, never by a server-held vault. Adopted keys live in
// memory only and are dropped on logout — key users fall back to the device
// key + `actingAs` after a reload, same as everyone else.

import { writable, derived, get } from "svelte/store";
import {
  cleanOwnName,
  isPlaceholderName,
  offeredName,
  shortId,
  userName,
} from "@holons/core/identity";
import { signAuthEvent } from "@holons/core/auth";
import type { ProviderLogin } from "./login/types";
import { importNostrKey } from "./login/nostrKey";
import {
  forgetRememberedKey,
  nameRememberedKey,
  relabelRememberedKey,
  rememberKey,
} from "./rememberKey";
import { labelOf } from "./graph";
import {
  flushMyName,
  learnNames,
  offerMyName,
  ownName,
  personNames,
} from "./names";

/** The signed-in editor: a Telegram profile, or a bare key identity whose
 *  id (= personal holon id) is the Nostr pubkey hex. */
export interface FlowsUser {
  id: number | string;
  provider: "telegram" | "nostr" | "ethereum";
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
}

/** Kept name-compatible with the old Telegram-only store's consumers. */
export type TelegramUser = FlowsUser;

export const currentUser = writable<FlowsUser | null>(null);
export const isLoggedIn = derived(currentUser, (u) => u != null);

/** Whether a login overlay is currently requested. */
export const loginOpen = writable<boolean>(false);

function normalize(u: any): FlowsUser | null {
  if (!u || u.id == null) return null;
  return {
    id: typeof u.id === "number" ? u.id : Number(u.id) || String(u.id),
    provider: "telegram",
    first_name: u.first_name ?? "",
    last_name: u.last_name,
    username: u.username,
    photo_url: u.photo_url,
  };
}

function keyUser(
  pubkey: string,
  provider: "nostr" | "ethereum",
  label?: string,
): FlowsUser {
  return {
    id: pubkey,
    provider,
    // No stand-in: a key user's name is READ off the map (`hydrateKeyUser`).
    // Until then the screen shows the short npub through `displayName`.
    first_name: label && !isPlaceholderName(label, pubkey) ? label : "",
  };
}

/**
 * Name a key user from the map: a party the snapshot names is shown by that
 * name. A key remembered on this device without a name is given it too, so
 * the next "Welcome back" greets its holder by name before any relay answers.
 */
async function hydrateKeyUser(pubkey: string): Promise<void> {
  const name = (found: string | undefined) => {
    if (!found || isPlaceholderName(found, pubkey)) return;
    nameRememberedKey(pubkey, found);
    currentUser.update((u) => {
      if (!u || String(u.id) !== pubkey || u.first_name) return u;
      return { ...u, first_name: found };
    });
  };
  name(labelOf(pubkey));
  // Not on the map, or there by key alone: the name they published for it.
  await learnNames([pubkey]);
  name(get(personNames)[pubkey.toLowerCase()]);
}

// What the relays turned out to hold for the key signed in with: a name
// only brought along gives way to the one its holder had published.
ownName.subscribe((own) => {
  if (!own?.name) return;
  const me = get(currentUser);
  if (!me || me.provider === "telegram") return;
  if (String(me.id).toLowerCase() !== own.pubkey) return;
  relabelRememberedKey(own.pubkey, own.name);
  if (me.first_name === own.name && !me.last_name) return;
  currentUser.update((u) =>
    u && String(u.id).toLowerCase() === own.pubkey
      ? { ...u, first_name: own.name, last_name: undefined }
      : u,
  );
});

/**
 * Resolve the current identity from the server session (or the dev-only
 * auto-login in non-prod). Call once on mount; updates the store reactively.
 */
export async function initAuth(): Promise<void> {
  if (typeof window === "undefined") return;
  try {
    const res = await fetch("/api/auth/session");
    if (res.ok) {
      const { user, key, nostrPrivateKey } = await res.json();
      currentUser.set(
        key ? keyUser(key.pubkey, key.provider) : normalize(user),
      );
      if (key) void hydrateKeyUser(key.pubkey);
      // A Telegram login brings its derived key when the server has the
      // secret: adopted in memory, so the person signs as the member the
      // bot already linked to their chats — the same key as on the web.
      // Nothing is persisted here; the cookie re-derives it on every load.
      if (!key && typeof nostrPrivateKey === "string" && nostrPrivateKey) {
        const { adoptSessionKey } = await import("./sessionKey");
        const pubkey = await adoptSessionKey(nostrPrivateKey);
        // They already have a name — Telegram's: it becomes the published
        // name of the key they sign with, unless that key has one already.
        const brought = offeredName(normalize(user));
        if (pubkey && brought) offerMyName(pubkey, brought, "fill");
      }
      return;
    }
  } catch {
    /* offline / not logged in */
  }
  currentUser.set(null);
}

/**
 * Begin the Telegram OIDC login (full-page redirect via our /login endpoint).
 * The current location rides along as `returnTo` so the round-trip lands back
 * on the same board, tab and card (`/liminal/tasks?task=…`) — not the root.
 */
export function login(): void {
  if (typeof window === "undefined") return;
  loginOpen.set(false);
  const returnTo =
    window.location.pathname + window.location.search + window.location.hash;
  window.location.href =
    "/api/auth/telegram/login?returnTo=" + encodeURIComponent(returnTo);
}

/**
 * Adopt a key-based provider login: prove key ownership to the server for the
 * session cookie (best effort — identity works locally without it), sign in,
 * and adopt the key in-memory so this session's writes are signed as the user.
 */
export async function loginWithKey(
  providerLogin: ProviderLogin,
  opts: KeyLoginOptions = {},
): Promise<void> {
  const called = cleanOwnName(opts.name, providerLogin.publicKey);
  if (called)
    providerLogin = {
      ...providerLogin,
      identity: { ...providerLogin.identity, label: called },
    };
  if (opts.pin) {
    // Sealing is slow on purpose (scrypt): let the busy state paint first.
    await new Promise((r) => setTimeout(r, 30));
    rememberKey(providerLogin.privateKey, opts.pin, {
      pubkey: providerLogin.publicKey,
      provider:
        providerLogin.identity.provider === "ethereum" ? "ethereum" : "nostr",
      label: providerLogin.identity.label,
    });
  }
  try {
    const url = `${location.origin}/api/auth/key`;
    const event = signAuthEvent(
      { url, method: "POST" },
      providerLogin.privateKey,
    );
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event,
        provider: providerLogin.identity.provider,
      }),
    });
  } catch (err) {
    console.warn(
      "[flows] could not mint a server session (continuing locally):",
      err,
    );
  }
  const provider =
    providerLogin.identity.provider === "ethereum" ? "ethereum" : "nostr";
  currentUser.set(
    keyUser(providerLogin.publicKey, provider, providerLogin.identity.label),
  );
  const { adoptSessionKey } = await import("./sessionKey");
  await adoptSessionKey(providerLogin.privateKey);
  // The name goes out as theirs (typed for a new key) or only if the key
  // has none (asked for, or found, on a key brought in). A name typed on an
  // earlier visit that no relay took yet goes out now too.
  if (called)
    offerMyName(
      providerLogin.publicKey,
      { first_name: called },
      opts.fill ? "fill" : "set",
    );
  else void flushMyName();
  void hydrateKeyUser(providerLogin.publicKey);
  loginOpen.set(false);
}

/** What a key login may bring besides the key. */
export interface KeyLoginOptions {
  /** Seal the key on this device under this PIN, so a reload can bring it back. */
  pin?: string;
  /** What the person wants to be called: published as their name. */
  name?: string;
  /**
   * The name is for a key brought in from before: it is published only if
   * that key has no published name — theirs is never written over.
   */
  fill?: boolean;
}

/**
 * Change what the signed-in person is called: on screen at once, on the key
 * remembered here, and published as their name (kept on this device and
 * tried again while no relay takes it). Needs their own key. `fill`: the
 * name was asked for because none was found — one they had published stands.
 */
export async function renameMyself(
  name: string,
  opts: { fill?: boolean } = {},
): Promise<void> {
  const me = get(currentUser);
  const { getSessionSecret, sessionKeyPub } = await import("./sessionKey");
  const pubkey = get(sessionKeyPub);
  const called = cleanOwnName(name, pubkey);
  if (!called || !me || !getSessionSecret() || !pubkey)
    throw new Error("no-key");
  offerMyName(pubkey, { first_name: called }, opts.fill ? "fill" : "set");
  if (me.provider === "telegram") return;
  currentUser.update((u) =>
    u ? { ...u, first_name: called, last_name: undefined } : u,
  );
  relabelRememberedKey(pubkey, called);
}

/**
 * Sign back in with a key this device remembered (lib/rememberKey.ts), once
 * its PIN opened it: the same path as a fresh key login, so the session
 * cookie is re-minted and the key adopted in memory.
 */
export async function resumeKeyLogin(
  secretHex: string,
  provider: "nostr" | "ethereum" | "passkey",
  label?: string,
): Promise<void> {
  const providerLogin = importNostrKey(secretHex);
  providerLogin.identity = {
    ...providerLogin.identity,
    provider,
    ...(label ? { label } : {}),
  };
  await loginWithKey(providerLogin);
}

export async function logout(): Promise<void> {
  try {
    await fetch("/api/auth/session", { method: "DELETE" });
  } catch {
    /* best effort */
  }
  // Leaving means leaving: a key remembered on this device goes too.
  forgetRememberedKey();
  currentUser.set(null);
  // A shared kiosk must not keep signing as the departed user: drop the
  // paired/adopted session key (in-memory only) along with the identity.
  const { dropSessionKey } = await import("./sessionKey");
  await dropSessionKey();
}

/** Friendly display name for the logged-in user. */
export function displayName(u: FlowsUser): string {
  const named = userName(u, {
    lastName: "initial",
    idFallback: false,
    unknown: "",
  });
  if (named) return named;
  const found = labelOf(String(u.id));
  return found && found !== String(u.id) ? found : shortId(u.id);
}

/**
 * `actingAs` resolver for `writeWithIdentity`: the user's personal holon id
 * (their Telegram user id, or their pubkey hex), or null when not logged in.
 */
export function actingAs(): string | null {
  const u = get(currentUser);
  return u ? String(u.id) : null;
}
