// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * The billing key: who may write premium grants. Derived from the
 * deployment's key custody (service subject 'billing'), so the Telegram,
 * WhatsApp and Signal bots and the web server all sign as — and trust — the
 * same key. Older custody generations stay trusted (grants written before a
 * rotation keep counting); `PREMIUM_AUTHORITIES` (comma-separated hex
 * pubkeys) adds keys by hand, for a deployment that splits billing out.
 */

import type { KeyCustody, RotatingCustody } from '../auth/custody.js';
import { signerFromSecretKey, type NostrSigner } from '../holosphere/signers.js';

const SUBJECT = { provider: 'service', subject: 'billing' } as const;

/** The billing key as a signer (current custody generation). */
export async function billingSigner(custody: KeyCustody): Promise<NostrSigner> {
  const key = await custody.deriveKey(SUBJECT);
  return signerFromSecretKey(key.privateKey);
}

/** Every pubkey whose grants count: the billing key of each custody generation, plus `PREMIUM_AUTHORITIES`. */
export async function billingAuthorities(
  custody: KeyCustody | RotatingCustody | null,
  env: Record<string, string | undefined> = {}
): Promise<string[]> {
  const out = new Set<string>();
  if (custody) {
    for (const c of [custody, ...(('previous' in custody ? custody.previous : []) as readonly KeyCustody[])]) {
      try {
        out.add((await c.deriveKey(SUBJECT)).publicKey.toLowerCase());
      } catch {
        /* a generation that cannot derive any more (retired KMS key) */
      }
    }
  }
  for (const k of String(env.PREMIUM_AUTHORITIES ?? '').split(',')) {
    const hex = k.trim().toLowerCase();
    if (/^[0-9a-f]{64}$/.test(hex)) out.add(hex);
  }
  return [...out];
}
