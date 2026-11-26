// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// What this server's sign-in offers and the edition's key policy, from
// GET /api/auth/config (core `publicAuthConfig`). The server enforces the
// policy; this store only lets the UI render it (which sign-in buttons, whether
// "Export key" / "Switch identity" exist).
//
// Until the config arrives: a community build assumes today's UI; an org
// build (VITE_HOLONS_EDITION=org) assumes the strict policy, so a key-export
// button never flashes up on a custodial-only deployment.

import { derived, get, writable } from "svelte/store";
import { browser } from "$app/environment";
import {
  DEFAULT_PUBLIC_AUTH_CONFIG,
  type LoginMethod,
  type PublicAuthConfig,
} from "@holons/core/auth";
import { parseEdition } from "@holons/core/edition";

const ORG_BUILD = parseEdition(import.meta.env.VITE_HOLONS_EDITION) === "org";

const INITIAL: PublicAuthConfig = ORG_BUILD
  ? {
      edition: "org",
      methods: [],
      oidcProviders: [],
      allowKeyExport: false,
      custodialOnly: true,
    }
  : DEFAULT_PUBLIC_AUTH_CONFIG;

export const authConfig = writable<PublicAuthConfig>(INITIAL);
/** Has the server's answer arrived (vs. the build-time assumption)? */
export const authConfigLoaded = writable(false);

let pending: Promise<PublicAuthConfig> | null = null;

/** Fetch the server's config once per page load (idempotent). */
export function loadAuthConfig(): Promise<PublicAuthConfig> {
  if (!browser) return Promise.resolve(get(authConfig));
  pending ??= (async () => {
    try {
      const res = await fetch("/api/auth/config", {
        headers: { Accept: "application/json" },
      });
      if (res.ok) {
        const cfg = (await res.json()) as PublicAuthConfig;
        if (Array.isArray(cfg?.methods)) authConfig.set(cfg);
      }
    } catch {
      /* keep the build-time assumption */
    }
    authConfigLoaded.set(true);
    return get(authConfig);
  })();
  return pending;
}

/** May the signed-in UI reveal the signing key or switch to another key? */
export const allowKeyExport = derived(authConfig, ($c) => $c.allowKeyExport);

/** Is this sign-in method offered here? */
export const methodOffered = derived(
  authConfig,
  ($c) => (m: LoginMethod) => $c.methods.includes(m),
);
