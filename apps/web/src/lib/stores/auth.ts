// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Which provider the current session came from, and the ONE logout
// (this device, or everywhere).
//
// The secret itself lives in nostrStore (as it always has); this store only
// remembers provider + label so a reload can restore a key-based session
// without any network round-trip, and so menus can say "Passkey" or
// a name instead of a bare npub.

import { apiFetch, apiUrl, isNative, setNativeSession } from "$lib/native/api";
import { writable, derived, get } from "svelte/store";
import { browser } from "$app/environment";
import type { AuthIdentity, AuthProvider } from "@holons/core/auth";

import { signAuthEvent } from "@holons/core/auth";
import { nostrStore } from "./nostr";
import type { ProviderLogin } from "$lib/auth/types";

const STORAGE_KEY = "holons_auth";

export interface AuthState {
  provider: AuthProvider | null;
  identity: AuthIdentity | null;
}

function readPersisted(): AuthState {
  if (!browser) return { provider: null, identity: null };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { provider: null, identity: null };
    const parsed = JSON.parse(raw) as AuthState;
    return parsed?.identity?.pubkey
      ? parsed
      : { provider: null, identity: null };
  } catch {
    return { provider: null, identity: null };
  }
}

function persist(state: AuthState) {
  if (!browser) return;
  try {
    if (state.identity)
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* storage blocked — session still works in-memory */
  }
}

function createAuthStore() {
  const store = writable<AuthState>({ provider: null, identity: null });

  /** Best-effort server session so gated APIs (AI breakdown, …) accept us. */
  async function mintServerSession(login: ProviderLogin) {
    try {
      // The NIP-98 proof names the route's absolute URL — the deploy's, from
      // the app (native/api.ts), else this origin's.
      const url = new URL(apiUrl("/api/auth/key"), location.href).href;
      const event = signAuthEvent({ url, method: "POST" }, login.privateKey);
      const res = await apiFetch("/api/auth/key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event, provider: login.identity.provider }),
      });
      if (isNative && res.ok) {
        const { session } = await res.json();
        if (session) await setNativeSession(session);
      }
    } catch (err) {
      console.warn(
        "Could not mint a server session (continuing locally):",
        err,
      );
    }
  }

  return {
    subscribe: store.subscribe,

    /** Adopt a provider login: key → nostrStore, provider → here, cookie → server. */
    async completeLogin(login: ProviderLogin): Promise<void> {
      nostrStore.setSessionKey(login.privateKey);
      const state = {
        provider: login.identity.provider,
        identity: login.identity,
      };
      store.set(state);
      persist(state);
      await mintServerSession(login);
    },

    /**
     * Restore a session from local state alone. Returns the identity when
     * nostrStore holds the key it names; otherwise null (sign in again).
     */
    restore(): AuthIdentity | null {
      const saved = readPersisted();
      if (!saved.identity || !saved.provider) return null;
      const key = nostrStore.getState();
      if (!key.privateKey || key.publicKey !== saved.identity.pubkey)
        return null;
      store.set(saved);
      // The key is here for good, the server's session is not (Business
      // sessions are short): start a fresh one in the background.
      void mintServerSession({
        privateKey: key.privateKey,
        publicKey: key.publicKey,
        identity: saved.identity,
      });
      return saved.identity;
    },

    /**
     * The single logout path: cookie, key, provider, then reload to the
     * splash. `everywhere` also ends this identity's sessions on every other
     * device (server-side revocation).
     */
    async logout(opts: { everywhere?: boolean } = {}): Promise<void> {
      if (!browser) return;
      try {
        await apiFetch(
          `/api/auth/session${opts.everywhere ? "?scope=all" : ""}`,
          { method: "DELETE" },
        );
        await setNativeSession(null);
      } catch {
        /* best effort */
      }
      nostrStore.clearKey();
      persist({ provider: null, identity: null });
      store.set({ provider: null, identity: null });
      sessionStorage.setItem("just_logged_out", "true");
      window.location.href = "/";
    },

    getState: () => get(store),
  };
}

export const authStore = createAuthStore();
export const authProvider = derived(authStore, ($s) => $s.provider);
export const authIdentity = derived(authStore, ($s) => $s.identity);
