// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The keys a server asks its custody for, by name: a member's key, a member's
// pubkey, a service key. Every surface (web, kiosk, bot) goes through these
// instead of reading the master secret, so `KEY_CUSTODY` means the same thing
// everywhere (docs/plans/key-custody-unification.md).
//
// Derived keys never change while the process lives (a rotation is a restart
// with a new custody), so each one is derived once and remembered. Under a KMS
// that is one call per subject per process.

import { custodialDerivationMessage, type KeyCustody, type KeySubject, type ServiceKeyName } from './custody.js';
import type { DerivedNostrKey } from './derive.js';

export interface CustodyKeys {
  /** The key of any subject the custody can derive. */
  key(subject: KeySubject): Promise<DerivedNostrKey>;
  /** A Telegram member's signing key — the key they get when they log in. */
  memberKey(telegramId: string | number): Promise<DerivedNostrKey>;
  /** A Telegram member's pubkey, e.g. to check who authored an event. */
  memberPubkey(telegramId: string | number): Promise<string>;
  /** A deployment-level key: the identity provider or the shift coordinator. */
  serviceKey(name: ServiceKeyName): Promise<DerivedNostrKey>;
}

export interface CustodyKeysOptions {
  /** Most keys remembered at once; the least recently used is dropped. Default 10 000. */
  max?: number;
}

/** Memoized key lookups over one custody. Build it once per process. */
export function createCustodyKeys(custody: KeyCustody, opts: CustodyKeysOptions = {}): CustodyKeys {
  if (!custody) throw new Error('createCustodyKeys: a custody is required');
  const max = Math.max(1, Math.floor(opts.max ?? 10_000));
  // Keyed by the frozen derivation message, so two spellings of one subject
  // (42 and "42") share an entry. Insertion order doubles as recency.
  const cache = new Map<string, Promise<DerivedNostrKey>>();

  function key(subject: KeySubject): Promise<DerivedNostrKey> {
    let message: string;
    try {
      message = custodialDerivationMessage(subject);
    } catch (err) {
      return Promise.reject(err);
    }
    const hit = cache.get(message);
    if (hit) {
      cache.delete(message);
      cache.set(message, hit);
      return hit;
    }
    const pending = (async () => custody.deriveKey(subject))();
    cache.set(message, pending);
    // A failure (KMS outage, throttling) is not an answer: forget it so the
    // next caller asks again.
    pending.catch(() => {
      if (cache.get(message) === pending) cache.delete(message);
    });
    if (cache.size > max) cache.delete(cache.keys().next().value as string);
    return pending;
  }

  function memberKey(telegramId: string | number): Promise<DerivedNostrKey> {
    const subject = telegramId === null || telegramId === undefined ? '' : String(telegramId);
    if (!subject.trim()) return Promise.reject(new Error('memberKey: a telegram id is required'));
    return key({ provider: 'telegram', subject });
  }

  return {
    key,
    memberKey,
    memberPubkey: async (telegramId) => (await memberKey(telegramId)).publicKey,
    serviceKey: (name) => key({ provider: 'service', subject: name }),
  };
}
