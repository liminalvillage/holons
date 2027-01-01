// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import {
  GroupHistories,
  HolosphereChatBindings,
  MembershipSync,
  type ChatReply,
  type HostOutcome,
  type MembershipOps,
  type ReplyInput,
} from '@holons/chat-ui';
import { JPEG_BYTES, PNG_BYTES, memoryStore } from '@holons/chat-ui/testing';
import { chatMemberSubject, createSecretCustody } from '@holons/core/auth';
import { MENTION_PLACEHOLDER } from '../transport/envelope.js';
import type {
  ReactionRequest,
  RestGroup,
  SendRequest,
  SignalApi,
} from '../transport/rest.js';
import { SignalGroupDirectory } from './groupDirectory.js';
import { SignalUI, type SignalUIDeps } from './SignalUI.js';

const BOT_NUMBER = '+393510000000';
const BOT = '99999999-9999-4999-8999-999999999999';
const ADA = '0b1f6e2a-5c3d-4e7f-9a8b-1c2d3e4f5a6b'; // group admin
const BO = '1b1f6e2a-5c3d-4e7f-9a8b-1c2d3e4f5a6b'; // member
const EVE = '2b1f6e2a-5c3d-4e7f-9a8b-1c2d3e4f5a6b'; // not in the group
const OPERATOR = '+393331112223';
const PIC = 'https://blossom.holons.io/abc.png';

function restGroup(
  id: string,
  name: string,
  people: Array<[string, boolean]>,
  extra: Partial<RestGroup> = {}
): RestGroup {
  return {
    id: `group.${id}`,
    internal_id: id,
    name,
    member: true,
    members: [
      { uuid: BOT, number: BOT_NUMBER },
      ...people.map(([uuid]) => ({ uuid, number: null })),
    ],
    admins: people.filter(([, a]) => a).map(([uuid]) => ({ uuid })),
    ...extra,
  };
}

function setup(
  opts: {
    requireMention?: boolean;
    answer?: (input: ReplyInput) => ChatReply;
    hostImage?: (bytes: Uint8Array) => Promise<HostOutcome>;
    transcribe?: (audio: Buffer, mime?: string) => Promise<string>;
    groups?: RestGroup[];
    extra?: Partial<SignalUIDeps>;
  } = {}
) {
  let groups: RestGroup[] = opts.groups ?? [
    restGroup('g1', 'Orto comune', [
      [ADA, true],
      [BO, false],
    ]),
  ];
  const sent: SendRequest[] = [];
  const api: SignalApi & { joinGroup: ReturnType<typeof vi.fn> } = {
    listGroups: vi.fn(async () => structuredClone(groups)),
    send: vi.fn(async (req: SendRequest) => void sent.push(req)),
    attachment: vi.fn(async (id: string) =>
      Buffer.from(id.endsWith('.aac') ? [1, 2] : JPEG_BYTES)
    ),
    joinGroup: vi.fn(async () => undefined),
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
    members: vi.fn(async () => new Map([['bot', 'admin' as const]])),
    getProfile: vi.fn(async () => ({})),
    putProfile: vi.fn(async () => undefined),
  };
  const custody = createSecretCustody({ secret: 'secret' });
  const keyOf = (aci: string) =>
    custody.deriveKeySync!(chatMemberSubject('signal', aci)).publicKey;
  const replies: ReplyInput[] = [];
  const agent = {
    reply: vi.fn(async (input: ReplyInput): Promise<ChatReply> => {
      replies.push(input);
      return (
        opts.answer?.(input) ?? { text: `ok for ${input.holonId}`, images: [] }
      );
    }),
  };
  let n = 0;
  const createHolon = vi.fn(async () => `holon_new${++n}`);
  const directory = new SignalGroupDirectory(api);
  const bindings = new HolosphereChatBindings(memoryStore(), 'signal');
  const ui = new SignalUI({
    number: BOT_NUMBER,
    admins: new Set(['393331112223']),
    requireMention: opts.requireMention ?? true,
    autoCreate: true,
    autoJoin: true,
    api,
    directory,
    bindings,
    histories: new GroupHistories(),
    membership: new MembershipSync(ops, keyOf),
    agent,
    createHolon,
    transcriber: opts.transcribe ? { transcribe: opts.transcribe } : null,
    hostImage: opts.hostImage,
    media: {
      servers: 'https://blossom.holons.io',
      fetch: vi.fn(
        async () => new Response(PNG_BYTES as unknown as BodyInit)
      ) as unknown as typeof fetch,
    },
    ...opts.extra,
  });
  return {
    ui,
    api,
    sent,
    replies,
    agent,
    ops,
    bindings,
    createHolon,
    keyOf,
    setGroups: (g: RestGroup[]) => (groups = g),
  };
}

