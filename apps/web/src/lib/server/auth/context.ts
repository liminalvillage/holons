// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The web's auth context. Routes call `authContext()`; nothing else reads
// AUTH_* / NOSTR_DERIVATION_* / OIDC env. What each variable means is
// documented on the shared builder (@holons/auth-server `buildAuthContext`);
// this file adds what is the web's own:
//
//   - the edition is pinned to org (the dashboard IS the Business edition),
//   - the session realm (./session.ts),
//   - KMS SDK clients a deployment registers at startup.
//
// Nobody signs in here but by key (Holons ID, passkey, own key): the custody
// left here derives only the server's own keys (premium billing).
//
// Lives under $lib/server, so it is never bundled into the client.

import { env } from "$env/dynamic/private";
import {
  buildAuthContext as buildSharedAuthContext,
  revocationStoreFromEnv,
  type AuthContext,
} from "@holons/auth-server";
import type {
  CustodyClients,
  EnvLike,
  SessionRevocationStore,
} from "@holons/core/auth";
import { EDITION } from "$lib/editionEnv";
import { SESSION_REALM } from "./session";

export { custodyReady, publicConfigOf } from "@holons/auth-server";
export type { AuthContext };

/**
 * KMS SDK clients the server wires in. None ship by default (no cloud SDK
 * dependency); a deployment that sets KEY_CUSTODY=aws-kms|gcp-kms registers
 * its client here at startup — see docs/identity-custody.md.
 */
const kmsClients: CustodyClients = {};
export function registerKmsClients(clients: CustodyClients): void {
  Object.assign(kmsClients, clients);
  cached = null; // custody depends on the clients: rebuild on next use
}

/**
 * Pure builder (tests pass their own env + store). The edition is pinned to
 * org here, so whatever HOLONS_EDITION the env names, the policy is Business.
 */
export function buildAuthContext(
  raw: EnvLike,
  opts: {
    production: boolean;
    store: SessionRevocationStore;
    clients?: CustodyClients;
  },
): AuthContext {
  return buildSharedAuthContext(keyMethodsOnly(raw), {
    realm: SESSION_REALM,
    edition: EDITION,
    store: opts.store,
    clients: opts.clients,
  });
}

/** The ways in this server has routes for: a key proof (`/api/auth/key`). */
const KEY_METHODS = ["passkey", "nostr"];

/**
 * Whatever AUTH_METHODS lists, only key sign-in exists here: email, OIDC,
 * Telegram and the chat apps are Holons ID's. A list narrows the two.
 */
function keyMethodsOnly(raw: EnvLike): EnvLike {
  const listed = String(raw.AUTH_METHODS ?? "")
    .split(/[\s,]+/)
    .map((m) => m.trim().toLowerCase())
    .filter(Boolean);
  const keep = listed.length
    ? KEY_METHODS.filter((m) => listed.includes(m))
    : KEY_METHODS;
  // An empty list would mean "the defaults": name none of them instead.
  return { ...raw, AUTH_METHODS: keep.length ? keep.join(",") : "-" };
}

let store: SessionRevocationStore | null = null;
let cached: AuthContext | null = null;

/**
 * The server's auth context, built once per process (env is fixed for the
 * process lifetime; registerKmsClients invalidates it).
 */
export function authContext(): AuthContext {
  if (cached) return cached;
  const e = env as EnvLike;
  store ??= revocationStoreFromEnv(e);
  cached = buildAuthContext(e, {
    production: import.meta.env.PROD,
    store,
    clients: kmsClients,
  });
  for (const w of cached.warnings) console.warn(`[auth] ${w}`);
  return cached;
}
