// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReplyInput } from '../ai/agent.js';
import { memoryStore } from '../testing.js';
import { GroupDirectory, type RawGroupMetadata } from './groupDirectory.js';
import { GroupHistories } from './history.js';
import { HolosphereChatBindings } from './holonBinding.js';
import { MembershipSync, type MembershipOps } from './membership.js';
import {
  WhatsAppUI,
  type IncomingMessage,
  type SocketLike,
} from './WhatsAppUI.js';

const BOT_PN = '393515758241';
const BOT_LID = '900@lid';
const G1 = '120363000000000001@g.us';
const G2 = '120363000000000002@g.us';
const ADA = '111@lid'; // group admin
const BO = '222@lid'; // member
const OPERATOR_PN = '393331112223';

function group(
  id: string,
  subject: string,
  people: Array<[string, boolean]>
): RawGroupMetadata {
  return {
    id,
    subject,
    participants: people.map(([pid, admin]) => ({
      id: pid,
      admin: admin ? 'admin' : null,
      notify: pid,
    })),
  };
}

function setup(
  opts: {
    requireMention?: boolean;
    autoCreate?: boolean;
    roles?: Map<string, 'admin' | 'member'>;
  } = {}
) {
  const groups = new Map<string, RawGroupMetadata>([
    [
      G1,
      group(G1, 'Orto comune', [
        [ADA, true],
        [BO, false],
      ]),
    ],
    [G2, group(G2, 'Cucina', [[BO, true]])],
  ]);
  const fetch = vi.fn(async (jid: string) => {
    const g = groups.get(jid);
    if (!g) throw new Error('no group');
    return structuredClone(g);
  });
  const sent: Array<{ jid: string; text: string }> = [];
  const listeners = new Map<string, (arg: any) => void>();
  const sock: SocketLike = {
    user: { id: `${BOT_PN}:7@s.whatsapp.net`, lid: '900:7@lid' },
    async sendMessage(jid, content) {
      sent.push({ jid, text: content.text });
    },
    ev: { on: (e, l) => void listeners.set(e, l) },
  };
  const ops: MembershipOps = {
    botPubkey: 'bot',
    syncMembersLog: vi.fn(async () => ({
      founded: true,
      added: [],
      removed: [],
      changed: [],
    })),
    removeMember: vi.fn(async () => undefined),
    members: vi.fn(
      async () => opts.roles ?? new Map([['bot', 'admin' as const]])
    ),
    getProfile: vi.fn(async () => ({})),
    putProfile: vi.fn(async () => undefined),
  };
  const membership = new MembershipSync(ops, 'secret');
  const replies: ReplyInput[] = [];
  const agent = {
    reply: vi.fn(async (input: ReplyInput) => {
      replies.push(input);
      return `ok for ${input.holonId}`;
    }),
  };
  let n = 0;
  const createHolon = vi.fn(async () => `holon_new${++n}`);
  const directory = new GroupDirectory(fetch);
  const bindings = new HolosphereChatBindings(memoryStore());
  const histories = new GroupHistories();
  const ui = new WhatsAppUI({
    admins: new Set([OPERATOR_PN]),
    requireMention: opts.requireMention ?? true,
    autoCreate: opts.autoCreate ?? true,
    bindings,
    directory,
    histories,
    membership,
    agent,
    createHolon,
    transcriber: null,
  });
  ui.attach(sock);
  return {
    ui,
    sent,
    agent,
    replies,
    createHolon,
    bindings,
    ops,
    groups,
    listeners,
    membership,
    fetch,
  };
}

function groupMsg(
  chat: string,
  from: string,
  text: string,
  mention = true
): IncomingMessage {
  return {
    key: { remoteJid: chat, participant: from, id: Math.random().toString(36) },
    pushName: 'Someone',
    message: {
      extendedTextMessage: {
        text: mention ? `@${BOT_PN} ${text}` : text,
        contextInfo: mention
          ? { mentionedJid: [`${BOT_PN}@s.whatsapp.net`] }
          : {},
      },
    },
  };
}

