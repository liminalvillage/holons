// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import {
  GroupHistories,
  HolosphereChatBindings,
  MembershipSync,
  type ChatReply,
  type MembershipOps,
  type ReplyInput,
} from '@holons/chat-ui';
import { memoryStore } from '@holons/chat-ui/testing';
import { GroupDirectory } from './groupDirectory.js';
import {
  WhatsAppUI,
  type IncomingMessage,
  type SocketLike,
} from './WhatsAppUI.js';

const BOT_PN = '393515758241';
const G = '120363000000000009@g.us';
const ADA = '111@lid';

function msg(text: string): IncomingMessage {
  return {
    key: { remoteJid: G, participant: ADA, id: Math.random().toString(36) },
    message: {
      extendedTextMessage: {
        text: `@${BOT_PN} ${text}`,
        contextInfo: { mentionedJid: [`${BOT_PN}@s.whatsapp.net`] },
      },
    },
  };
}

function setup(reply: (input: ReplyInput) => Promise<ChatReply>) {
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
  const sent: string[] = [];
  let upsert: (evt: unknown) => void = () => {};
  const sock: SocketLike = {
    user: { id: `${BOT_PN}:7@s.whatsapp.net`, lid: '900:7@lid' },
    async sendMessage(_jid, content) {
      if (content.text) sent.push(content.text);
      return { key: { id: 'out' } };
    },
    ev: {
      on: (e, l) => {
        if (e === 'messages.upsert') upsert = l;
      },
    },
  };
  const log = { debug() {}, info() {}, warn: vi.fn(), error: vi.fn() };
  const ui = new WhatsAppUI({
    admins: new Set(),
    requireMention: true,
    autoCreate: true,
    bindings: new HolosphereChatBindings(memoryStore(), 'whatsapp'),
    directory: new GroupDirectory(async () => ({
      id: G,
      subject: 'Solstice',
      participants: [{ id: ADA, admin: 'admin', notify: ADA }],
    })),
    histories: new GroupHistories(),
    membership: new MembershipSync(ops, id => `key-${id}`),
    agent: { reply: vi.fn(reply) },
    createHolon: vi.fn(async () => 'holon_x'),
    transcriber: null,
    download: vi.fn(async () => Buffer.alloc(0)),
    turnTimeoutMs: 50,
    log,
  } as never);
  ui.attach(sock);
  const deliver = (m: IncomingMessage) =>
    upsert({ type: 'notify', messages: [m] });
  return { sent, deliver, log };
}

describe('WhatsAppUI — a stuck turn does not hold the chat', () => {
  it('answers the next message after the time limit', async () => {
    let first = true;
    const t = setup(async input => {
      if (first) {
        first = false;
        return new Promise<ChatReply>(() => {}); // never settles
      }
      return { text: `ok: ${input.text}`, images: [] };
    });
    t.deliver(msg('hangs'));
    t.deliver(msg('second'));
    await vi.waitFor(() => expect(t.sent).toContain('ok: second'), {
      timeout: 2000,
    });
    expect(t.log.warn).toHaveBeenCalledWith(
      'A turn is taking too long; the chat moves on',
      { ms: 50 }
    );
  });
});
