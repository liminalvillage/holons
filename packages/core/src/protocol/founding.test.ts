// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import * as nip19 from 'nostr-tools/nip19';
import { latLngToCell } from 'h3-js';
import { createHoloSphere } from '../holosphere/factory.js';
import { holonAnchor } from 'holosphere/authority.js';
import {
  addHolonMember,
  foundHolon,
  foundingAuthority,
  holonMembers,
  isHolonId,
  isTelegramChatId,
  myHolonRole,
  foundNewHolon,
  newHolonId,
  newHolonIdFor,
  removeHolonMember,
} from './founding.js';
import { certifies } from 'holosphere/genesis.js';
import { testKey } from './testing.js';

const founder = testKey();
const alice = testKey();
const bob = testKey();

function instance(sk = founder.sk) {
  return createHoloSphere({ appName: 'founding-test', privateKey: bytesToHex(sk), store: { adapter: 'memory' } });
}

describe('holon ids', () => {
  it('mints prefixed, lowercase, self-certifying ids from the random source', () => {
    const id = newHolonId(founder.pk, () => new Uint8Array(16).fill(0));
    expect(id).toMatch(/^holon_aaaaaaaa[a-z2-9]{22}$/);
    expect(id).toBe(newHolonId(founder.pk, () => new Uint8Array(16).fill(0)));
    expect(id).not.toBe(newHolonId(alice.pk, () => new Uint8Array(16).fill(0)));
    expect(certifies(id, founder.pk)).toBe(true);
    expect(certifies(id, alice.pk)).toBe(false);
    expect(isHolonId(id)).toBe(true);
    expect(isHolonId('hub_aaaaaaaaaaaaaaaa')).toBe(true); // the first founded holons keep their ids
    expect(isHolonId('holon_aaaaaaaaaaaaaaaa')).toBe(true);
    expect(isHolonId(newHolonId(founder.pk))).toBe(true);
    expect(newHolonId(founder.pk)).not.toBe(newHolonId(founder.pk));
    expect(() => newHolonId('')).toThrow(/founding key/);
  });

  it('mints for the instance key, and refuses to without one', async () => {
    const hs = instance();
    expect(certifies(newHolonIdFor(hs), founder.pk)).toBe(true);
    await hs.close();
    const anon = createHoloSphere({ appName: 'founding-test', store: { adapter: 'memory' } });
    expect(() => newHolonIdFor(anon)).toThrow(/sign in/);
    await anon.close();
  });

  it('tells holon ids, Telegram chat ids and the rest apart', () => {
    expect(isHolonId('hub_')).toBe(false);
    expect(isHolonId('holon_')).toBe(false);
    expect(isHolonId('hubs_aaaaaaaaaaaaaaaa')).toBe(false);
    expect(isHolonId('-1001234567890')).toBe(false);
    expect(isHolonId(founder.pk)).toBe(false);
    expect(isTelegramChatId('-1001234567890')).toBe(true);
    expect(isTelegramChatId('235114395')).toBe(true);
    expect(isTelegramChatId('hub_aaaaaaaaaaaaaaaa')).toBe(false);
    expect(isTelegramChatId('liminal')).toBe(false);
  });
});

describe('foundingAuthority', () => {
  it('names who founds what', async () => {
    const hs = instance();
    expect(foundingAuthority(hs, founder.pk)).toEqual({ kind: 'self', anchor: founder.pk });
    expect(foundingAuthority(hs, latLngToCell(41.9, 12.5, 7))).toEqual({ kind: 'cell' });
    expect(foundingAuthority(hs, '-1001234567890')).toEqual({ kind: 'bot' });
    expect(foundingAuthority(hs, '235114395')).toEqual({ kind: 'bot' });
    expect(foundingAuthority(hs, 'hub_aaaaaaaaaaaaaaaa')).toEqual({ kind: 'open' });
    expect(foundingAuthority(hs, 'liminal')).toEqual({ kind: 'open' });
    // A self-certifying id is its committed key's to found, nobody else's.
    expect(foundingAuthority(hs, newHolonId(founder.pk))).toEqual({ kind: 'open' });
    expect(foundingAuthority(hs, newHolonId(alice.pk))).toEqual({ kind: 'reserved' });
    await hs.close();
  });
});