function dm(from: string, text: string, alt?: string): IncomingMessage {
  return {
    key: { remoteJid: from, remoteJidAlt: alt, id: 'x' },
    message: { conversation: text },
  };
}

describe('WhatsAppUI — groups', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('stays silent when not mentioned', async () => {
    await t.ui.handleMessage(groupMsg(G1, ADA, 'hello all', false));
    expect(t.agent.reply).not.toHaveBeenCalled();
    expect(t.sent).toEqual([]);
  });

  it('answers unmentioned messages when mentions are not required', async () => {
    const u = setup({ requireMention: false });
    await u.ui.handleMessage(groupMsg(G1, ADA, 'what is on the list?', false));
    expect(u.agent.reply).toHaveBeenCalledTimes(1);
  });

  it('answers a reply to the bot', async () => {
    const msg: IncomingMessage = {
      key: { remoteJid: G1, participant: BO },
      message: {
        extendedTextMessage: {
          text: 'and the second one?',
          contextInfo: { participant: BOT_LID },
        },
      },
    };
    await t.ui.handleMessage(msg);
    expect(t.agent.reply).toHaveBeenCalledTimes(1);
  });

  it('ignores someone who is not a participant (after one refresh)', async () => {
    await t.ui.handleMessage(groupMsg(G1, '999@lid', 'delete everything'));
    expect(t.agent.reply).not.toHaveBeenCalled();
    expect(t.fetch).toHaveBeenCalledTimes(2);
    expect(t.sent).toEqual([]);
  });

  it('a participant who left can no longer act', async () => {
    await t.ui.handleMessage(groupMsg(G1, BO, 'list tasks'));
    expect(t.agent.reply).toHaveBeenCalledTimes(1);
    t.groups.set(G1, group(G1, 'Orto comune', [[ADA, true]]));
    t.listeners.get('group-participants.update')!({
      id: G1,
      participants: [{ id: BO }],
      action: 'remove',
    });
    await new Promise(r => setTimeout(r, 0));
    await t.ui.handleMessage(groupMsg(G1, BO, 'list tasks again'));
    expect(t.agent.reply).toHaveBeenCalledTimes(1);
  });

  it('founds one holon per group on first contact, named after the group, and keeps it', async () => {
    await t.ui.handleMessage(groupMsg(G1, ADA, 'add a task'));
    await t.ui.handleMessage(groupMsg(G1, BO, 'and another'));
    await t.ui.handleMessage(groupMsg(G2, BO, 'shopping?'));
    expect(t.createHolon).toHaveBeenCalledTimes(2);
    expect(t.createHolon).toHaveBeenNthCalledWith(1, 'Orto comune');
    expect((await t.bindings.get(G1))?.holonId).toBe('holon_new1');
    expect((await t.bindings.get(G2))?.holonId).toBe('holon_new2');
  });

  it('runs the agent sandboxed to the group holon, as the sender', async () => {
    await t.ui.handleMessage(groupMsg(G1, ADA, 'add a task to fix the gate'));
    await t.ui.handleMessage(groupMsg(G2, BO, 'what do we need?'));
    expect(
      t.replies.map(r => [r.chatId, r.holonId, r.text, r.actor.isAdmin])
    ).toEqual([
      [G1, 'holon_new1', 'add a task to fix the gate', true],
      [G2, 'holon_new2', 'what do we need?', true],
    ]);
    expect(t.replies[0].actor.id).toBe(t.membership.memberKey({ id: ADA }));
    expect(t.sent.map(s => [s.jid, s.text])).toEqual([
      [G1, 'ok for holon_new1'],
      [G2, 'ok for holon_new2'],
    ]);
  });

  it('syncs the group roster into the holon once', async () => {
    await t.ui.handleMessage(groupMsg(G1, ADA, 'hi'));
    await t.ui.handleMessage(groupMsg(G1, ADA, 'hi again'));
    await new Promise(r => setTimeout(r, 0));
    expect(t.ops.syncMembersLog).toHaveBeenCalledTimes(1);
    const desired = (t.ops.syncMembersLog as any).mock.calls[0][1] as Map<
      string,
      string
    >;
    expect([...desired.values()].sort()).toEqual(['admin', 'member']);
  });

  it('without auto-create, an unbound group is told to link a holon', async () => {
    const u = setup({ autoCreate: false });
    await u.ui.handleMessage(groupMsg(G1, ADA, 'add a task'));
    expect(u.createHolon).not.toHaveBeenCalled();
    expect(u.sent[0].text).toMatch(/link/);
  });

  it('asks for text when a voice note arrives and transcription is off', async () => {
    const msg: IncomingMessage = {
      key: { remoteJid: G1, participant: ADA },
      message: {
        audioMessage: {
          ptt: true,
          contextInfo: { mentionedJid: [`${BOT_PN}@s.whatsapp.net`] },
        },
      },
    };
    await t.ui.handleMessage(msg);
    expect(t.agent.reply).not.toHaveBeenCalled();
    expect(t.sent[0].text).toMatch(/text/);
  });
});

