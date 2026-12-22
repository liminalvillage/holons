// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { chatMemberSubject, createSecretCustody } from '@holons/core/auth';
import { makeChatBinding } from '@holons/core/sandbox';
import { signerFromSecretKey } from '@holons/core/holosphere';
import type { ProfileMeta } from '@holons/core/identity';
import { MembershipSync, type MembershipOps } from './membership.js';
import { loadChatConfig } from './runtime/chatConfig.js';

const SECRET = 'test-derivation-secret';
const custody = createSecretCustody({ secret: SECRET });
const key = (id: string) =>
  custody.deriveKeySync!(chatMemberSubject('whatsapp', id)).publicKey;

function fakeOps(seated: Map<string, 'admin' | 'member'>) {
  const syncs: Array<{
    holon: string;
    desired: Map<string, string>;
    opts: unknown;
  }> = [];
  const removed: string[] = [];
  const profiles = new Map<string, unknown>();
  const ops: MembershipOps = {
    botPubkey: 'bot',
    async syncMembersLog(holon, desired, opts) {
      syncs.push({ holon, desired, opts });
      return {
        founded: false,
        added: [...desired.keys()],
        removed: [],
        changed: [],
      };
    },
    async removeMember(_h, pk) {
      removed.push(pk);
    },
    async members() {
      return seated;
    },
    async getProfile(_h, pk) {
      return profiles.get(pk) ?? null;
    },
    async putProfile(_h, rec) {
      profiles.set(rec.id, rec);
    },
  };
  return { ops, syncs, removed, profiles };
}

const created = makeChatBinding({
  provider: 'whatsapp',
  chatId: 'g@g.us',
  holonId: 'holon_g',
  mode: 'created',
});
const linked = makeChatBinding({
  provider: 'whatsapp',
  chatId: 'g@g.us',
  holonId: 'holon_l',
  mode: 'linked',
});
const ada = { id: '111@lid', name: 'Ada', admin: true };
const bo = { id: '222@lid', name: 'Bo' };

describe('membership sync', () => {
  it('seats every participant under a derived key, admins as admins, never pruning', async () => {
    const f = fakeOps(new Map([['bot', 'admin']]));
    await new MembershipSync(f.ops, key, undefined, {
      signedIn: async () => true,
    }).syncGroup(created, [ada, bo]);
    expect(f.syncs).toHaveLength(1);
    expect(f.syncs[0].desired).toEqual(
      new Map([
        [key('111@lid'), 'admin'],
        [key('222@lid'), 'member'],
      ])
    );
    expect(f.syncs[0].opts).toEqual({ prune: false, founding: true });
    expect(f.profiles.get(key('222@lid'))).toEqual({
      id: key('222@lid'),
      first_name: 'Bo',
      nameSource: 'chat',
      chatName: 'Bo',
    });
  });

  it('never writes a phone number or LID — only derived keys', async () => {
    const f = fakeOps(new Map([['bot', 'admin']]));
    await new MembershipSync(f.ops, key, undefined, {
      signedIn: async () => true,
    }).syncGroup(created, [{ id: '393331112223', name: 'Cy' }]);
    const written = JSON.stringify([
      ...f.syncs[0].desired.keys(),
      ...f.profiles.values(),
    ]);
    expect(written).not.toContain('393331112223');
  });

  it('adds to a linked holon without founding it — and only where the bot is admin', async () => {
    const f = fakeOps(new Map([['bot', 'admin']]));
    await new MembershipSync(f.ops, key).syncGroup(linked, [bo]);
    expect(f.syncs[0].opts).toEqual({ prune: false, founding: false });
    const g = fakeOps(new Map([['bot', 'member']]));
    await new MembershipSync(g.ops, key).syncGroup(linked, [bo]);
    expect(g.syncs).toHaveLength(0);
  });

  it('unseats leavers one by one, only if seated', async () => {
    const f = fakeOps(
      new Map([
        ['bot', 'admin'],
        [key('222@lid'), 'member'],
      ])
    );
    await new MembershipSync(f.ops, key).removeParticipants(created, [bo, ada]);
    expect(f.removed).toEqual([key('222@lid')]);
  });

  it('reads a participant role in a holon by their derived key', async () => {
    const f = fakeOps(new Map([[key('111@lid'), 'admin']]));
    const m = new MembershipSync(f.ops, key);
    expect(await m.holonRole('holon_x', ada)).toBe('admin');
    expect(await m.holonRole('holon_x', bo)).toBeNull();
  });
});

