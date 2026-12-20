// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it, vi } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import { verifyEvent } from 'nostr-tools/pure';
import { signerFromSecretKey } from '../holosphere/signers.js';
import { testKey } from '../protocol/testing.js';
import type { NostrEventLike } from '../nostr/types.js';
import { shortId } from './ids.js';
import { cleanOwnName, decideOwnName, ensureOwnName, offeredName } from './own-name.js';

const me = testKey();
const signer = signerFromSecretKey(bytesToHex(me.sk));

/** A relay holding `existing` as the person's kind 0, which takes what is published (or drops it: `deaf`). */
function host(existing: Record<string, unknown> | null, opts: { deaf?: boolean } = {}) {
  let held = existing ? { id: 'e', pubkey: me.pk, kind: 0, created_at: 5, tags: [], content: JSON.stringify(existing) } : null;
  const published: NostrEventLike[] = [];
  return {
    published,
    queryNostr: vi.fn(async () => (held ? [held] : [])),
    publishNostrEvents: (e: unknown) => {
      const events = (Array.isArray(e) ? e : [e]) as NostrEventLike[];
      published.push(...events);
      if (!opts.deaf) held = events.at(-1) as never;
    },
    get: vi.fn(async () => null),
    put: vi.fn(async () => undefined),
  };
}

describe('cleanOwnName', () => {
  it('keeps a name on one line, capped, and refuses a stand-in for the key', () => {
    expect(cleanOwnName('  Ada \n Lovelace ', me.pk)).toBe('Ada Lovelace');
    expect(cleanOwnName('x'.repeat(80), me.pk)).toHaveLength(60);
    expect(cleanOwnName(shortId(me.pk), me.pk)).toBe('');
    expect(cleanOwnName('', me.pk)).toBe('');
    expect(cleanOwnName(null, me.pk)).toBe('');
  });
});

describe('offeredName', () => {
  it('reads the name a sign-in brings: first and last, else the handle', () => {
    expect(offeredName({ id: 42, first_name: 'Ada', last_name: 'Lovelace', username: 'ada' })).toEqual({ first_name: 'Ada', last_name: 'Lovelace', username: 'ada' });
    expect(offeredName({ id: 42, first_name: ' Ada ' })).toEqual({ first_name: 'Ada' });
    expect(offeredName({ id: 42, username: '@ada' })).toEqual({ first_name: 'ada', username: 'ada' });
  });
  it('brings nothing when all there is is the id', () => {
    expect(offeredName({ id: 42, username: '42' })).toBeNull();
    expect(offeredName({ id: 42 })).toBeNull();
    expect(offeredName(null)).toBeNull();
  });
});

describe('decideOwnName', () => {
  it('a name the person sets for themselves wins, and is published when it differs', () => {
    expect(decideOwnName({ pubkey: me.pk, mode: 'set', offered: 'Ada', published: '' })).toEqual({ name: 'Ada', publish: true });
    expect(decideOwnName({ pubkey: me.pk, mode: 'set', offered: 'Ada L', published: 'Ada' })).toEqual({ name: 'Ada L', publish: true });
    expect(decideOwnName({ pubkey: me.pk, mode: 'set', offered: 'Ada', published: 'Ada' })).toEqual({ name: 'Ada', publish: false });
  });
  it('a name only filled in never stands over one already published', () => {
    expect(decideOwnName({ pubkey: me.pk, mode: 'fill', offered: 'Ada from Telegram', published: 'Countess' })).toEqual({ name: 'Countess', publish: false });
    expect(decideOwnName({ pubkey: me.pk, mode: 'fill', offered: 'Ada', published: '' })).toEqual({ name: 'Ada', publish: true });
    expect(decideOwnName({ pubkey: me.pk, mode: 'fill', offered: 'Ada', published: null })).toEqual({ name: 'Ada', publish: true });
  });
  it('nothing usable offered: what is published stands, and nothing is written', () => {
    expect(decideOwnName({ pubkey: me.pk, mode: 'set', offered: '  ', published: 'Ada' })).toEqual({ name: 'Ada', publish: false });
    expect(decideOwnName({ pubkey: me.pk, mode: 'set', offered: shortId(me.pk), published: '' })).toEqual({ name: '', publish: false });
    expect(decideOwnName({ pubkey: me.pk, mode: 'fill', offered: null, published: '' })).toEqual({ name: '', publish: false });
  });
});

describe('ensureOwnName', () => {
  it('publishes a filled-in name to a key that has none, keeping every other field of its profile', async () => {
    const h = host({ about: 'maths', nip05: 'ada@x.io', lud16: 'ada@wallet' });
    const out = await ensureOwnName(h, signer, { first_name: 'Ada', last_name: 'Lovelace', username: 'ada' }, { mode: 'fill' });
    expect(out).toMatchObject({ name: 'Ada Lovelace', published: true, confirmed: true });
    expect(verifyEvent(h.published[0] as never)).toBe(true);
    expect(JSON.parse(h.published[0].content)).toEqual({ name: 'ada', display_name: 'Ada Lovelace', about: 'maths', nip05: 'ada@x.io', lud16: 'ada@wallet' });
  });

  it('leaves a published name alone when the name is only filled in', async () => {
    const h = host({ name: 'countess', display_name: 'Countess', nip05: 'ada@x.io' });
    const out = await ensureOwnName(h, signer, { first_name: 'Ada', username: 'ada_tg' }, { mode: 'fill' });
    expect(out).toEqual({ name: 'Countess', published: false, confirmed: true });
    expect(h.published).toEqual([]);
  });

  it('a name the person sets replaces the one shown and keeps the rest', async () => {
    const h = host({ name: 'ada', display_name: 'Ada', picture: 'https://x/a.png', banner: 'https://x/b.png' });
    const out = await ensureOwnName(h, signer, { first_name: 'Ada Lovelace' }, { mode: 'set' });
    expect(out).toMatchObject({ name: 'Ada Lovelace', published: true, confirmed: true });
    expect(JSON.parse(h.published[0].content)).toEqual({ name: 'ada', display_name: 'Ada Lovelace', picture: 'https://x/a.png', banner: 'https://x/b.png' });
    // Asked again, nothing is left to write.
    expect(await ensureOwnName(h, signer, { first_name: 'Ada Lovelace' }, { mode: 'set' })).toEqual({ name: 'Ada Lovelace', published: false, confirmed: true });
    expect(h.published).toHaveLength(1);
  });

  it('says so when no relay shows the name afterwards, so the caller keeps it and tries again', async () => {
    const h = host(null, { deaf: true });
    const out = await ensureOwnName(h, signer, { first_name: 'Grace' }, { mode: 'set' });
    expect(out).toMatchObject({ name: 'Grace', published: true, confirmed: false });
  });

  it('writes nothing for a stand-in or an empty name', async () => {
    const h = host(null);
    expect(await ensureOwnName(h, signer, { first_name: shortId(me.pk) }, { mode: 'set' })).toEqual({ name: '', published: false, confirmed: false });
    expect(await ensureOwnName(h, signer, null, { mode: 'fill' })).toEqual({ name: '', published: false, confirmed: false });
    expect(h.published).toEqual([]);
  });
});