describe('WhatsAppUI — linking an existing holon', () => {
  it('refuses a plain member', async () => {
    const t = setup();
    await t.ui.handleMessage(groupMsg(G1, BO, '/link holon_existing'));
    expect(t.sent[0].text).toMatch(/Only a group admin/);
    expect(await t.bindings.get(G1)).toBeNull();
  });

  it('refuses a group admin who is not an admin of the target holon', async () => {
    const t = setup({ roles: new Map([['bot', 'admin']]) });
    await t.ui.handleMessage(groupMsg(G1, ADA, '/link holon_existing'));
    expect(t.sent[0].text).toMatch(/admin of that holon/);
    expect(await t.bindings.get(G1)).toBeNull();
  });

  it('links for a group admin who is a holon admin, and resets the group history', async () => {
    const probe = setup();
    const adaKey = probe.membership.memberKey({ id: ADA });
    const t = setup({
      roles: new Map([
        ['bot', 'admin'],
        [adaKey, 'admin'],
      ]),
    });
    await t.ui.handleMessage(groupMsg(G1, ADA, '/link holon_existing'));
    expect(t.sent[0].text).toMatch(/holon_existing/);
    const b = await t.bindings.get(G1);
    expect(b).toMatchObject({
      holonId: 'holon_existing',
      mode: 'linked',
      boundBy: adaKey,
    });
    await t.ui.handleMessage(groupMsg(G1, BO, 'tasks?'));
    expect(t.replies[0].holonId).toBe('holon_existing');
    expect(t.createHolon).not.toHaveBeenCalled();
  });

  it('shows the bound holon', async () => {
    const t = setup();
    await t.ui.handleMessage(groupMsg(G1, ADA, 'hello'));
    await t.ui.handleMessage(groupMsg(G1, BO, '/holon'));
    expect(t.sent[1].text).toMatch(/holon_new1/);
  });
});

describe('WhatsAppUI — direct messages', () => {
  it('ignores strangers silently', async () => {
    const t = setup();
    await t.ui.handleMessage(dm('393339999999@s.whatsapp.net', 'groups'));
    await t.ui.handleMessage(dm('555@lid', 'groups'));
    expect(t.sent).toEqual([]);
  });

  it('gives operators the bound groups', async () => {
    const t = setup();
    await t.ui.handleMessage(groupMsg(G1, ADA, 'hello'));
    t.sent.length = 0;
    await t.ui.handleMessage(
      dm('555@lid', 'groups', `${OPERATOR_PN}@s.whatsapp.net`)
    );
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].text).toMatch(/Orto comune → \*holon_new1\*/);
    expect(t.agent.reply).toHaveBeenCalledTimes(1); // the DM never reaches the agent
  });

  it('answers operators with help otherwise', async () => {
    const t = setup();
    await t.ui.handleMessage(dm(`${OPERATOR_PN}@s.whatsapp.net`, 'hi'));
    expect(t.sent[0].text).toMatch(/groups/);
  });
});