describe('moving members from their phone-number key to their LID key', () => {
  const pnKey = key('393330000001');
  const lidKey = key('111@lid');
  const adaBoth = {
    id: '111@lid',
    aliases: ['393330000001'],
    name: 'Ada',
    admin: true,
  };

  it('moves a PN-derived seat to the LID key once, keeping role and name', async () => {
    const seated = new Map<string, 'admin' | 'member'>([
      ['bot', 'admin'],
      [pnKey, 'admin'],
    ]);
    const f = fakeOps(seated);
    f.profiles.set(pnKey, { id: pnKey, first_name: 'Ada L' });
    const sync = new MembershipSync(f.ops, key, undefined, {
      migrateAliasKeys: true,
      signedIn: async () => true,
    });
    expect(await sync.migrateKeys(created, [adaBoth])).toBe(1);
    expect(f.syncs[0]).toMatchObject({
      desired: new Map([[lidKey, 'admin']]),
      opts: { prune: false, founding: false },
    });
    expect(f.removed).toEqual([pnKey]);
    expect(f.profiles.get(lidKey)).toEqual({ id: lidKey, first_name: 'Ada L' });
    // Once per process: a second pass does not even look.
    expect(await sync.migrateKeys(created, [adaBoth])).toBe(0);
    expect(f.removed).toHaveLength(1);
  });

  it('does nothing when the old key is not seated, or when switched off', async () => {
    const f = fakeOps(new Map([['bot', 'admin']]));
    expect(
      await new MembershipSync(f.ops, key, undefined, {
        migrateAliasKeys: true,
      }).migrateKeys(created, [adaBoth])
    ).toBe(0);
    const g = fakeOps(
      new Map([
        ['bot', 'admin'],
        [pnKey, 'member'],
      ])
    );
    expect(
      await new MembershipSync(g.ops, key).migrateKeys(created, [adaBoth])
    ).toBe(0);
    expect(g.removed).toEqual([]);
  });

  it('runs before the roster sync', async () => {
    const f = fakeOps(
      new Map([
        ['bot', 'admin'],
        [pnKey, 'member'],
      ])
    );
    await new MembershipSync(f.ops, key, undefined, {
      migrateAliasKeys: true,
    }).syncGroup(created, [adaBoth]);
    expect(f.removed).toEqual([pnKey]);
    expect(f.syncs.at(-1)?.desired.has(pnKey)).toBe(false);
  });
});

describe('member names and photos', () => {
  const signerOf = (id: string) =>
    signerFromSecretKey(
      custody.deriveKeySync!(chatMemberSubject('whatsapp', id)).privateKey
    );
  const PIC = 'https://blossom.example/ada.jpg';

  function withRelay(f: ReturnType<typeof fakeOps>) {
    const relay = new Map<string, ProfileMeta>();
    const published: Array<{ pubkey: string; kind: number; content: string }> =
      [];
    let queries = 0;
    f.ops.fetchProfiles = async pks => {
      queries += 1;
      return new Map(
        pks.filter(pk => relay.has(pk)).map(pk => [pk, relay.get(pk)!])
      );
    };
    f.ops.publishEvent = ev => {
      const e = ev as { pubkey: string; kind: number; content: string };
      published.push(e);
      relay.set(e.pubkey, {
        pubkey: e.pubkey,
        createdAt: 1,
        raw: JSON.parse(e.content),
      });
    };
    return { relay, published, queries: () => queries };
  }

  it('writes first and last name and publishes the kind 0 signed by the member', async () => {
    const f = fakeOps(new Map([['bot', 'admin']]));
    const r = withRelay(f);
    const sync = new MembershipSync(f.ops, key, undefined, {
      signerOf,
      signedIn: async () => true,
      profilePicture: async id => (id === '111@lid' ? PIC : null),
    });
    await sync.syncGroup(created, [{ ...ada, name: 'Ada Lovelace' }, bo]);
    expect(f.profiles.get(key('111@lid'))).toMatchObject({
      first_name: 'Ada',
      last_name: 'Lovelace',
      nameSource: 'chat',
      picture: PIC,
    });
    expect(r.published).toHaveLength(2);
    const adaEvent = r.published.find(e => e.pubkey === key('111@lid'))!;
    expect(adaEvent.kind).toBe(0);
    expect(JSON.parse(adaEvent.content)).toEqual({
      name: 'Ada Lovelace',
      display_name: 'Ada Lovelace',
      picture: PIC,
    });
  });

  it('follows a chat rename, but never a name the member set', async () => {
    const f = fakeOps(new Map([['bot', 'admin']]));
    withRelay(f);
    f.profiles.set(key('222@lid'), {
      id: key('222@lid'),
      first_name: 'Roberto',
    });
    const sync = new MembershipSync(f.ops, key, undefined, {
      signerOf,
      signedIn: async () => true,
    });
    await sync.syncGroup(created, [ada, bo]);
    await sync.syncGroup(created, [{ ...ada, name: 'Ada King' }, bo]);
    expect(f.profiles.get(key('111@lid'))).toMatchObject({
      first_name: 'Ada',
      last_name: 'King',
    });
    expect(f.profiles.get(key('222@lid'))).toEqual({
      id: key('222@lid'),
      first_name: 'Roberto',
    });
  });

  it('publishes once until something changes or the recheck is due', async () => {
    let t = 1_000_000;
    const f = fakeOps(new Map([['bot', 'admin']]));
    const r = withRelay(f);
    const sync = new MembershipSync(f.ops, key, undefined, {
      signerOf,
      signedIn: async () => true,
      now: () => t,
      profileRecheckMs: 1000,
    });
    await sync.syncGroup(created, [ada]);
    await sync.syncGroup(created, [ada]);
    expect(r.published).toHaveLength(1);
    expect(r.queries()).toBe(1);
    t += 2000; // due again: the relays are asked, they already say it
    await sync.syncGroup(created, [ada]);
    expect(r.queries()).toBe(2);
    expect(r.published).toHaveLength(1);
    await sync.syncGroup(created, [{ ...ada, name: 'Ada K' }]);
    expect(r.published).toHaveLength(2);
  });

  it('can be switched off, and runs without photos or a signer', async () => {
    const f = fakeOps(new Map([['bot', 'admin']]));
    const r = withRelay(f);
    await new MembershipSync(f.ops, key, undefined, {
      signerOf,
      signedIn: async () => true,
      publishProfiles: false,
    }).syncGroup(created, [ada]);
    await new MembershipSync(f.ops, key, undefined, {
      signedIn: async () => true,
    }).syncGroup(created, [bo]);
    expect(r.published).toHaveLength(0);
    expect(f.profiles.get(key('222@lid'))).toMatchObject({ first_name: 'Bo' });
  });

  it('refreshProfiles re-runs a synced group only once the recheck is due, without waiting', async () => {
    let t = 0;
    const f = fakeOps(new Map([['bot', 'admin']]));
    const r = withRelay(f);
    const pics: string[] = [];
    const sync = new MembershipSync(f.ops, key, undefined, {
      signerOf,
      signedIn: async () => true,
      now: () => t,
      profileRecheckMs: 1000,
      profilePicture: async id => {
        pics.push(id);
        return undefined;
      },
    });
    sync.refreshProfiles(created.chatId, [ada]); // never synced: nothing
    expect(pics).toHaveLength(0);
    await sync.syncGroup(created, [ada]);
    sync.refreshProfiles(created.chatId, [ada]); // too soon
    expect(pics).toHaveLength(1);
    t = 5000;
    sync.refreshProfiles(created.chatId, [ada]);
    await sync.syncProfiles(created, [ada]); // joins the running refresh
    expect(pics).toHaveLength(2);
    expect(r.published).toHaveLength(1);
  });
});