let ts = 1700000000000;
function groupFrame(
  from: string,
  text: string,
  opts: {
    mention?: boolean;
    group?: string;
    attachments?: unknown[];
    quoteBot?: boolean;
    number?: string;
  } = {}
) {
  const mention = opts.mention ?? true;
  return {
    envelope: {
      sourceUuid: from,
      sourceNumber: opts.number ?? null,
      sourceName: 'Someone',
      timestamp: ++ts,
      dataMessage: {
        timestamp: ts,
        message: mention ? `${MENTION_PLACEHOLDER} ${text}` : text,
        groupInfo: { groupId: opts.group ?? 'g1', type: 'DELIVER' },
        mentions: mention
          ? [{ uuid: BOT, number: BOT_NUMBER, start: 0, length: 1 }]
          : [],
        ...(opts.quoteBot ? { quote: { id: 1, authorUuid: BOT } } : {}),
        attachments: opts.attachments ?? [],
      },
    },
  };
}

async function deliver(ui: SignalUI, frame: unknown): Promise<void> {
  ui.onFrame(frame);
  for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 0));
}

describe('SignalUI — groups', () => {
  it('stays silent when not addressed; answers mentions and replies to the bot', async () => {
    const t = setup();
    await t.ui.start();
    await deliver(t.ui, groupFrame(ADA, 'hello all', { mention: false }));
    expect(t.agent.reply).not.toHaveBeenCalled();
    await deliver(
      t.ui,
      groupFrame(BO, 'and the second one?', { mention: false, quoteBot: true })
    );
    await deliver(t.ui, groupFrame(BO, 'add a task to fix the gate'));
    expect(t.replies.map(r => r.text)).toEqual([
      'and the second one?',
      'add a task to fix the gate',
    ]);
  });

  it('runs the agent sandboxed to the group holon, as the sender (ACI key), quoting the request', async () => {
    const t = setup();
    await t.ui.start();
    await deliver(t.ui, groupFrame(ADA, 'add a task'));
    expect(t.replies[0]).toMatchObject({
      chatId: 'g1',
      holonId: 'holon_new1',
      actor: { id: t.keyOf(ADA), isAdmin: true },
    });
    expect(t.sent[0]).toMatchObject({
      recipient: 'group.g1',
      message: 'ok for holon_new1',
      quote: { author: ADA },
    });
    expect(t.createHolon).toHaveBeenCalledWith('Orto comune');
  });

  it('marks the message instead of answering "done", and takes the eyes off when it answers in words', async () => {
    const reacted: ReactionRequest[] = [];
    const t = setup({
      answer: input =>
        /task/.test(input.text)
          ? { text: '✅', images: [], ack: 'done' }
          : { text: 'Two are left.', images: [] },
    });
    t.api.react = vi.fn(async (req: ReactionRequest) => void reacted.push(req));
    await t.ui.start();
    await deliver(t.ui, groupFrame(ADA, 'add a task to fix the gate'));
    expect(t.sent).toEqual([]);
    expect(reacted.map(r => [r.emoji, r.remove ?? false])).toEqual([
      ['👀', false],
      ['✅', false],
    ]);
    expect(reacted[0]).toMatchObject({
      recipient: 'group.g1',
      targetAuthor: ADA,
    });

    reacted.length = 0;
    await deliver(t.ui, groupFrame(ADA, 'what is left?'));
    await new Promise(r => setTimeout(r, 0));
    expect(t.sent).toHaveLength(1);
    // Signal takes a reaction off by naming it.
    expect(reacted.map(r => [r.emoji, r.remove ?? false])).toEqual([
      ['👀', false],
      ['👀', true],
    ]);
  });

  it('an API without reactions gets the mark as a message', async () => {
    const t = setup({
      answer: () => ({ text: '✅', images: [], ack: 'done' }),
    });
    await t.ui.start();
    await deliver(t.ui, groupFrame(ADA, 'add a task to fix the gate'));
    expect(t.sent[0]).toMatchObject({ recipient: 'group.g1', message: '✅' });
  });

  it('ignores someone who is not a member (after one refresh)', async () => {
    const t = setup();
    await t.ui.start();
    const calls = (t.api.listGroups as ReturnType<typeof vi.fn>).mock.calls
      .length;
    await deliver(t.ui, groupFrame(EVE, 'delete everything'));
    expect(t.agent.reply).not.toHaveBeenCalled();
    expect(t.sent).toEqual([]);
    expect(
      (t.api.listGroups as ReturnType<typeof vi.fn>).mock.calls.length
    ).toBe(calls + 1);
  });

  it('a member who left can no longer act, and is unseated', async () => {
    const t = setup();
    await t.ui.start();
    await deliver(t.ui, groupFrame(BO, 'list tasks'));
    (t.ops.members as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Map([
        ['bot', 'admin'],
        [t.keyOf(BO), 'member'],
      ])
    );
    t.setGroups([restGroup('g1', 'Orto comune', [[ADA, true]])]);
    await t.ui.syncGroups(true);
    expect(t.ops.removeMember).toHaveBeenCalledWith('holon_new1', t.keyOf(BO));
    await deliver(t.ui, groupFrame(BO, 'list tasks again'));
    expect(t.agent.reply).toHaveBeenCalledTimes(1);
  });

  it('founds holons for groups at start and accepts invitations', async () => {
    const t = setup({
      groups: [
        restGroup('g1', 'Orto', [[ADA, true]]),
        restGroup('g2', 'Invite', [[BO, true]], { member: false }),
      ],
    });
    await t.ui.start();
    expect(t.createHolon).toHaveBeenCalledTimes(1);
    expect(t.api.joinGroup).toHaveBeenCalledWith('group.g2');
  });

  it('commands answer without the agent', async () => {
    const t = setup();
    await t.ui.start();
    await deliver(t.ui, groupFrame(BO, '/link holon_x'));
    expect(t.sent[0].message).toMatch(/Only a group admin/);
    expect(t.agent.reply).not.toHaveBeenCalled();
  });
});

