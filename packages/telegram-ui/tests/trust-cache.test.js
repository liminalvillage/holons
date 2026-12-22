import { describe, it, expect, vi } from 'vitest';
import { createTrustCache, parseDuration } from '../src/createHoloSphere.js';
import { botKeys } from '../src/custody.js';

describe('parseDuration', () => {
  it('reads seconds and s/m/h/d suffixes', () => {
    expect(parseDuration('3600')).toBe(3600);
    expect(parseDuration('30m')).toBe(1800);
    expect(parseDuration('12h')).toBe(43200);
    expect(parseDuration('7d')).toBe(604800);
    expect(parseDuration('')).toBeUndefined();
    expect(parseDuration('soon')).toBeUndefined();
    expect(parseDuration('0d')).toBeUndefined();
  });
});

describe('createTrustCache', () => {
  it('publishes NIP-29 group state only when it changes', async () => {
    const { deriveTelegramNostrKey } = await import('@holons/core/auth');
    const users = [{ id: 1, first_name: 'Alice' }];
    const published = [];
    const fake = {
      getAll: async () => users,
      get: async () => ({ id: '-1', name: 'Test holon', admin: '1' }),
      publishNostrEvents: () => {},
    };
    const { setProjectionHostForTests } =
      await import('../src/createHoloSphere.js');
    setProjectionHostForTests(fake);
    const holonPk = 'a'.repeat(64);
    const trust = createTrustCache(holonPk, botKeys('secret'), 0, {
      ctx: {
        appName: 'T',
        holonPubkey: holonPk,
        pubkeyFor: id => deriveTelegramNostrKey(id, 'secret').publicKey,
      },
      publish: t => published.push(...t),
    });
    const alice = deriveTelegramNostrKey(1, 'secret').publicKey;
    expect(await trust.trustedAuthors('-1')).toEqual([holonPk, alice]);
    expect(published.map(t => t.kind)).toEqual([39000, 39001, 39002]);
    expect(published[2].tags.filter(t => t[0] === 'p').map(t => t[1])).toEqual([
      alice,
    ]);
    expect(published[1].tags.filter(t => t[0] === 'p')).toEqual([
      ['p', holonPk, 'admin'],
      ['p', alice, 'admin'],
    ]);
    await trust.trustedAuthors('-1');
    expect(published).toHaveLength(3); // unchanged → nothing republished
    users.push({ id: 2, first_name: 'Bob' });
    await trust.trustedAuthors('-1');
    expect(published).toHaveLength(4);
    expect(published[3].kind).toBe(39002);
    expect(trust.userIdFor(deriveTelegramNostrKey(2, 'secret').publicKey)).toBe(
      2
    );
    setProjectionHostForTests(null);
  });

  it('takes the 39000 about from the purpose gene and republishes on genes writes', async () => {
    const { deriveTelegramNostrKey } = await import('@holons/core/auth');
    const { setProjectionHostForTests } =
      await import('../src/createHoloSphere.js');
    let genes = [];
    const published = [];
    const fake = {
      getAll: async (_h, lens) =>
        lens === 'genes' ? genes : [{ id: 1, first_name: 'Alice' }],
      get: async () => ({
        id: '-1',
        name: 'Test holon',
        description: 'A test',
        purpose: 'never read',
      }),
      put: async () => true,
      delete: async () => true,
      publishNostrEvents: () => {},
    };
    const holonPk = 'a'.repeat(64);
    const trust = createTrustCache(holonPk, 'secret', 0, {
      ctx: {
        appName: 'T',
        holonPubkey: holonPk,
        pubkeyFor: id => deriveTelegramNostrKey(id, 'secret').publicKey,
      },
      publish: t => published.push(...t),
    });
    setProjectionHostForTests(fake, trust);
    const about = t => t.tags.find(x => x[0] === 'about')?.[1];
    await trust.trustedAuthors('-1');
    expect(about(published.find(t => t.kind === 39000))).toBe('A test');

    genes = [
      {
        id: 'purpose',
        kind: 'purpose',
        title: 'Purpose',
        blurb: 'Grow together',
        order: 0,
        ack: 'read',
        alleles: [],
        lang: 'en',
        updated: '',
      },
    ];
    published.length = 0;
    await fake.put('-1', 'genes', genes[0]);
    await vi.waitFor(() => expect(published).toHaveLength(1));
    expect(published[0].kind).toBe(39000);
    expect(about(published[0])).toBe('Grow together');
    // A write elsewhere republishes nothing.
    await fake.put('-1', 'quests', { id: 'q' });
    await trust.genesChanged('-1');
    expect(published).toHaveLength(1);
    setProjectionHostForTests(null);
  });

  it('trusts the holon key alone without an instance or secret', async () => {
    const trust = createTrustCache('a'.repeat(64), '');
    expect(await trust.trustedAuthors('-1')).toEqual(['a'.repeat(64)]);
    expect(trust.userIdFor('b'.repeat(64))).toBeUndefined();
  });
});

