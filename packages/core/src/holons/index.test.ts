// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { bytesToHex } from '@noble/hashes/utils';
import * as nip19 from 'nostr-tools/nip19';
import { createHoloSphere } from '../holosphere/factory.js';
import { signerFromSecretKey } from '../holosphere/signers.js';
import { GROUP_AMBASSADORS_KIND, GROUP_JOIN_REQUEST_KIND, GROUP_MEMBERS_KIND, GROUP_PUT_USER_KIND, GROUP_REMOVE_USER_KIND } from '../nostr/groups.js';
import type { NostrEventLike } from '../nostr/types.js';
import { holonMembers, isHolonId } from '../protocol/founding.js';
import { testKey } from '../protocol/testing.js';
import {
  approveJoin,
  createHolon,
  declineJoin,
  ensureProfile,
  forgetHolon,
  joinRequestFilter,
  joinStanding,
  leaveHolon,
  listJoinRequests,
  myHolons,
  parseJoinRequest,
  pendingJoinRequest,
  publishGroupState,
  recordJoinRequest,
  rememberHolon,
  removeSeat,
  settleJoinRequest,
  watchJoinRequests,
} from './index.js';
import { signJoinRequest } from './testing.js';

const founder = testKey();
const alice = testKey();
const bob = testKey();
const APP = 'holons-test';

type Sub = (event: NostrEventLike) => void;

/** A local instance whose relay side is a capture: what was published, who subscribed. */
function instance(sk = founder.sk) {
  const hs = createHoloSphere({ appName: APP, privateKey: bytesToHex(sk), store: { adapter: 'memory' } });
  const published: NostrEventLike[] = [];
  const subs: Sub[] = [];
  const h = hs as unknown as { publishNostrEvents(e: unknown): void; subscribeNostr(f: unknown, cb: Sub): () => void };
  h.publishNostrEvents = (e) => published.push(...((Array.isArray(e) ? e : [e]) as NostrEventLike[]));
  h.subscribeNostr = (_f, cb) => {
    subs.push(cb);
    return () => subs.splice(subs.indexOf(cb), 1);
  };
  return { hs, published, subs, feed: (ev: NostrEventLike) => subs.forEach((s) => s(ev)) };
}
const signer = (sk: Uint8Array) => signerFromSecretKey(bytesToHex(sk));
const ptags = (e: NostrEventLike) => e.tags.filter((t) => t[0] === 'p');
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Let a watch's seat reads finish. */
const settle = () => new Promise((r) => setTimeout(r, 30));