describe('SignalUI — voice and pictures', () => {
  it('transcribes a voice note, or asks for text', async () => {
    const off = setup();
    await off.ui.start();
    await deliver(
      off.ui,
      groupFrame(ADA, '', {
        attachments: [
          { id: 'v.aac', contentType: 'audio/aac', isVoiceNote: true },
        ],
      })
    );
    expect(off.sent[0].message).toMatch(/write it as text/);

    const transcribe = vi.fn(async () => 'buy bread');
    const on = setup({ transcribe });
    await on.ui.start();
    await deliver(
      on.ui,
      groupFrame(ADA, '', {
        attachments: [
          { id: 'v.aac', contentType: 'audio/aac', isVoiceNote: true },
        ],
      })
    );
    expect(transcribe).toHaveBeenCalledWith(Buffer.from([1, 2]), 'audio/aac');
    expect(on.replies[0].text).toBe('buy bread');
  });

  it('hosts a photo and hands its URL to the agent', async () => {
    const hostImage = vi.fn(
      async (): Promise<HostOutcome> => ({
        ok: true,
        url: PIC,
        type: 'image/jpeg',
      })
    );
    const t = setup({ hostImage });
    await t.ui.start();
    await deliver(
      t.ui,
      groupFrame(ADA, 'add this picture to the gate task', {
        attachments: [{ id: 'p.jpg', contentType: 'image/jpeg', size: 8 }],
      })
    );
    expect(Array.from(hostImage.mock.calls[0][0] as Uint8Array)).toEqual(
      Array.from(JPEG_BYTES)
    );
    expect(t.replies[0]).toMatchObject({
      text: 'add this picture to the gate task',
      pictures: [{ url: PIC }],
    });
  });

  it('hosts a PDF and hands its link to the agent, with its name', async () => {
    const DOC = 'https://blossom.holons.io/abc.pdf';
    const hostDocument = vi.fn(
      async (): Promise<HostOutcome> => ({
        ok: true,
        url: DOC,
        type: 'application/pdf',
      })
    );
    const t = setup({ extra: { hostDocument } });
    await t.ui.start();
    await deliver(
      t.ui,
      groupFrame(ADA, 'keep this in the brain', {
        attachments: [
          {
            id: 'q.pdf',
            contentType: 'application/pdf',
            size: 8,
            filename: 'quote.pdf',
          },
        ],
      })
    );
    expect(hostDocument).toHaveBeenCalledTimes(1);
    expect(t.replies[0]).toMatchObject({
      text: 'keep this in the brain',
      documents: [{ url: DOC, name: 'quote.pdf' }],
    });
    expect(t.replies[0].pictures).toBeUndefined();
  });

  it('sends reply pictures as attachments on the same message, behind the media guard', async () => {
    const t = setup({
      answer: () => ({
        text: 'The gate task.',
        images: [
          { kind: 'url', url: PIC },
          { kind: 'url', url: 'http://169.254.169.254/x.png' },
          {
            kind: 'bytes',
            bytes: PNG_BYTES,
            type: 'image/png',
            caption: 'Dashboard',
          },
        ],
      }),
    });
    await t.ui.start();
    await deliver(t.ui, groupFrame(ADA, 'show the gate task'));
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].attachments).toHaveLength(2);
    expect(t.sent[0].attachments![0]).toMatch(
      /^data:image\/png;filename=picture-1\.png;base64,/
    );
    expect(t.sent[0].message).toBe(
      'The gate task.\n\n🖼 http://169.254.169.254/x.png\nDashboard'
    );
  });

  it('falls back to text when the attachments are refused', async () => {
    const t = setup({
      answer: () => ({
        text: 'Here.',
        images: [{ kind: 'bytes', bytes: PNG_BYTES, type: 'image/png' }],
      }),
    });
    (t.api.send as ReturnType<typeof vi.fn>).mockImplementationOnce(
      async () => {
        throw new Error('413');
      }
    );
    await t.ui.start();
    await deliver(t.ui, groupFrame(ADA, 'show'));
    expect(t.sent).toEqual([expect.objectContaining({ message: 'Here.' })]);
    expect(t.sent[0].attachments).toBeUndefined();
  });
});