describe('foundHolon', () => {
  it('signs the genesis, seats members, declares the key in settings, and is idempotent', async () => {
    const hs = instance();
    const H = newHolonId(founder.pk);
    const first = await foundHolon(hs, H, {
      name: 'Orto',
      members: [[nip19.npubEncode(alice.pk), 'member'], [bob.pk, 'admin']],
    });
    expect(first).toEqual({ holon: H, anchor: founder.pk, founded: true, added: [alice.pk, bob.pk] });
    expect(holonAnchor((hs as any).store, H)).toBe(founder.pk);
    expect(foundingAuthority(hs, H)).toEqual({ kind: 'anchored', anchor: founder.pk, own: true });
    expect(await holonMembers(hs, H)).toEqual(new Map([[founder.pk, 'admin'], [alice.pk, 'member'], [bob.pk, 'admin']]));
    expect(await myHolonRole(hs, H)).toBe('admin');

    const settings = (await hs.get(H, 'settings', H)) as Record<string, unknown>;
    expect(settings.id).toBe(H);
    expect(settings.name).toBe('Orto');
    expect(settings.holonPubkey).toBe(founder.pk);

    // Again: nothing re-founded, nobody unseated, the name kept.
    const again = await foundHolon(hs, H);
    expect(again).toEqual({ holon: H, anchor: founder.pk, founded: false, added: [] });
    expect((await holonMembers(hs, H)).size).toBe(3);
    expect(((await hs.get(H, 'settings', H)) as Record<string, unknown>).name).toBe('Orto');
    await hs.close();
  });

  it('refuses what is not a person\'s to found', async () => {
    const hs = instance();
    await expect(foundHolon(hs, founder.pk)).rejects.toThrow(/own key/);
    await expect(foundHolon(hs, latLngToCell(41.9, 12.5, 7))).rejects.toThrow(/cell/);
    await expect(foundHolon(hs, '-1001234567890')).rejects.toThrow(/Telegram/);
    await expect(foundHolon(hs, newHolonId(alice.pk))).rejects.toThrow(/another key/);
    await hs.close();
  });

  it('mints and founds in one step', async () => {
    const hs = instance();
    const { holon, anchor, founded } = await foundNewHolon(hs, { name: 'Nuovo' });
    expect(certifies(holon, founder.pk)).toBe(true);
    expect(anchor).toBe(founder.pk);
    expect(founded).toBe(true);
    expect(await holonMembers(hs, holon)).toEqual(new Map([[founder.pk, 'admin']]));
    await hs.close();
  });

  it('refuses a holon another key already founded', async () => {
    const hs = instance();
    const H = newHolonId(founder.pk);
    await foundHolon(hs, H, { name: 'Theirs' });
    await hs.login(bytesToHex(alice.sk));
    expect(foundingAuthority(hs, H)).toEqual({ kind: 'anchored', anchor: founder.pk, own: false });
    await expect(foundHolon(hs, H)).rejects.toThrow(/Another key/);
    await hs.close();
  });
});

describe('members by key', () => {
  it('lets an ambassador seat and unseat keys, and nobody else', async () => {
    const hs = instance();
    const H = newHolonId(founder.pk);
    await foundHolon(hs, H, { members: [[alice.pk, 'member']] });

    expect(await addHolonMember(hs, H, nip19.npubEncode(bob.pk))).toBe(bob.pk);
    expect((await holonMembers(hs, H)).get(bob.pk)).toBe('member');
    await expect(addHolonMember(hs, H, 'not-a-key')).rejects.toThrow(/public key/);
    await expect(removeHolonMember(hs, H, founder.pk)).rejects.toThrow(/own key/);

    expect(await removeHolonMember(hs, H, bob.pk)).toBe(bob.pk);
    expect((await holonMembers(hs, H)).has(bob.pk)).toBe(false);

    // alice is a member, not an ambassador: her additions are refused up front.
    await hs.login(bytesToHex(alice.sk));
    expect(await myHolonRole(hs, H)).toBe('member');
    await expect(addHolonMember(hs, H, bob.pk)).rejects.toThrow(/ambassador/);
    await hs.close();
  });
});
