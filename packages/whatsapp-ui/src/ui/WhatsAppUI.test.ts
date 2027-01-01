// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GroupHistories,
  HolosphereChatBindings,
  PERSONAL_HOLONS_LENS,
  MembershipSync,
  type ChatReply,
  type HostOutcome,
  type MembershipOps,
  type ReplyInput,
} from '@holons/chat-ui';
import { chatMemberSubject, createSecretCustody } from '@holons/core/auth';
import { JPEG_BYTES, PNG_BYTES, memoryStore } from '@holons/chat-ui/testing';
import { GroupDirectory, type RawGroupMetadata } from './groupDirectory.js';
import {
  WhatsAppUI,
  type IncomingMessage,
  type SocketLike,
  type WhatsAppUIDeps,
} from './WhatsAppUI.js';

const custody = createSecretCustody({ secret: 'secret' });
const memberKey = (id: string) =>
  custody.deriveKeySync!(chatMemberSubject('whatsapp', id)).publicKey;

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
    answer?: (input: ReplyInput) => ChatReply;
    hostImage?: (bytes: Uint8Array) => Promise<HostOutcome>;
    fetch?: typeof fetch;
    extra?: Partial<WhatsAppUIDeps>;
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
  const sent: Array<{
    jid: string;
    text?: string;
    image?: Buffer;
    caption?: string;
  }> = [];
  const reacted: Array<{ jid: string; emoji: string; key: unknown }> = [];
  const listeners = new Map<string, (arg: any) => void>();
  const sock: SocketLike = {
    user: { id: `${BOT_PN}:7@s.whatsapp.net`, lid: '900:7@lid' },
    async sendMessage(jid, content) {
      // The bot's marks on a message are not messages: kept apart.
      if ('react' in content) {
        reacted.push({
          jid,
          emoji: content.react.text,
          key: content.react.key,
        });
        return {};
      }
      sent.push({ jid, ...content });
      return { key: { id: `out${sent.length}` } };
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
  const membership = new MembershipSync(ops, id => memberKey(id));
  const replies: ReplyInput[] = [];
  const agent = {
    reply: vi.fn(async (input: ReplyInput): Promise<ChatReply> => {
      replies.push(input);
      return (
        opts.answer?.(input) ?? {
          text: `ok for ${input.holonId}`,
          images: [],
        }
      );
    }),
  };
  let n = 0;
  const createHolon = vi.fn(async () => `holon_new${++n}`);
  const directory = new GroupDirectory(fetch);
  const bindings = new HolosphereChatBindings(memoryStore(), 'whatsapp');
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
    download: vi.fn(async () => Buffer.from(JPEG_BYTES)),
    hostImage: opts.hostImage,
    media: {
      servers: 'https://blossom.holons.io',
      fetch:
        opts.fetch ??
        (vi.fn(
          async () => new Response(PNG_BYTES as unknown as BodyInit)
        ) as unknown as typeof fetch),
    },
    ...opts.extra,
  });
  ui.attach(sock);
  return {
    ui,
    sent,
    reacted,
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

  it('with personal holons, anyone gets the assistant on their own holon', async () => {
    const personal = new HolosphereChatBindings(
      memoryStore(),
      'whatsapp',
      undefined,
      PERSONAL_HOLONS_LENS
    );
    const t = setup({ extra: { personal } });
    await t.ui.handleMessage({
      ...dm('555@lid', 'add a task: call the vet'),
      pushName: 'Sam',
    });
    expect(t.agent.reply).toHaveBeenCalledTimes(1);
    expect(t.agent.reply.mock.calls[0][0]).toMatchObject({
      chatId: 'dm:555@lid',
      holonId: 'holon_new1',
      actor: { id: memberKey('555@lid'), name: 'Sam', isAdmin: true },
      text: 'add a task: call the vet',
    });
    expect(t.sent).toHaveLength(1);
    // The operator's console verbs still work; their plain words reach the assistant.
    await t.ui.handleMessage(
      dm('777@lid', 'groups', `${OPERATOR_PN}@s.whatsapp.net`)
    );
    expect(t.sent.at(-1)?.text).toMatch(/group/i);
    expect(t.agent.reply).toHaveBeenCalledTimes(1);
    await t.ui.handleMessage(
      dm('777@lid', 'what is due today?', `${OPERATOR_PN}@s.whatsapp.net`)
    );
    expect(t.agent.reply).toHaveBeenCalledTimes(2);
  });

  it('a phone-only private chat links the LID key, or makes no code', async () => {
    const store = memoryStore();
    const mapped = setup({
      extra: {
        linkCodes: store,
        linkSecret: 'secret',
        lidForPhone: async () => '555@lid',
      },
    });
    await mapped.ui.handleMessage(
      dm('393339999999@s.whatsapp.net', '/linkcode')
    );
    const stored = [...store.data.values()].flatMap(m => [...m.values()]);
    expect(stored).toEqual([
      expect.objectContaining({ issuedBy: memberKey('555@lid') }),
    ]);

    const empty = memoryStore();
    const unmapped = setup({
      extra: {
        linkCodes: empty,
        linkSecret: 'secret',
        lidForPhone: async () => null,
      },
    });
    await unmapped.ui.handleMessage(
      dm('393339999999@s.whatsapp.net', '/linkcode')
    );
    expect(unmapped.sent[0].text).toMatch(/group we share/);
    expect(empty.data.size).toBe(0);
  });

  it('answers /linkcode from anyone — and nothing else', async () => {
    const store = memoryStore();
    const t = setup({ extra: { linkCodes: store, linkSecret: 'secret' } });
    await t.ui.handleMessage(
      dm('555@lid', '/linkcode', '393339999999@s.whatsapp.net')
    );
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].jid).toBe('555@lid');
    expect(t.sent[0].text).toMatch(/\/linkcode [A-Z2-9]{4}-[A-Z2-9]{4}/);
    // the code is the LID's key (as in groups), and no phone number is stored
    const stored = [...store.data.values()].flatMap(m => [...m.values()]);
    expect(stored).toEqual([
      expect.objectContaining({
        scope: 'person',
        issuedBy: memberKey('555@lid'),
      }),
    ]);
    expect(JSON.stringify(stored)).not.toMatch(/393339999999|555@lid/);
    // anything else from a stranger is still ignored
    await t.ui.handleMessage(dm('555@lid', 'groups'));
    expect(t.sent).toHaveLength(1);
    expect(t.agent.reply).not.toHaveBeenCalled();
  });
});