describe('join requests', () => {
  it('a request is a verified 9021 for the holon; anything else parses to null', () => {
    const { hs, published } = instance();
    const H = 'holon_aaaaaaaaaaaaaaaa';
    const ev = signJoinRequest(hs, H, signer(alice.sk), { appName: APP, reason: 'Alice' });
    expect(published).toEqual([ev]);
    expect(ev.kind).toBe(GROUP_JOIN_REQUEST_KIND);
    expect(joinRequestFilter(H)).toEqual({ kinds: [GROUP_JOIN_REQUEST_KIND], '#h': [H] });
    expect(parseJoinRequest(ev, H)).toEqual({ pubkey: alice.pk, at: ev.created_at, reason: 'Alice', eventId: ev.id, holon: H });
    expect(parseJoinRequest(ev)).not.toBeNull();
    expect(parseJoinRequest(ev, 'holon_bbbbbbbbbbbbbbbb')).toBeNull();
    expect(parseJoinRequest({ ...ev, content: 'Mallory' }, H)).toBeNull(); // tampered: signature fails
    expect(parseJoinRequest({ ...ev, kind: 1 }, H)).toBeNull();
    expect(parseJoinRequest({ ...ev, tags: [] }, H)).toBeNull();
    expect(parseJoinRequest({ ...ev, sig: undefined }, H)).toBeNull();
    // Asking never writes a profile: nothing counts before the seat.
    expect(hs.store.listEventIds(H, 'users')).toEqual([]);
  });

  it('a watch keeps the newest request per key, drops seated keys, and stops', async () => {
    const { hs, published, subs, feed } = instance();
    const { holon: H } = await createHolon(hs, signer(founder.sk), { appName: APP, name: 'Orto' });
    expect(isHolonId(H)).toBe(true);
    await approveJoin(hs, H, bob.pk, signer(founder.sk), { appName: APP });
    const seen: string[][] = [];
    const stop = watchJoinRequests(hs, H, (reqs) => seen.push(reqs.map((r) => `${r.pubkey}:${r.reason}`)));
    await tick();
    const other = instance();
    const a1 = signJoinRequest(other.hs, H, signer(alice.sk), { appName: APP, reason: 'Alice', now: () => 1_800_000_000 });
    const a2 = signJoinRequest(other.hs, H, signer(alice.sk), { appName: APP, reason: 'Alice again', now: () => 1_800_000_010 });
    const b1 = signJoinRequest(other.hs, H, signer(bob.sk), { appName: APP, reason: 'Bob' });
    feed(a2);
    feed(a1); // older: ignored
    feed(b1); // already seated: never listed
    feed({ ...a2, content: 'forged' }); // bad signature: ignored
    await settle();
    expect(seen.at(-1)).toEqual([`${alice.pk}:Alice again`]);
    expect(subs).toHaveLength(1);
    stop();
    expect(subs).toHaveLength(0);
    expect(published.every((e) => e.kind !== GROUP_JOIN_REQUEST_KIND)).toBe(true);
    const listed = await listJoinRequests(hs, H, { windowMs: 5 });
    expect(listed).toEqual([]);
  });

  it('a watch reads who is seated again: someone linked meanwhile does not come back', async () => {
    const { hs, feed } = instance();
    const { holon: H } = await createHolon(hs, signer(founder.sk), { appName: APP, name: 'Orto' });
    const seen: string[][] = [];
    const stop = watchJoinRequests(hs, H, (reqs) => seen.push(reqs.map((r) => r.pubkey)));
    await settle();
    expect(seen.at(-1)).toEqual([]);
    const other = instance();
    feed(signJoinRequest(other.hs, H, signer(alice.sk), { appName: APP, reason: 'Alice' }));
    await settle();
    expect(seen.at(-1)).toEqual([alice.pk]);
    await approveJoin(hs, H, alice.pk, signer(founder.sk), { appName: APP });
    feed(signJoinRequest(other.hs, H, signer(bob.sk), { appName: APP, reason: 'Bob' }));
    await settle();
    expect(seen.at(-1)).toEqual([bob.pk]);
    stop();
    const count = seen.length;
    feed(signJoinRequest(other.hs, H, signer(founder.sk), { appName: APP, reason: 'late' }));
    await settle();
    expect(seen).toHaveLength(count); // nothing after stop
  });

  it('a watch shows a re-ask from someone unlinked since it started', async () => {
    const { hs, feed } = instance();
    const { holon: H } = await createHolon(hs, signer(founder.sk), { appName: APP, name: 'Orto' });
    await approveJoin(hs, H, alice.pk, signer(founder.sk), { appName: APP });
    const seen: string[][] = [];
    const stop = watchJoinRequests(hs, H, (reqs) => seen.push(reqs.map((r) => r.pubkey)));
    await settle();
    await removeSeat(hs, H, alice.pk, signer(founder.sk), { appName: APP });
    feed(signJoinRequest(instance().hs, H, signer(alice.sk), { appName: APP, reason: 'Alice again' }));
    await settle();
    expect(seen.at(-1)).toContain(alice.pk);
    stop();
  });

  it('a watch drops a request the holon declined, on every screen; a newer ask shows again', async () => {
    const { hs, feed } = instance();
    const { holon: H } = await createHolon(hs, signer(founder.sk), { appName: APP, name: 'Orto' });
    const seen: string[][] = [];
    const stop = watchJoinRequests(hs, H, (reqs) => seen.push(reqs.map((r) => r.pubkey)));
    // A second watch: another admin's screen on the same holon.
    const other: string[][] = [];
    const stopOther = watchJoinRequests(hs, H, (reqs) => other.push(reqs.map((r) => r.pubkey)));
    const asked = signJoinRequest(instance().hs, H, signer(alice.sk), { appName: APP, reason: 'Alice', now: () => 1_800_000_000 });
    feed(asked);
    feed(signJoinRequest(instance().hs, H, signer(bob.sk), { appName: APP, reason: 'Bob' }));
    await settle();
    expect(seen.at(-1)).toEqual(expect.arrayContaining([alice.pk, bob.pk]));
    // Declined once: no new request arrives, yet both watches let it go.
    await declineJoin(hs, H, parseJoinRequest(asked, H)!);
    await settle();
    expect(seen.at(-1)).toEqual([bob.pk]);
    expect(other.at(-1)).toEqual([bob.pk]);
    // A watch started later never shows it either.
    expect((await listJoinRequests(hs, H, { windowMs: 5 })).map((r) => r.pubkey)).toEqual([]);
    feed(signJoinRequest(instance().hs, H, signer(alice.sk), { appName: APP, reason: 'Alice again', now: () => 1_800_000_100 }));
    await settle();
    expect(seen.at(-1)).toEqual(expect.arrayContaining([alice.pk, bob.pk]));
    stop();
    stopOther();
  });

  it('a watch coalesces the seat reads of a burst of requests', async () => {
    const { hs, feed } = instance();
    const { holon: H } = await createHolon(hs, signer(founder.sk), { appName: APP, name: 'Orto' });
    const seen: string[][] = [];
    const stop = watchJoinRequests(hs, H, (reqs) => seen.push(reqs.map((r) => r.pubkey)));
    const other = instance();
    // Three requests while the first read is in flight: one more read, not three.
    feed(signJoinRequest(other.hs, H, signer(alice.sk), { appName: APP }));
    feed(signJoinRequest(other.hs, H, signer(bob.sk), { appName: APP }));
    feed(signJoinRequest(other.hs, H, signer(testKey().sk), { appName: APP }));
    await settle();
    expect(seen.length).toBeLessThanOrEqual(2);
    expect(seen.at(-1)).toHaveLength(3);
    stop();
  });
});

