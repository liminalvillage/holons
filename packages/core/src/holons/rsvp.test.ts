// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Taking part in one quest needs no seat: the person's own RSVP, addressed
// to the quest's NIP-52 event, folds into its participants by their key.

import { describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import { createHoloSphere } from '../holosphere/factory.js';
import { remoteSignerFromSecretKey, signerFromSecretKey } from '../holosphere/signers.js';
import { calendarCodec, CALENDAR_DATE_KIND, CALENDAR_RSVP_KIND, CALENDAR_TIME_KIND } from '../nostr/codecs/calendar.js';
import { parseProjectionAddress, projectionDTag } from '../nostr/tags.js';
import type { NostrEventLike } from '../nostr/types.js';
import { testKey } from '../protocol/testing.js';
import { rsvpToQuest } from './index.js';

const founder = testKey();
const stranger = testKey();
const APP = 'holons-rsvp-test';
const HOLON = 'f'.repeat(64);

function instance() {
  const hs = createHoloSphere({ appName: APP, privateKey: bytesToHex(founder.sk), store: { adapter: 'memory' } });
  const published: NostrEventLike[] = [];
  const h = hs as unknown as { publishNostrEvents(e: unknown): void };
  h.publishNostrEvents = (e) => published.push(...((Array.isArray(e) ? e : [e]) as NostrEventLike[]));
  return { hs, published };
}

describe('rsvpToQuest', () => {
  it('signs an RSVP by the person, naming the holon, that folds them in and out', async () => {
    const { hs, published } = instance();
    const signer = signerFromSecretKey(bytesToHex(stranger.sk));
    const quest = { id: 'q1', title: 'Harvest', when: '2026-12-20T09:00:00Z', participants: [] };
    const going = await rsvpToQuest(hs, HOLON, quest, signer, true, { appName: APP });
    expect(published).toEqual([going]);
    expect(going.kind).toBe(CALENDAR_RSVP_KIND);
    expect(going.pubkey).toBe(stranger.pk);
    const tag = (n: string) => going.tags.find((t) => t[0] === n)?.[1];
    expect(tag('status')).toBe('accepted');
    expect(tag('h')).toBe(HOLON);
    expect(tag('t')).toBe(`group-${HOLON}`);
    const a = parseProjectionAddress(tag('a'))!;
    expect(a.kind).toBe(CALENDAR_TIME_KIND);
    expect(a.dTag).toBe(projectionDTag('quests', HOLON, 'q1'));

    const codec = calendarCodec('quests');
    const ctx = { appName: APP, holonPubkey: HOLON };
    const joined = codec.merge!(quest, codec.parse!(going, ctx)!, ctx)!;
    expect(joined.participants).toEqual([{ id: stranger.pk }]);

    const leaving = await rsvpToQuest(hs, HOLON, quest, signer, false, { appName: APP, now: () => going.created_at + 1 });
    expect(codec.merge!(joined, codec.parse!(leaving, ctx)!, ctx)!.participants).toEqual([]);
  });

  it('addresses a date-only or undated quest as a date event', async () => {
    const { hs } = instance();
    const signer = signerFromSecretKey(bytesToHex(stranger.sk));
    const ev = await rsvpToQuest(hs, HOLON, { id: 7, when: '2026-12-20' }, signer, true);
    expect(parseProjectionAddress(ev.tags.find((t) => t[0] === 'a')?.[1])!.kind).toBe(CALENDAR_DATE_KIND);
  });

  it('signs through a remote signer too (NIP-46, a signer app)', async () => {
    const { hs, published } = instance();
    const remote = remoteSignerFromSecretKey(bytesToHex(stranger.sk));
    const ev = await rsvpToQuest(hs, HOLON, { id: 'q2', when: '2026-12-20T09:00:00Z' }, remote, true, { appName: APP });
    expect(ev.pubkey).toBe(stranger.pk);
    expect(published).toEqual([ev]);
  });
});