describe('WhatsAppUI — pictures', () => {
  const PIC = 'https://blossom.holons.io/abc.png';
  const mention = { mentionedJid: [`${BOT_PN}@s.whatsapp.net`] };

  it('sends a reply picture as one captioned image', async () => {
    const t = setup({
      answer: () => ({
        text: 'The gate task.',
        images: [{ kind: 'url', url: PIC }],
      }),
    });
    await t.ui.handleMessage(groupMsg(G1, ADA, 'show the gate task'));
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].caption).toBe('The gate task.');
    expect(Array.from(t.sent[0].image!.subarray(0, 4))).toEqual([
      0x89, 0x50, 0x4e, 0x47,
    ]);
  });

  it('falls back to text with a link when the picture cannot be fetched', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 404 }));
    const t = setup({
      answer: () => ({ text: 'Here.', images: [{ kind: 'url', url: PIC }] }),
      fetch: fetchMock as unknown as typeof fetch,
    });
    await t.ui.handleMessage(groupMsg(G1, ADA, 'show it'));
    expect(t.sent).toEqual([{ jid: G1, text: `Here.\n\n🖼 ${PIC}` }]);
  });

  it('never fetches a picture from a host outside MEDIA_SERVERS', async () => {
    const fetchMock = vi.fn();
    const t = setup({
      answer: () => ({
        text: 'Here.',
        images: [{ kind: 'url', url: 'http://169.254.169.254/x.png' }],
      }),
      fetch: fetchMock as unknown as typeof fetch,
    });
    await t.ui.handleMessage(groupMsg(G1, ADA, 'show it'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(t.sent[0].image).toBeUndefined();
  });

  it('sends long text first, then the pictures', async () => {
    const t = setup({
      answer: () => ({
        text: 'x'.repeat(1500),
        images: [
          { kind: 'bytes', bytes: PNG_BYTES, type: 'image/png' },
          { kind: 'bytes', bytes: PNG_BYTES, type: 'image/png', caption: 'QR' },
        ],
      }),
    });
    await t.ui.handleMessage(groupMsg(G1, ADA, 'details'));
    expect(
      t.sent.map(s => (s.image ? `img:${s.caption ?? ''}` : 'text'))
    ).toEqual(['text', 'img:', 'img:QR']);
  });

  it('hosts a PDF sent with a request, or the one a request replies to, and hands its link to the agent', async () => {
    const DOC = 'https://blossom.holons.io/abc.pdf';
    const hostDocument = vi.fn(
      async (): Promise<HostOutcome> => ({
        ok: true,
        url: DOC,
        type: 'application/pdf',
      })
    );
    const t = setup({ extra: { hostDocument } });
    const pdf = { mimetype: 'application/pdf', fileName: 'quote.pdf' };
    await t.ui.handleMessage({
      key: { remoteJid: G1, participant: ADA, id: 'd1' },
      message: {
        documentMessage: {
          ...pdf,
          caption: `@${BOT_PN} keep this in the brain`,
          contextInfo: mention,
        },
      },
    });
    await t.ui.handleMessage({
      key: { remoteJid: G1, participant: ADA, id: 'd2' },
      message: {
        extendedTextMessage: {
          text: `@${BOT_PN} and this one`,
          contextInfo: {
            ...mention,
            stanzaId: 'd0',
            participant: ADA,
            quotedMessage: { documentMessage: pdf },
          },
        },
      },
    });
    expect(hostDocument).toHaveBeenCalledTimes(2);
    expect(t.replies.map(r => [r.text, r.documents])).toEqual([
      ['keep this in the brain', [{ url: DOC, name: 'quote.pdf' }]],
      ['and this one', [{ url: DOC, name: 'quote.pdf' }]],
    ]);
    // Without a host for documents the member is told, not ignored.
    const off = setup();
    await off.ui.handleMessage({
      key: { remoteJid: G1, participant: ADA, id: 'd3' },
      message: {
        documentMessage: {
          ...pdf,
          caption: `@${BOT_PN} keep this`,
          contextInfo: mention,
        },
      },
    });
    expect(off.replies[0].documents).toEqual([
      { failed: 'documents are not enabled on this bot' },
    ]);
  });

  it('hosts a photo sent with a request and hands its URL to the agent', async () => {
    const hostImage = vi.fn(
      async (): Promise<HostOutcome> => ({
        ok: true,
        url: PIC,
        type: 'image/jpeg',
      })
    );
    const t = setup({ hostImage });
    await t.ui.handleMessage({
      key: { remoteJid: G1, participant: ADA, id: 'p1' },
      message: {
        imageMessage: {
          caption: `@${BOT_PN} add this picture to the gate task`,
          contextInfo: mention,
        },
      },
    });
    expect(hostImage).toHaveBeenCalledTimes(1);
    expect(Array.from(hostImage.mock.calls[0][0] as Uint8Array)).toEqual(
      Array.from(JPEG_BYTES)
    );
    expect(t.replies[0]).toMatchObject({
      text: 'add this picture to the gate task',
      pictures: [{ url: PIC }],
    });
  });

  it('uses the photo a request replies to', async () => {
    const hostImage = vi.fn(
      async (): Promise<HostOutcome> => ({
        ok: true,
        url: PIC,
        type: 'image/jpeg',
      })
    );
    const t = setup({ hostImage });
    await t.ui.handleMessage({
      key: { remoteJid: G1, participant: BO, id: 'p2' },
      message: {
        extendedTextMessage: {
          text: `@${BOT_PN} put this on the gate task`,
          contextInfo: {
            ...mention,
            stanzaId: 'photo1',
            participant: ADA,
            quotedMessage: { imageMessage: { caption: '' } },
          },
        },
      },
    });
    // Hosted to keep, and handed to the agent to look at.
    expect(t.replies[0].pictures).toEqual([
      { url: PIC, image: { mediaType: 'image/jpeg', data: '/9j/4AAQAQI=' } },
    ]);
  });

  it('tells the agent when a photo could not be stored', async () => {
    const t = setup({
      hostImage: async () => ({ ok: false, reason: 'upload-failed: 500' }),
    });
    await t.ui.handleMessage({
      key: { remoteJid: G1, participant: ADA, id: 'p3' },
      message: {
        imageMessage: { caption: `@${BOT_PN} save this`, contextInfo: mention },
      },
    });
    // Not stored, and still shown to the model: the bill is read anyway.
    expect(t.replies[0].pictures).toEqual([
      {
        failed: 'the picture server did not take it',
        image: {
          mediaType: 'image/jpeg',
          data: Buffer.from(JPEG_BYTES).toString('base64'),
        },
      },
    ]);
  });
});