describe('pendingJoinRequest', () => {
  /** An instance whose relay replays `events` to a subscription matching its filter. */
  function relay(events: NostrEventLike[]) {
    const it = instance();
    const filters: Record<string, unknown>[] = [];
    let open = 0;
    (it.hs as unknown as { subscribeNostr(f: unknown, cb: Sub): () => void }).subscribeNostr = (f, cb) => {
      const filter = f as { kinds: number[]; '#h': string[]; authors: string[] };
      filters.push(filter);
      open += 1;
      setTimeout(() => {
        for (const e of events) {
          const h = e.tags.find((t) => t[0] === 'h')?.[1];
          if (filter.kinds.includes(e.kind) && filter['#h'].includes(h!) && filter.authors.includes(e.pubkey)) cb(e);
        }
      }, 0);
      return () => {
        open -= 1;
      };
    };
    return { ...it, filters, open: () => open };
  }

  it('is null when the key never asked, and closes its subscription', async () => {
    const r = relay([]);
    const { holon: H } = await createHolon(r.hs, signer(founder.sk), { appName: APP, name: 'Orto' });
    expect(await pendingJoinRequest(r.hs, H, alice.pk, { windowMs: 5 })).toBeNull();
    expect(r.filters.at(-1)).toEqual({ ...joinRequestFilter(H), authors: [alice.pk] });
    expect(r.open()).toBe(0);
  });

  it('is the newest request of that key for that holon (hex or npub)', async () => {
    const other = instance();
    const H = 'holon_aaaaaaaaaaaaaaaa';
    const old = signJoinRequest(other.hs, H, signer(alice.sk), { appName: APP, reason: 'Alice', now: () => 1_800_000_000 });
    const newer = signJoinRequest(other.hs, H, signer(alice.sk), { appName: APP, reason: 'Alice again', now: () => 1_800_000_010 });
    const elsewhere = signJoinRequest(other.hs, 'holon_bbbbbbbbbbbbbbbb', signer(alice.sk), { appName: APP, reason: 'there', now: () => 1_800_000_020 });
    const bobs = signJoinRequest(other.hs, H, signer(bob.sk), { appName: APP, reason: 'Bob' });
    const r = relay([newer, old, elsewhere, bobs]);
    expect(await pendingJoinRequest(r.hs, H, alice.pk, { windowMs: 5 })).toMatchObject({ pubkey: alice.pk, reason: 'Alice again', eventId: newer.id });
    expect(await pendingJoinRequest(r.hs, H, nip19.npubEncode(alice.pk), { windowMs: 5 })).toMatchObject({ eventId: newer.id });
    // Another holon's request is never this holon's.
    expect(await pendingJoinRequest(r.hs, 'holon_bbbbbbbbbbbbbbbb', alice.pk, { windowMs: 5 })).toMatchObject({ eventId: elsewhere.id });
    expect(await pendingJoinRequest(r.hs, 'holon_cccccccccccccccc', alice.pk, { windowMs: 5 })).toBeNull();
    expect(await pendingJoinRequest(r.hs, H, 'not a key', { windowMs: 5 })).toBeNull();
  });

  it('is null once the key is linked', async () => {
    const events: NostrEventLike[] = [];
    const r = relay(events);
    const { holon: H } = await createHolon(r.hs, signer(founder.sk), { appName: APP, name: 'Orto' });
    const asked = signJoinRequest(instance().hs, H, signer(alice.sk), { appName: APP, reason: 'Alice' });
    events.push(asked);
    expect(await pendingJoinRequest(r.hs, H, alice.pk, { windowMs: 5 })).toMatchObject({ eventId: asked.id });
    await approveJoin(r.hs, H, alice.pk, signer(founder.sk), { appName: APP });
    expect(await pendingJoinRequest(r.hs, H, alice.pk, { windowMs: 5 })).toBeNull();
  });

  it('is null once the holon declined that very request; a newer ask stands again', async () => {
    const events: NostrEventLike[] = [];
    const r = relay(events);
    const { holon: H } = await createHolon(r.hs, signer(founder.sk), { appName: APP, name: 'Orto' });
    const asked = signJoinRequest(instance().hs, H, signer(alice.sk), { appName: APP, reason: 'Alice', now: () => 1_800_000_000 });
    events.push(asked);
    await recordJoinRequest(r.hs, H, parseJoinRequest(asked, H)!);
    await settleJoinRequest(r.hs, H, alice.pk, 'declined');
    expect(await pendingJoinRequest(r.hs, H, alice.pk, { windowMs: 5 })).toBeNull();
    const again = signJoinRequest(instance().hs, H, signer(alice.sk), { appName: APP, reason: 'Alice again', now: () => 1_800_000_100 });
    events.push(again);
    expect(await pendingJoinRequest(r.hs, H, alice.pk, { windowMs: 5 })).toMatchObject({ eventId: again.id });
  });
});