describe('members who have not signed in', () => {
  const signerOf = (id: string) =>
    signerFromSecretKey(
      custody.deriveKeySync!(chatMemberSubject('whatsapp', id)).privateKey
    );
  const run = async (opts: {
    signedIn?: (pk: string) => Promise<boolean>;
    locked?: boolean;
  }) => {
    const f = fakeOps(new Map([['bot', 'admin']]));
    const published: string[] = [];
    const looked: string[] = [];
    f.ops.fetchProfiles = async () => new Map();
    f.ops.publishEvent = ev =>
      void published.push((ev as { pubkey: string }).pubkey);
    if (opts.locked !== undefined) f.ops.usersLocked = async () => opts.locked!;
    await new MembershipSync(f.ops, key, undefined, {
      signerOf,
      ...(opts.signedIn ? { signedIn: opts.signedIn } : {}),
      profilePicture: async id => {
        looked.push(id);
        return 'https://blossom.example/x.jpg';
      },
    }).syncGroup(created, [ada, bo]);
    return { ...f, published, looked };
  };

  it('leave no name, photo or profile anywhere, but are seated', async () => {
    for (const signedIn of [
      undefined,
      async () => false,
      async () => Promise.reject(new Error('relay down')),
    ]) {
      const r = await run({ signedIn });
      expect(r.profiles.size).toBe(0);
      expect(r.published).toEqual([]);
      expect(r.looked).toEqual([]);
      expect(r.syncs[0].desired.size).toBe(2);
    }
  });

  it('only the one who signed in is published', async () => {
    const r = await run({ signedIn: async pk => pk === key('111@lid') });
    expect([...r.profiles.keys()]).toEqual([key('111@lid')]);
    expect(r.published).toEqual([key('111@lid')]);
    expect(r.looked).toEqual(['111@lid']);
  });

  it('a locked holon gets their name, never their photo or a public profile', async () => {
    const r = await run({ locked: true });
    expect(r.profiles.get(key('222@lid'))).toMatchObject({ first_name: 'Bo' });
    expect(r.profiles.get(key('222@lid'))).not.toHaveProperty('picture');
    expect(r.published).toEqual([]);
    expect(r.looked).toEqual([]);
  });
});

describe('CHAT_PUBLISH_PROFILES', () => {
  it('is on by default and can be switched off', () => {
    expect(loadChatConfig({}).publishProfiles).toBe(true);
    expect(
      loadChatConfig({ CHAT_PUBLISH_PROFILES: 'false' }).publishProfiles
    ).toBe(false);
  });
});