describe('WhatsAppUI — marks', () => {
  it('"done" is a ✅ on the member\'s message, not a message', async () => {
    const t = setup({
      answer: () => ({ text: '✅', images: [], ack: 'done' }),
    });
    const msg = groupMsg(G1, BO, 'add a task to fix the gate');
    await t.ui.handleMessage(msg);
    expect(t.sent).toEqual([]);
    expect(t.reacted.map(r => r.emoji)).toEqual(['👀', '✅']);
    expect(t.reacted.every(r => r.jid === G1 && r.key === msg.key)).toBe(true);
  });

  it('an answer in words is sent and the eyes are taken off', async () => {
    const t = setup();
    await t.ui.handleMessage(groupMsg(G1, BO, 'what is left?'));
    await new Promise(r => setTimeout(r, 0));
    expect(t.sent).toHaveLength(1);
    expect(t.reacted.map(r => r.emoji)).toEqual(['👀', '']);
  });

  it('with reactions off the assistant only writes', async () => {
    const t = setup({ extra: { reactions: false } });
    await t.ui.handleMessage(groupMsg(G1, BO, 'what is left?'));
    expect(t.reacted).toEqual([]);
    expect(t.sent).toHaveLength(1);
  });
});

describe('WhatsAppUI — safety follow-ups', () => {
  const adaKey = memberKey(ADA);

  it('refuses a write when the sender left after their message was accepted', async () => {
    let checks: boolean[] = [];
    const t = setup({
      extra: { memberRecheckMs: 0 },
      answer: () => ({ text: 'ok', images: [] }),
    });
    t.agent.reply.mockImplementation(async (input: ReplyInput) => {
      // BO leaves while the agent is thinking; the write-time check re-reads.
      t.groups.set(G1, group(G1, 'Orto comune', [[ADA, true]]));
      checks = [await input.stillMember!()];
      return { text: 'ok', images: [] };
    });
    await t.ui.handleMessage(groupMsg(G1, BO, 'add a task'));
    expect(checks).toEqual([false]);
  });

  it('sends a link code privately to the holon admin who asked', async () => {
    const t = setup({
      roles: new Map([
        ['bot', 'admin'],
        [adaKey, 'admin'],
      ]),
      extra: {
        linkCodes: memoryStore(),
        linkSecret: 'secret',
      },
    });
    await t.ui.handleMessage(groupMsg(G1, ADA, 'hello')); // founds the holon
    t.sent.length = 0;
    await t.ui.handleMessage(groupMsg(G1, ADA, '/linkcode'));
    const dmToAda = t.sent.find(s => s.jid === ADA);
    expect(dmToAda?.text).toMatch(/[A-Z2-9]{4}-[A-Z2-9]{4}/);
    expect(t.sent.find(s => s.jid === G1)?.text).toMatch(/private message/);
  });

  it('lets operators list every group the bot is in, linked or not', async () => {
    const t = setup({
      autoCreate: false,
      extra: {
        listGroups: async () => [group(G2, 'Cucina', [[BO, true]])],
      },
    });
    await t.ui.handleMessage(dm(`${OPERATOR_PN}@s.whatsapp.net`, 'groups'));
    expect(t.sent[0].text).toMatch(/1\. Cucina → not linked/);
    await t.ui.handleMessage(dm(`${OPERATOR_PN}@s.whatsapp.net`, 'create 1'));
    expect(t.sent[1].text).toMatch(/Founded holon \*holon_new1\* for Cucina/);
  });
});

