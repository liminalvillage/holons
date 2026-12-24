// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The bot's key custody: the ONE place the bot turns configuration into
// member and service keys. No other bot module reads NOSTR_DERIVATION_SECRET
// or derives a key itself; they ask `botKeys()`.
//
// The custody comes from core's `custodyFromEnv`, so KEY_CUSTODY means here
// what it means on the web and the kiosk. Two modes are refused, loudly, and
// leave the bot without member signing:
//
//   KEY_CUSTODY=signer          the NIP-46 signer has no "sign as this member"
//                               call, and the bot signs RSVPs, votes and
//                               claims as members. Signer custody is web-only.
//   KEY_CUSTODY=aws-kms|gcp-kms the bot's projection signer runs inside a
//                               synchronous holosphere write and cannot wait
//                               for a KMS. Needs an async projector first.
//
// See docs/plans/key-custody-unification.md.

import { custodyFromEnv } from '@holons/core/auth';
import { isKeyId } from '@holons/core/identity';

/**
 * @typedef {object} BotKeys
 * @property {import('@holons/core/auth').RotatingCustody} custody for
 *   `createIdentityContext({ custody })`
 * @property {(telegramId: string|number) => (import('@holons/core/auth').DerivedNostrKey | null)} memberKey
 *   a member's signing key; null for a missing id, and for a person who is
 *   their own key (only they can sign as it)
 * @property {(telegramId: string|number) => (string | null)} memberPubkey
 * @property {() => import('@holons/core/auth').DerivedNostrKey} providerKey
 *   the identity provider (kind-31926 author)
 */

/** @returns {BotKeys | null} */
function build(env) {
  const kind = (env.KEY_CUSTODY || 'env').trim().toLowerCase();
  if (kind === 'signer') {
    throw new Error(
      'KEY_CUSTODY=signer is not supported on the bot: it signs as members, and the signer cannot do that. Signer custody is for the web dashboard only'
    );
  }
  const custody = custodyFromEnv(env);
  if (!custody) return null;
  if (!custody.deriveKeySync) {
    throw new Error(
      `KEY_CUSTODY=${kind} is not supported on the bot yet: its projection signer cannot wait for a KMS`
    );
  }
  // Derived keys never change while the process lives: derive each once.
  const cache = new Map();
  const key = (provider, subject) => {
    const k = `${provider}:${subject}`;
    let hit = cache.get(k);
    if (!hit) {
      hit = custody.deriveKeySync({ provider, subject });
      cache.set(k, hit);
      if (cache.size > 10000) cache.delete(cache.keys().next().value);
    }
    return hit;
  };
  const memberKey = telegramId => {
    const id =
      telegramId === null || telegramId === undefined ? '' : String(telegramId);
    // A key is not a Telegram id: what derives from it is nobody's key.
    return id.trim() && !isKeyId(id) ? key('telegram', id) : null;
  };
  return {
    custody,
    memberKey,
    memberPubkey: telegramId => memberKey(telegramId)?.publicKey ?? null,
    providerKey: () => key('service', 'identity-provider'),
  };
}

let fromEnv = { signature: null, keys: null };

/**
 * The bot's keys. With no argument: from the process env, built once (and
 * again only if the custody settings change). A test passes its own
 * derivation secret instead; '' means "no custody".
 *
 * Null when no custody is configured, or when the configured one is refused
 * (logged once): member signing is then off, and entries a member would have
 * signed are signed by the holon key on their behalf.
 *
 * @param {string | null} [derivationSecret]
 * @returns {BotKeys | null}
 */
export function botKeys(derivationSecret) {
  if (derivationSecret !== undefined && derivationSecret !== null) {
    return build({ NOSTR_DERIVATION_SECRET: String(derivationSecret) });
  }
  const env = process.env;
  const signature = [
    env.KEY_CUSTODY,
    env.NOSTR_DERIVATION_SECRET,
    env.NOSTR_DERIVATION_SECRET_PREVIOUS,
    env.KEY_CUSTODY_KMS_KEY_ID,
  ].join('\n');
  if (fromEnv.signature !== signature) {
    let keys = null;
    try {
      keys = build(env);
    } catch (err) {
      console.error(
        `[bot custody] ${err?.message || err} — member signing is OFF`
      );
    }
    fromEnv = { signature, keys };
  }
  return fromEnv.keys;
}
