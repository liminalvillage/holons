// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import type { ChatParticipant } from '@holons/core/sandbox';
import type { ReplyInput } from './agent.js';
import { HolosphereChatBindings } from './bindings.js';
import { ChatSandbox, type GroupTurn, type KnownChat } from './chatSandbox.js';
import { GroupHistories } from './history.js';
import { HolosphereLinkCodes } from './linkCodes.js';
import { MembershipSync, type MembershipOps } from './membership.js';
import { memoryStore } from './testing.js';

const ADA: ChatParticipant = { id: 'ada', admin: true, name: 'Ada' };
const BO: ChatParticipant = { id: 'bo' };
const CY: ChatParticipant = { id: 'cy', admin: true };

function ops(roles: Map<string, 'admin' | 'member'>): MembershipOps {
  return {
    botPubkey: 'bot',
    syncMembersLog: vi.fn(async () => ({
      founded: false,
      added: [],
      removed: [],
      changed: [],
    })),
    removeMember: vi.fn(async () => undefined),
    members: vi.fn(async () => roles),
    getProfile: vi.fn(async () => ({})),
    putProfile: vi.fn(async () => undefined),
  };
}

function bot(
  provider: string,
  over: {
    store?: ReturnType<typeof memoryStore>;
    roles?: Map<string, 'admin' | 'member'>;
    sendPrivate?: (p: ChatParticipant, text: string) => Promise<boolean>;
    autoFound?: { enabled: boolean; perDay?: number; allowlist?: Set<string> };
    listChats?: () => Promise<KnownChat[]>;
  } = {}
) {
  const shared = over.store ?? memoryStore();
  const replies: ReplyInput[] = [];
  let n = 0;
  const sandbox = new ChatSandbox({
    provider,
    surface: provider === 'whatsapp' ? 'WhatsApp' : 'Signal',
    ...(over.autoFound ? { autoFound: over.autoFound } : {}),
    bindings: new HolosphereChatBindings(shared, provider),
    histories: new GroupHistories(),
    membership: new MembershipSync(
      ops(over.roles ?? new Map([['bot', 'admin']])),
      id => `${provider}-${id}`
    ),
    agent: {
      reply: vi.fn(async (input: ReplyInput) => {
        replies.push(input);
        return { text: 'ok', images: [] };
      }),
    },
    createHolon: vi.fn(async () => `${provider}_holon_${++n}`),
    linkCodes: new HolosphereLinkCodes(shared),
    linkSecret: 'secret',
    ...(over.sendPrivate ? { sendPrivate: over.sendPrivate } : {}),
    ...(over.listChats ? { listChats: over.listChats } : {}),
  });
  return { sandbox, replies, store: shared };
}

const turn = (over: Partial<GroupTurn> = {}): GroupTurn => ({
  chatId: 'g1',
  chatName: 'Orto',
  participants: [ADA, BO],
  participant: BO,
  isOperator: false,
  text: 'add a task',
  ...over,
});

describe('who can found holons', () => {
  it('does not found by default: one short answer, then silence', async () => {
    const { sandbox, replies } = bot('signal');
    const first = await sandbox.handleGroupMessage(turn());
    expect(first?.text).toMatch(/not linked to a holon yet/);
    expect(await sandbox.handleGroupMessage(turn())).toBeNull();
    expect(replies).toHaveLength(0);
  });

  it('operators found a holon in the group with /create', async () => {
    const { sandbox } = bot('signal');
    expect(
      (await sandbox.handleGroupMessage(turn({ text: '/create' })))?.text
    ).toMatch(/Only the bot operator/);
    const out = await sandbox.handleGroupMessage(
      turn({ text: '/create', isOperator: true })
    );
    expect(out?.text).toMatch(/Founded holon signal_holon_1/);
    expect((await sandbox.handleGroupMessage(turn()))?.text).toBe('ok');
  });

  it('with automatic founding on, the daily cap applies', async () => {
    const { sandbox } = bot('signal', {
      autoFound: { enabled: true, perDay: 1 },
    });
    expect((await sandbox.handleGroupMessage(turn()))?.text).toBe('ok');
    const second = await sandbox.handleGroupMessage(turn({ chatId: 'g2' }));
    expect(second?.text).toMatch(/not linked/);
  });

  it('with an allowlist, only groups run by allowlisted admins', async () => {
    const { sandbox } = bot('signal', {
      autoFound: { enabled: true, allowlist: new Set(['cy']) },
    });
    expect((await sandbox.handleGroupMessage(turn()))?.text).toMatch(
      /not linked/
    );
    const ok = await sandbox.handleGroupMessage(
      turn({ chatId: 'g2', participants: [CY, BO] })
    );
    expect(ok?.text).toBe('ok');
  });

  it('operators list, found and link groups from a DM', async () => {
    const chats: KnownChat[] = [
      { chatId: 'g1', chatName: 'Orto', participants: [ADA, BO] },
      { chatId: 'g2', chatName: 'Bici', participants: [CY] },
    ];
    const { sandbox } = bot('whatsapp', { listChats: async () => chats });
    expect(await sandbox.operatorMessage('groups')).toMatch(
      /1\. Bici → not linked\n2\. Orto → not linked/
    );
    expect(await sandbox.operatorMessage('create 2')).toMatch(
      /Founded holon whatsapp_holon_1 for Orto/
    );
    expect(await sandbox.operatorMessage('link 1 garden')).toMatch(
      /Linked Bici to holon garden/
    );
    expect(await sandbox.operatorMessage('groups')).toMatch(
      /Bici → garden \(linked\)/
    );
    expect(await sandbox.operatorMessage('create 9')).toMatch(/Which group/);
  });
});