describe('joinStanding', () => {
  it('says none, pending, declined, pending again, linked', async () => {
    const events: NostrEventLike[] = [];
    const it = instance();
    (it.hs as unknown as { subscribeNostr(f: unknown, cb: Sub): () => void }).subscribeNostr = (f, cb) => {
      const filter = f as { authors?: string[] };
      setTimeout(() => events.filter((e) => !filter.authors || filter.authors.includes(e.pubkey)).forEach(cb), 0);
      return () => {};
    };
    const { holon: H } = await createHolon(it.hs, signer(founder.sk), { appName: APP, name: 'Orto' });
    expect(await joinStanding(it.hs, H, alice.pk, { windowMs: 5 })).toEqual({ status: 'none' });
    const asked = signJoinRequest(instance().hs, H, signer(alice.sk), { appName: APP, reason: 'Alice', now: () => 1_800_000_000 });
    events.push(asked);
    expect(await joinStanding(it.hs, H, alice.pk, { windowMs: 5 })).toMatchObject({ status: 'pending', request: { eventId: asked.id } });
    await declineJoin(it.hs, H, parseJoinRequest(asked, H)!);
    expect(await joinStanding(it.hs, H, alice.pk, { windowMs: 5 })).toMatchObject({ status: 'declined', request: { eventId: asked.id } });
    const again = signJoinRequest(instance().hs, H, signer(alice.sk), { appName: APP, reason: 'Alice', now: () => 1_800_000_100 });
    events.push(again);
    expect(await joinStanding(it.hs, H, alice.pk, { windowMs: 5 })).toMatchObject({ status: 'pending', request: { eventId: again.id } });
    await approveJoin(it.hs, H, alice.pk, signer(founder.sk), { appName: APP });
    expect(await joinStanding(it.hs, H, alice.pk, { windowMs: 5 })).toMatchObject({ status: 'linked' });
    expect(await joinStanding(it.hs, H, 'not a key', { windowMs: 5 })).toEqual({ status: 'none' });
  });
});

