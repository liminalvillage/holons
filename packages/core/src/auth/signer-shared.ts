// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The few keys a Holons ID signer shares with its own web server.
//
// Sign-in with a chat app needs two values from the deployment's master
// secret (NOSTR_DERIVATION_SECRET): the link-code secret the bots MAC code
// ids under (`chatLinkSecret`) and the key they seal confirmations with
// (`chatLoginSealKey`). Holons ID keeps that secret in its signer alone, so
// the web asks the signer for those two keys over the private control API,
// and for nothing else:
//
//   - the signer answers only for SIGNER_SHARED_CONTEXTS, and only when it
//     holds the secret (its lazy import is on);
//   - the web's custody (`signerSharedCustody`) has `wrappingKey` and no
//     key derivation: it can open and check confirmations, never make a
//     member key. The member key is made where the secret is, in the signer.

import type { KeyCustody } from './custody.js';
import { CHAT_LINK_CODE_CONTEXT } from './link-secret.js';
import { CHAT_LOGIN_SEAL_CONTEXT } from './chat-login.js';
import { signControlRequest } from './signer.js';

/** The `wrappingKey` contexts a signer gives its web server. */
export const SIGNER_SHARED_CONTEXTS: readonly string[] = Object.freeze([CHAT_LINK_CODE_CONTEXT, CHAT_LOGIN_SEAL_CONTEXT]);

/** Control API path: `{context}` → `{key}` (64 hex). */
export const SIGNER_SHARED_KEY_PATH = '/v1/shared-key';

export function isSignerSharedContext(context: unknown): context is string {
  return typeof context === 'string' && SIGNER_SHARED_CONTEXTS.includes(context);
}

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/**
 * A custody that holds no secret: `wrappingKey` asks the signer at `url`
 * (ID_SIGNER_URL, signed with its API secret) for a shared context, and
 * `deriveKey` always refuses.
 */
export function signerSharedCustody(opts: { url: string; secret: string; fetch?: FetchLike }): KeyCustody {
  const base = String(opts.url || '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base)) throw new Error('signerSharedCustody: the signer URL must be http(s)');
  if (!opts.secret || opts.secret.length < 32) throw new Error('signerSharedCustody: the API secret must be at least 32 characters');
  const f: FetchLike = opts.fetch ?? ((u, i) => (globalThis.fetch as unknown as FetchLike)(u, i));
  return {
    kind: 'signer-shared',
    keyId: 'signer',
    async deriveKey() {
      throw new Error('signerSharedCustody: member keys are made in the signer, not here');
    },
    async wrappingKey(context: string) {
      if (!isSignerSharedContext(context)) throw new Error(`signerSharedCustody: the signer does not share "${context}"`);
      const body = JSON.stringify({ context });
      const res = await f(`${base}${SIGNER_SHARED_KEY_PATH}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: signControlRequest({ secret: opts.secret, method: 'POST', path: SIGNER_SHARED_KEY_PATH, body }),
        },
        body,
      });
      const out = (await res.json().catch(() => ({}))) as { key?: unknown; error?: unknown };
      if (!res.ok) throw new Error(`signer ${SIGNER_SHARED_KEY_PATH}: ${String(out?.error ?? res.status)}`);
      const hex = String(out.key ?? '');
      if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error(`signer ${SIGNER_SHARED_KEY_PATH}: not a 32-byte key`);
      return Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16));
    },
  };
}