describe('one community on WhatsApp and Signal, one holon', () => {
  it('a code issued on WhatsApp binds the Signal group to the same holon', async () => {
    const store = memoryStore();
    const dms: string[] = [];
    const wa = bot('whatsapp', {
      store,
      roles: new Map([
        ['bot', 'admin'],
        ['whatsapp-ada', 'admin'],
      ]),
      sendPrivate: async (_p, text) => {
        dms.push(text);
        return true;
      },
    });
    const sig = bot('signal', { store });
    await wa.sandbox.handleGroupMessage(
      turn({ text: '/create', isOperator: true })
    );

    // Members cannot issue; a group admin who is holon admin can.
    expect(
      (await wa.sandbox.handleGroupMessage(turn({ text: '/linkcode' })))?.text
    ).toMatch(/Only a group admin/);
    const issued = await wa.sandbox.handleGroupMessage(
      turn({ text: '/linkcode', participant: ADA })
    );
    expect(issued?.text).toMatch(/private message/);
    const code = /([A-Z2-9]{4}-[A-Z2-9]{4})/.exec(dms[0])![1];
    expect(
      JSON.stringify([...store.data.values()].map(m => [...m.values()]))
    ).not.toContain(code);

    // On Signal: a non-admin cannot redeem; a group admin can, once.
    const sigTurn = (over: Partial<GroupTurn>) =>
      turn({
        chatId: 'sg',
        chatName: 'Orto (Signal)',
        participants: [CY, BO],
        ...over,
      });
    expect(
      (
        await sig.sandbox.handleGroupMessage(
          sigTurn({ text: `/linkcode ${code}` })
        )
      )?.text
    ).toMatch(/Only a group admin/);
    const linked = await sig.sandbox.handleGroupMessage(
      sigTurn({ text: `/linkcode ${code.toLowerCase()}`, participant: CY })
    );
    expect(linked?.text).toMatch(
      /shares holon whatsapp_holon_1 with its whatsapp group/
    );
    await sig.sandbox.handleGroupMessage(
      sigTurn({ text: 'hi', participant: CY })
    );
    expect(sig.replies[0].holonId).toBe('whatsapp_holon_1');
    const again = await sig.sandbox.handleGroupMessage(
      turn({
        chatId: 'sg2',
        participants: [CY],
        participant: CY,
        text: `/linkcode ${code}`,
      })
    );
    expect(again?.text).toMatch(/already used/);
  });

  it('shows the code in the group when it cannot be sent privately', async () => {
    const wa = bot('whatsapp', { sendPrivate: async () => false });
    await wa.sandbox.handleGroupMessage(
      turn({ text: '/create', isOperator: true })
    );
    const out = await wa.sandbox.handleGroupMessage(
      turn({ text: '/linkcode', isOperator: true })
    );
    expect(out?.text).toMatch(/One-time link code: \*?[A-Z2-9]{4}-[A-Z2-9]{4}/);
  });

  it('refuses a code in the group it was issued in, and unknown codes', async () => {
    const wa = bot('whatsapp');
    await wa.sandbox.handleGroupMessage(
      turn({ text: '/create', isOperator: true })
    );
    const out = await wa.sandbox.handleGroupMessage(
      turn({ text: '/linkcode', isOperator: true })
    );
    const code = /([A-Z2-9]{4}-[A-Z2-9]{4})/.exec(out!.text)![1];
    expect(
      (
        await wa.sandbox.handleGroupMessage(
          turn({ text: `/linkcode ${code}`, participant: ADA })
        )
      )?.text
    ).toMatch(/ANOTHER group/);
    expect(
      (
        await wa.sandbox.handleGroupMessage(
          turn({ text: '/linkcode AAAA-BBBB', participant: ADA })
        )
      )?.text
    ).toMatch(/do not know/);
  });
});

describe('membership re-check', () => {
  it('passes the transport check through to the agent turn', async () => {
    const { sandbox, replies } = bot('signal', {
      autoFound: { enabled: true },
    });
    const stillMember = vi.fn(async () => true);
    await sandbox.handleGroupMessage(turn({ stillMember }));
    expect(replies[0].stillMember).toBe(stillMember);
  });
});