describe('createTrustCache — linked keys', () => {
  it('trusts the keys a member linked on their PERSONAL record; the group record never seats a key; derived keys outrank, first claim wins', async () => {
    const { deriveTelegramNostrKey } = await import('@holons/core/auth');
    const { setProjectionHostForTests } =
      await import('../src/createHoloSphere.js');
    const LINK_A = 'a'.repeat(64);
    const LINK_B = 'b'.repeat(64);
    const LINK_C = 'c'.repeat(64);
    const bobDerived = deriveTelegramNostrKey(2, 'secret').publicKey;
    const users = [
      // The GROUP records are last-writer-wins by any member, so what they
      // list is never seated: Alice's group record names A and Bob's
      // derived key; neither counts from here.
      { id: 1, first_name: 'Alice', linkedKeys: [LINK_A, bobDerived] },
      { id: 2, first_name: 'Bob', linkedKeys: [LINK_A, LINK_C] },
    ];
    // Personal records (writable by the person and this bot only): Alice
    // linked B and lists Bob's derived key (must not be remapped); Bob
    // linked B too (second claim loses) and C.
    const personal = {
      1: { id: 1, linkedKeys: [LINK_B, bobDerived] },
      2: { id: 2, linkedKeys: [LINK_B, LINK_C] },
    };
    setProjectionHostForTests({
      getAll: async () => users,
      get: async (holon, lens, key) =>
        lens === 'users' ? (personal[key] ?? null) : null,
    });
    const holonPk = 'f'.repeat(64);
    const trust = createTrustCache(holonPk, botKeys('secret'), 0);
    const aliceDerived = deriveTelegramNostrKey(1, 'secret').publicKey;
    const list = await trust.trustedAuthors('-1');
    expect(new Set(list)).toEqual(
      new Set([holonPk, aliceDerived, bobDerived, LINK_B, LINK_C])
    );
    expect(trust.userIdFor(LINK_A)).toBeUndefined();
    expect(trust.userIdFor(LINK_B)).toBe(1);
    expect(trust.userIdFor(LINK_C)).toBe(2);
    expect(trust.userIdFor(bobDerived)).toBe(2);
  });
  it('never syncs the roster of a holon that is not a Telegram chat (a WhatsApp holon shares this key)', async () => {
    const { setProjectionHostForTests } =
      await import('../src/createHoloSphere.js');
    const calls = [];
    const fake = {
      signingEnabled: true,
      currentPubkey: 'a'.repeat(64),
      getAll: async () => [{ id: 1, first_name: 'Alice' }],
      get: async () => ({ id: 'holon_x', name: 'WhatsApp group' }),
      put: async (...a) => (calls.push(['put', ...a]), true),
      getMembers: async () => (calls.push(['getMembers']), new Map()),
      addMember: async (...a) => (calls.push(['addMember', ...a]), true),
      removeMember: async (...a) => (calls.push(['removeMember', ...a]), true),
      foundHolon: async (...a) => (calls.push(['foundHolon', ...a]), true),
      publishNostrEvents: () => calls.push(['publish']),
    };
    setProjectionHostForTests(fake);
    const holonPk = 'a'.repeat(64);
    const published = [];
    const trust = createTrustCache(holonPk, botKeys('secret'), 0, {
      ctx: { appName: 'T', holonPubkey: holonPk, pubkeyFor: () => holonPk },
      publish: t => published.push(...t),
    });
    const list = await trust.trustedAuthors(
      'holon_pc43jxut54xuumfz2bvugtwh49paxv'
    );
    await new Promise(r => setTimeout(r, 20));
    expect(list).toContain(holonPk);
    expect(calls).toEqual([]);
    expect(published).toEqual([]);
    setProjectionHostForTests(null);
  });
});