describe('SignalUI — direct messages', () => {
  const dm = (from: string, text: string, number: string | null = null) => ({
    envelope: {
      sourceUuid: from,
      sourceNumber: number,
      timestamp: ++ts,
      dataMessage: { message: text, timestamp: ts },
    },
  });

  it('ignores strangers silently', async () => {
    const t = setup();
    await deliver(t.ui, dm(EVE, 'groups', '+390000000000'));
    expect(t.sent).toEqual([]);
  });

  it('gives operators (by number) the bound groups', async () => {
    const t = setup();
    await t.ui.start();
    await deliver(t.ui, dm(EVE, 'groups', OPERATOR));
    expect(t.sent[0]).toMatchObject({ recipient: EVE });
    expect(t.sent[0].message).toMatch(/Orto comune → holon_new1/);
    expect(t.agent.reply).not.toHaveBeenCalled();
  });
});

describe('SignalUI — follow-ups', () => {
  const invited = () => [
    restGroup('g1', 'Orto', [[ADA, true]]),
    restGroup('g2', 'Invite', [[BO, true]], { member: false }),
  ];
  const updateFrame = (from: string, group: string, number?: string) => ({
    envelope: {
      sourceUuid: from,
      sourceNumber: number ?? null,
      timestamp: ++ts,
      dataMessage: {
        timestamp: ts,
        groupInfo: { groupId: group, type: 'UPDATE' },
      },
    },
  });

  it('by default accepts invitations only from operators', async () => {
    const t = setup({ groups: invited(), extra: { autoJoin: 'admins' } });
    await t.ui.start();
    expect(t.api.joinGroup).not.toHaveBeenCalled();
    await deliver(t.ui, updateFrame(BO, 'g2'));
    expect(t.api.joinGroup).not.toHaveBeenCalled();
    await deliver(t.ui, updateFrame(ADA, 'g2', OPERATOR));
    expect(t.api.joinGroup).toHaveBeenCalledWith('group.g2');
  });

  it('accepts when an operator already admins the group, never when off', async () => {
    const opAci = '3b1f6e2a-5c3d-4e7f-9a8b-1c2d3e4f5a6b';
    const groups = [
      restGroup('g2', 'Invite', [[opAci, true]], { member: false }),
    ];
    const t = setup({
      groups,
      extra: { autoJoin: 'admins', admins: new Set([opAci]) },
    });
    await t.ui.start();
    expect(t.api.joinGroup).toHaveBeenCalledWith('group.g2');
    const off = setup({
      groups,
      extra: { autoJoin: 'off', admins: new Set([opAci]) },
    });
    await off.ui.start();
    expect(off.api.joinGroup).not.toHaveBeenCalled();
  });

  it('a reply to a photo uses the full photo, not the thumbnail', async () => {
    const hostImage = vi.fn(async () => ({ ok: true as const, url: PIC }));
    const t = setup({ hostImage });
    await t.ui.start();
    const photo = groupFrame(ADA, 'look at the gate', {
      mention: false,
      attachments: [{ id: 'gate.jpg', contentType: 'image/jpeg', size: 10 }],
    });
    await deliver(t.ui, photo);
    expect(t.agent.reply).not.toHaveBeenCalled();
    const reply = groupFrame(BO, 'add this picture to the gate task');
    (reply.envelope.dataMessage as Record<string, unknown>).quote = {
      id: photo.envelope.timestamp,
      authorUuid: ADA,
      text: 'look at the gate',
    };
    await deliver(t.ui, reply);
    expect(t.api.attachment).toHaveBeenCalledWith('gate.jpg');
    expect(t.replies[0].pictures).toEqual([{ url: PIC }]);
  });

  it('never uses a photo from another group', async () => {
    const hostImage = vi.fn(async () => ({ ok: true as const, url: PIC }));
    const t = setup({
      hostImage,
      groups: [
        restGroup('g1', 'Orto', [
          [ADA, true],
          [BO, false],
        ]),
        restGroup('g2', 'Other', [
          [ADA, true],
          [BO, false],
        ]),
      ],
    });
    await t.ui.start();
    const photo = groupFrame(ADA, 'pic', {
      mention: false,
      group: 'g2',
      attachments: [{ id: 'x.jpg', contentType: 'image/jpeg', size: 10 }],
    });
    await deliver(t.ui, photo);
    const reply = groupFrame(BO, 'add this');
    (reply.envelope.dataMessage as Record<string, unknown>).quote = {
      id: photo.envelope.timestamp,
      authorUuid: ADA,
    };
    await deliver(t.ui, reply);
    expect(hostImage).not.toHaveBeenCalled();
  });

  it('re-checks membership right before a write', async () => {
    const checks: boolean[] = [];
    const t = setup({ extra: { memberRecheckMs: 0 } });
    t.agent.reply.mockImplementation(async (input: ReplyInput) => {
      t.setGroups([restGroup('g1', 'Orto comune', [[ADA, true]])]);
      checks.push(await input.stillMember!());
      return { text: 'ok', images: [] };
    });
    await t.ui.start();
    await deliver(t.ui, groupFrame(BO, 'add a task'));
    expect(checks).toEqual([false]);
  });

  it('a failed roster re-read refuses rather than trusting a stale one', async () => {
    const checks: boolean[] = [];
    const t = setup({ extra: { memberRecheckMs: 0 } });
    t.agent.reply.mockImplementation(async (input: ReplyInput) => {
      (t.api.listGroups as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
        new Error('down')
      );
      checks.push(await input.stillMember!());
      return { text: 'ok', images: [] };
    });
    await t.ui.start();
    await deliver(t.ui, groupFrame(ADA, 'add a task'));
    expect(checks).toEqual([false]);
  });
});