describe('WhatsAppUI — replies to voice notes, texts and task cards', () => {
  const mention = { mentionedJid: [`${BOT_PN}@s.whatsapp.net`] };
  const OGG = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 0, 0, 0]);
  const VOICE_URL = 'https://blossom.holons.io/voice.ogg';
  const withVoice = (answer?: (input: ReplyInput) => ChatReply) => {
    const transcribe = vi.fn(async () => 'Fix the gate on Saturday at nine');
    const hostAudio = vi.fn(
      async (): Promise<HostOutcome> => ({
        ok: true,
        url: VOICE_URL,
        type: 'audio/ogg',
      })
    );
    const t = setup({
      ...(answer ? { answer } : {}),
      extra: {
        transcriber: { transcribe } as unknown as WhatsAppUIDeps['transcriber'],
        hostAudio,
        download: vi.fn(async () => Buffer.from(OGG)),
      },
    });
    return { ...t, transcribe, hostAudio };
  };

  it('a voice note replying to the bot is transcribed, hosted and becomes the request', async () => {
    const t = withVoice();
    await t.ui.handleMessage({
      key: { remoteJid: G1, participant: ADA, id: 'v1' },
      message: {
        audioMessage: {
          ptt: true,
          mimetype: 'audio/ogg',
          contextInfo: {
            participant: `${BOT_PN}@s.whatsapp.net`,
            stanzaId: 'botmsg',
            quotedMessage: { conversation: 'Added.' },
          },
        },
      },
    });
    expect(t.replies[0].text).toBe('Fix the gate on Saturday at nine');
    expect(t.replies[0].audio).toEqual([
      {
        transcript: 'Fix the gate on Saturday at nine',
        url: VOICE_URL,
        quoted: false,
      },
    ]);
    expect(t.replies[0].quoted).toEqual({ text: 'Added.', fromBot: true });
  });

  it("a mention replying to someone else's voice note hears that note", async () => {
    const t = withVoice();
    await t.ui.handleMessage({
      key: { remoteJid: G1, participant: BO, id: 'r1' },
      message: {
        extendedTextMessage: {
          text: `@${BOT_PN} make a task from this`,
          contextInfo: {
            ...mention,
            stanzaId: 'adavoice',
            participant: ADA,
            quotedMessage: { audioMessage: { ptt: true } },
          },
        },
      },
    });
    expect(t.transcribe).toHaveBeenCalledTimes(1);
    expect(t.replies[0].text).toBe('make a task from this');
    expect(t.replies[0].audio).toEqual([
      {
        transcript: 'Fix the gate on Saturday at nine',
        url: VOICE_URL,
        quoted: true,
      },
    ]);
  });

  it('hands the agent the text a request replies to, with its author', async () => {
    const t = setup();
    await t.ui.handleMessage({
      key: { remoteJid: G1, participant: BO, id: 'r2' },
      message: {
        extendedTextMessage: {
          text: `@${BOT_PN} add this as a task`,
          contextInfo: {
            ...mention,
            stanzaId: 'adatext',
            participant: ADA,
            quotedMessage: { conversation: 'We need more firewood' },
          },
        },
      },
    });
    expect(t.replies[0].quoted).toEqual({
      text: 'We need more firewood',
      from: ADA,
    });
  });

  it("a reply to the bot's task card is about that task, and the card is not kept as a photo", async () => {
    const hostImage = vi.fn(
      async (): Promise<HostOutcome> => ({
        ok: true,
        url: 'https://blossom.holons.io/x.jpg',
        type: 'image/jpeg',
      })
    );
    const t = setup({
      hostImage,
      answer: input =>
        input.quoted
          ? { text: 'ok', images: [] }
          : {
              text: 'Added.',
              images: [{ kind: 'bytes', bytes: PNG_BYTES, type: 'image/png' }],
              cardOf: 't42',
            },
    });
    await t.ui.handleMessage(groupMsg(G1, ADA, `@${BOT_PN} add fix the gate`));
    expect(t.sent[0].image).toBeDefined();
    await t.ui.handleMessage({
      key: { remoteJid: G1, participant: BO, id: 'r3' },
      message: {
        extendedTextMessage: {
          text: 'done',
          contextInfo: {
            participant: `${BOT_PN}@s.whatsapp.net`,
            stanzaId: 'out1',
            quotedMessage: { imageMessage: { caption: 'Added.' } },
          },
        },
      },
    });
    expect(t.replies[1].quoted).toEqual({ taskId: 't42' });
    expect(t.replies[1].pictures).toBeUndefined();
    expect(hostImage).not.toHaveBeenCalled();
  });
});