describe('seating and group state', () => {
  it('createHolon founds, publishes the state; approve/remove seat keys with 9000/9001 and refresh 39001/39002', async () => {
    const { hs, published } = instance();
    const { holon: H, anchor } = await createHolon(hs, signer(founder.sk), { appName: APP, name: 'Orto' });
    expect(anchor).toBe(founder.pk);
    expect(published.map((e) => e.kind).sort()).toEqual([GROUP_AMBASSADORS_KIND, GROUP_MEMBERS_KIND, 39000].sort());
    published.length = 0;

    expect(await approveJoin(hs, H, alice.pk, signer(founder.sk), { appName: APP })).toBe(alice.pk);
    expect((await holonMembers(hs, H)).get(alice.pk)).toBe('member');
    const put = published.find((e) => e.kind === GROUP_PUT_USER_KIND)!;
    expect(ptags(put)).toEqual([['p', alice.pk, 'member']]);
    const members = published.find((e) => e.kind === GROUP_MEMBERS_KIND)!;
    expect(ptags(members).map((t) => t[1]).sort()).toEqual([founder.pk, alice.pk].sort());
    expect(published.some((e) => e.kind === GROUP_AMBASSADORS_KIND)).toBe(false); // ambassadors unchanged
    published.length = 0;

    await approveJoin(hs, H, bob.pk, signer(founder.sk), { appName: APP, role: 'admin' });
    const ambassadors = published.find((e) => e.kind === GROUP_AMBASSADORS_KIND)!;
    expect(ptags(ambassadors)).toEqual([['p', founder.pk, 'admin'], ['p', bob.pk, 'admin']]);
    published.length = 0;

    expect(await publishGroupState(hs, H, signer(founder.sk), { appName: APP })).toEqual([]); // nothing changed
    expect(published).toEqual([]);

    await removeSeat(hs, H, alice.pk, signer(founder.sk), { appName: APP });
    expect((await holonMembers(hs, H)).has(alice.pk)).toBe(false);
    expect(published.find((e) => e.kind === GROUP_REMOVE_USER_KIND)!.tags).toContainEqual(['p', alice.pk]);
    expect(ptags(published.find((e) => e.kind === GROUP_MEMBERS_KIND)!).map((t) => t[1]).sort()).toEqual([founder.pk, bob.pk].sort());

    const left = await leaveHolon(hs, H, signer(bob.sk), { appName: APP });
    expect(left.kind).toBe(9022);
    expect(published.at(-1)).toBe(left);
    await hs.close();
  });

  it('a member may not seat anyone', async () => {
    const { hs } = instance();
    const { holon: H } = await createHolon(hs, signer(founder.sk), { appName: APP });
    await approveJoin(hs, H, alice.pk, signer(founder.sk), { appName: APP });
    await hs.login(bytesToHex(alice.sk));
    await expect(approveJoin(hs, H, bob.pk, signer(alice.sk), { appName: APP })).rejects.toThrow(/ambassador/);
    await hs.close();
  });
});

describe('approveJoin seeds the joiner from their request', () => {
  it('writes their record with the name they gave, once, never a placeholder, and the joiner can replace it', async () => {
    const { hs } = instance();
    const { holon: H } = await createHolon(hs, signer(founder.sk), { appName: APP });
    await approveJoin(hs, H, alice.pk, signer(founder.sk), { appName: APP, name: '  Alice  ' });
    expect(await hs.get(H, 'users', alice.pk)).toMatchObject({ id: alice.pk, first_name: 'Alice' });
    await approveJoin(hs, H, bob.pk, signer(founder.sk), { appName: APP, name: `${'npub1'}${'q'.repeat(58)}` });
    expect(await hs.get(H, 'users', bob.pk)).toBeNull();
    await hs.login(bytesToHex(alice.sk));
    await hs.put(H, 'users', { id: alice.pk, first_name: 'Alicia' });
    expect((await hs.get(H, 'users', alice.pk)).first_name).toBe('Alicia');
    await hs.close();
  });
});

