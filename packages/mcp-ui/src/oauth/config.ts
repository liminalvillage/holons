// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// OAuth for the HTTP server, from the environment. Setting
// HOLONS_MCP_PUBLIC_URL turns it on:
//
//   HOLONS_MCP_PUBLIC_URL      https origin clients reach (the OAuth issuer)
//   HOLONS_MCP_STATE_DIR       where grants are kept (encrypted); unset keeps
//   HOLONS_MCP_STATE_KEY       them in memory, so a restart signs everyone out
//   HOLONS_MCP_CONNECT_RELAYS  relays for nostrconnect (default: HOLOSPHERE_RELAYS)
//   HOLONS_ID_URL              Holons ID (apps/id): adds "Sign in with Holons ID"
//   HOLONS_ID_CLIENT           this server's client id there (default "mcp",
//                              custody "signer"); its signer's relays must be
//                              among HOLONS_MCP_CONNECT_RELAYS
//   HOLONS_MCP_GRANT_TTL_S     how long a grant lasts (default 30 days)
import { resolveRelays } from '@holons/core/holosphere';
import { createUserHoloSphere } from '../holosphere.js';
import type { OAuthHttpOptions } from '../http.js';
import { IdentityPool } from './identities.js';
import { HolonsOAuthProvider } from './provider.js';
import { fileStore, OAuthStore, stateKey } from './store.js';

export function oauthFromEnv(env: NodeJS.ProcessEnv = process.env): OAuthHttpOptions | null {
  const raw = (env.HOLONS_MCP_PUBLIC_URL ?? '').trim();
  if (!raw) return null;
  const publicUrl = new URL(raw);
  const dir = (env.HOLONS_MCP_STATE_DIR ?? '').trim();
  const key = (env.HOLONS_MCP_STATE_KEY ?? '').trim();
  if (dir && !key) throw new Error('HOLONS_MCP_STATE_DIR needs HOLONS_MCP_STATE_KEY: grants hold signer client keys and are kept encrypted');
  if (!dir) console.error('holons-mcp-ui: HOLONS_MCP_STATE_DIR is unset; grants live in memory and a restart signs everyone out');
  const store = dir ? fileStore(dir, stateKey(key)) : new OAuthStore();
  const connectRelays = resolveRelays(env.HOLONS_MCP_CONNECT_RELAYS || env.HOLOSPHERE_RELAYS);
  const idUrl = (env.HOLONS_ID_URL ?? '').trim();
  const idClient = (env.HOLONS_ID_CLIENT ?? '').trim() || 'mcp';
  const ttl = Number(env.HOLONS_MCP_GRANT_TTL_S);
  const provider = new HolonsOAuthProvider({
    store,
    publicUrl,
    connectRelays,
    holonsId: idUrl ? { url: new URL(idUrl), clientId: idClient } : undefined,
    grantTtlS: Number.isFinite(ttl) && ttl > 0 ? ttl : undefined,
  });
  return { provider, identities: new IdentityPool({ build: createUserHoloSphere }), publicUrl };
}