describe('WhatsAppUI — posting unprompted (sendToGroup)', () => {
  const G3 = '120363000000000003@g.us';
  function withBot() {
    const t = setup();
    t.groups.set(
      G3,
      group(G3, 'Con il bot', [
        [ADA, true],
        [BOT_LID, false],
      ])
    );
    return t;
  }

  it('posts text into a group the bot is in, quoting nothing', async () => {
    const t = withBot();
    expect(await t.ui.sendToGroup(G3, { text: '⏰ hi', images: [] })).toBe(
      true
    );
    expect(t.sent).toEqual([{ jid: G3, text: '⏰ hi' }]);
  });

  it('sends pictures through the reply path', async () => {
    const t = withBot();
    expect(
      await t.ui.sendToGroup(G3, {
        text: 'board',
        images: [{ kind: 'bytes', bytes: PNG_BYTES, type: 'image/png' }],
      })
    ).toBe(true);
    expect(t.sent[0].image).toBeDefined();
    expect(t.sent[0].caption).toBe('board');
  });

  it('refuses a group the bot is not in, an unknown group, and a direct chat', async () => {
    const t = withBot();
    expect(await t.ui.sendToGroup(G1, { text: 'x', images: [] })).toBe(false);
    expect(
      await t.ui.sendToGroup('120363000000000099@g.us', {
        text: 'x',
        images: [],
      })
    ).toBe(false);
    expect(
      await t.ui.sendToGroup('111@s.whatsapp.net', { text: 'x', images: [] })
    ).toBe(false);
    expect(t.sent).toEqual([]);
  });

  it('a reply to a "starting now" post is about that task', async () => {
    const t = withBot();
    await t.ui.sendToGroup(G3, {
      text: '▶️ Task starting now: *Fix the gate* (09:00)',
      images: [],
      cardOf: 't7',
    });
    await t.ui.handleMessage({
      key: { remoteJid: G3, participant: ADA, id: 'r9' },
      message: {
        extendedTextMessage: {
          text: 'done',
          contextInfo: {
            participant: `${BOT_PN}@s.whatsapp.net`,
            stanzaId: 'out1',
            quotedMessage: { conversation: '▶️ Task starting now' },
          },
        },
      },
    });
    expect(t.replies[0].quoted).toEqual({ taskId: 't7' });
  });

  it('returns false when the socket refuses', async () => {
    const t = withBot();
    const ui = t.ui as unknown as { sock: SocketLike };
    ui.sock.sendMessage = async () => {
      throw new Error('offline');
    };
    expect(await t.ui.sendToGroup(G3, { text: 'x', images: [] })).toBe(false);
  });
});