describe('ensureProfile', () => {
  it('never persists a placeholder name', async () => {
    const { hs } = instance();
    const { holon: H } = await createHolon(hs, signer(founder.sk), { appName: APP });
    await approveJoin(hs, H, alice.pk, signer(founder.sk), { appName: APP });
    await hs.login(bytesToHex(alice.sk));
    const { shortId } = await import('../identity/ids.js');
    expect(await ensureProfile(hs, H, { first_name: shortId(alice.pk), picture: 'https://x/a.png' })).toBe(true);
    expect(await hs.get(H, 'users', alice.pk)).toEqual(expect.objectContaining({ id: alice.pk, picture: 'https://x/a.png' }));
    expect((await hs.get(H, 'users', alice.pk)).first_name).toBeUndefined();
    await hs.close();
  });

  it('writes once, only for a seated key, and never counts a pre-seat record', async () => {
    const { hs } = instance();
    const { holon: H } = await createHolon(hs, signer(founder.sk), { appName: APP });
    await hs.login(bytesToHex(alice.sk));
    expect(await ensureProfile(hs, H, { first_name: 'Alice' })).toBe(false); // not seated: nothing written
    expect(hs.store.listEventIds(H, 'users')).toEqual([]);

    await hs.login(bytesToHex(founder.sk));
    await approveJoin(hs, H, alice.pk, signer(founder.sk), { appName: APP });
    await hs.login(bytesToHex(alice.sk));
    expect(await ensureProfile(hs, H, { first_name: 'Alice', username: ' alice ', picture: '' })).toBe(true);
    expect(await hs.get(H, 'users', alice.pk)).toMatchObject({ id: alice.pk, first_name: 'Alice', username: 'alice' });
    expect(await ensureProfile(hs, H, { first_name: 'Alice' })).toBe(false);
    expect(hs.store.getEvents(H, 'users', alice.pk)).toHaveLength(1);
    await hs.close();
  });
});

describe('my holons', () => {
  it('remembers, keeps a learned name, orders by recency, forgets', async () => {
    const rows = new Map<string, unknown>();
    const store = {
      getAll: async () => [...rows.values()],
      put: async (_h: string, _l: string, d: object) => void rows.set((d as { id: string }).id, d),
      delete: async (_h: string, _l: string, k: string) => void rows.delete(k),
    };
    await rememberHolon(store, founder.pk, { id: 'holon_a', name: 'Orto' }, 10);
    await rememberHolon(store, founder.pk, { id: '-1001', name: 'Liminal' }, 20);
    await rememberHolon(store, founder.pk, { id: 'holon_a', name: '' }, 30);
    expect(await myHolons(store, founder.pk)).toEqual([
      { id: 'holon_a', name: 'Orto', at: 30 },
      { id: '-1001', name: 'Liminal', at: 20 },
    ]);
    await forgetHolon(store, founder.pk, '-1001');
    rows.set('junk', { id: '', at: 1 });
    expect(await myHolons(store, founder.pk)).toEqual([{ id: 'holon_a', name: 'Orto', at: 30 }]);
    await expect(rememberHolon(store, founder.pk, { id: ' ' })).rejects.toThrow();
  });
});

describe('createHolon under an organisation tenant', () => {
  it('seals the new holon before anything is written; a write to it goes out sealed', async () => {
    const { resolveTenant } = await import('../tenant/profile.js');
    const { isHolonSealed } = await import('../privacy/audience.js');
    const tenant = resolveTenant({ env: { HOLONS_EDITION: 'org', HOLONS_TENANT: 'acme', HOLOSPHERE_RELAYS: 'wss://relay.acme.example' } });
    // An explicit empty relay list keeps the test local-only.
    const hs = createHoloSphere({ appName: APP, privateKey: bytesToHex(founder.sk), store: { adapter: 'memory' }, relays: [], tenant });
    const { holon: H } = await createHolon(hs, signer(founder.sk), { appName: APP, name: 'Acme' });
    expect(await isHolonSealed(hs, H)).toBe(true);
    await hs.put(H, 'quests', { id: 'q1', title: 'Payroll review' });
    expect(await hs.get(H, 'quests', 'q1')).toMatchObject({ title: 'Payroll review' });
    expect(hs.privacy.isPrivate(H, 'quests', 'q1')).toBe(true);
    await hs.close();
  });

  it('a community instance founds an open holon, as before', async () => {
    const { isHolonSealed } = await import('../privacy/audience.js');
    const { hs } = instance();
    const { holon: H } = await createHolon(hs, signer(founder.sk), { appName: APP });
    expect(await isHolonSealed(hs, H)).toBe(false);
    await hs.close();
  });
});
