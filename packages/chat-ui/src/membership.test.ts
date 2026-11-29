// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { deriveWhatsAppNostrKey } from '@holons/core/auth';
import { makeChatBinding } from '@holons/core/sandbox';
import { MembershipSync, type MembershipOps } from './membership.js';

const SECRET = 'test-derivation-secret';
const key = (id: string) => deriveWhatsAppNostrKey(id, SECRET).publicKey;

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
    await new MembershipSync(f.ops, SECRET).syncGroup(created, [ada, bo]);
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
    });
  });

  it('never writes a phone number or LID — only derived keys', async () => {
    const f = fakeOps(new Map([['bot', 'admin']]));
    await new MembershipSync(f.ops, SECRET).syncGroup(created, [
      { id: '393331112223', name: 'Cy' },
    ]);
    const written = JSON.stringify([
      ...f.syncs[0].desired.keys(),
      ...f.profiles.values(),
    ]);
    expect(written).not.toContain('393331112223');
  });

  it('adds to a linked holon without founding it — and only where the bot is admin', async () => {
    const f = fakeOps(new Map([['bot', 'admin']]));
    await new MembershipSync(f.ops, SECRET).syncGroup(linked, [bo]);
    expect(f.syncs[0].opts).toEqual({ prune: false, founding: false });
    const g = fakeOps(new Map([['bot', 'member']]));
    await new MembershipSync(g.ops, SECRET).syncGroup(linked, [bo]);
    expect(g.syncs).toHaveLength(0);
  });

  it('unseats leavers one by one, only if seated', async () => {
    const f = fakeOps(
      new Map([
        ['bot', 'admin'],
        [key('222@lid'), 'member'],
      ])
    );
    await new MembershipSync(f.ops, SECRET).removeParticipants(created, [
      bo,
      ada,
    ]);
    expect(f.removed).toEqual([key('222@lid')]);
  });

  it('reads a participant role in a holon by their derived key', async () => {
    const f = fakeOps(new Map([[key('111@lid'), 'admin']]));
    const m = new MembershipSync(f.ops, SECRET);
    expect(await m.holonRole('holon_x', ada)).toBe('admin');
    expect(await m.holonRole('holon_x', bo)).toBeNull();
  });
});
