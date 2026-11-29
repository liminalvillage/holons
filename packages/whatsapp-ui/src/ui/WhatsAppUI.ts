// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The WhatsApp surface: routes socket events to the sandbox.
 *
 * Groups — each bound to one holon (auto-founded on first contact, named
 * after the group, or linked explicitly by an admin). The bot speaks only
 * when addressed; only current participants can act; the agent's tools are
 * pinned to the group's holon; history is per group. Participant changes
 * resync the holon's membership.
 *
 * Direct messages — ignored unless from an operator (WHATSAPP_ADMINS), who
 * gets a minimal admin surface (which groups are bound to which holons).
 *
 * Pictures — a photo sent with (or replied to by) a request is hosted on
 * Blossom and handed to the agent; the agent's reply images (a record's
 * picture, a QR code) go out as WhatsApp image messages, resolved behind the
 * media-host guard in `@holons/chat-ui`; anything that cannot be sent
 * falls back to a link in the text.
 */
import {
  canLinkHolon,
  findParticipant,
  holonNameForChat,
  makeChatBinding,
  type ChatBinding,
  type ChatParticipant,
  type LinkRefusal,
} from '@holons/core/sandbox';
import {
  resolveReply,
  textReply,
  type ChatReply,
  type GroupHistories,
  type HostOutcome,
  type InboundPicture,
  type MediaFetchOptions,
  type ReplyInput,
  type Transcriber,
} from '@holons/chat-ui';
import { MAX_CHAT_IMAGE_BYTES } from '@holons/core/media';
import {
  idsOf,
  isGroupJid,
  parseJid,
  toChatParticipant,
  type RawParticipant,
} from '../transport/jid.js';
import {
  contextInfoOf,
  extractText,
  hasImage,
  imageSize,
  isVoiceNote,
  quotedImage,
  stripBotMentions,
  unwrap,
  type MessageLike,
} from '../transport/message.js';
import type { SandboxActor } from '../types.js';
import type { Log } from '../utils/logger.js';
import {
  isAddressedToBot,
  isDirectMessageAllowed,
  shouldRespondInGroup,
} from './gating.js';
import type { GroupDirectory, RawGroupMetadata } from './groupDirectory.js';
import { PROVIDER, type ChatBindingStore } from './holonBinding.js';
import type { MembershipSync } from './membership.js';

/** The slice of a Baileys `WAMessage` read here. */
export interface IncomingMessage {
  key: {
    remoteJid?: string | null;
    remoteJidAlt?: string | null;
    fromMe?: boolean | null;
    id?: string | null;
    participant?: string | null;
    participantAlt?: string | null;
  };
  message?: MessageLike | null;
  pushName?: string | null;
}

/** The slice of the Baileys socket the UI uses (mockable). */
export interface SocketLike {
  user?: { id: string; lid?: string } | undefined;
  sendMessage(
    jid: string,
    content: OutgoingContent,
    options?: { quoted?: unknown }
  ): Promise<unknown>;
  ev: { on(event: string, listener: (arg: any) => void): void };
}

/** What the UI sends: text, or an image with an optional caption. */
export type OutgoingContent =
  { text: string } | { image: Buffer; caption?: string; mimetype?: string };

/** A WhatsApp caption longer than this goes out as a separate text. */
export const MAX_CAPTION_CHARS = 1000;

export interface WhatsAppUIDeps {
  admins: ReadonlySet<string>;
  requireMention: boolean;
  autoCreate: boolean;
  bindings: ChatBindingStore;
  directory: GroupDirectory;
  histories: GroupHistories;
  membership: MembershipSync;
  agent: { reply(input: ReplyInput): Promise<ChatReply> };
  /** Found a holon for a group; returns its id. */
  createHolon(name: string): Promise<string>;
  transcriber: Transcriber | null;
  /** Download a voice note's or photo's bytes (Baileys `downloadMediaMessage`). */
  download?: (msg: IncomingMessage) => Promise<Buffer>;
  /** Host a received photo (Blossom via `@holons/chat-ui`); off when absent. */
  hostImage?: (bytes: Uint8Array) => Promise<HostOutcome>;
  /** Where reply pictures may be fetched from (MEDIA_SERVERS) and how. */
  media?: MediaFetchOptions;
  /** Phone number behind a LID, when the socket knows it. */
  phoneForLid?: (jid: string) => Promise<string | null>;
  log?: Log;
}

const HELP_GROUP =
  'I am the Holons assistant for this group. Mention me and ask in plain words — ' +
  '"add a task to fix the gate", "what is on the shopping list?", "who owes what?".\n' +
  "Commands: */holon* shows this group's holon · */link <holon id>* binds the group to an existing holon (group admin who is also an admin of that holon).";

const HELP_DM =
  'Holons bot admin. Commands: *groups* — groups and the holons they are bound to · *help*.';

const REFUSALS: Record<LinkRefusal, string> = {
  'not-chat-admin': 'Only a group admin can link this group to a holon.',
  'not-holon-admin':
    'You need to be an admin of that holon to link it here (your WhatsApp key is not seated as admin there). Ask a holon admin, or the bot operator.',
  'bad-holon-id': 'That does not look like a holon id.',
  'already-bound': 'This group is already bound to that holon.',
};

export class WhatsAppUI {
  private readonly queues = new Map<string, Promise<void>>();
  private readonly synced = new Set<string>();
  private readonly creating = new Map<string, Promise<ChatBinding | null>>();
  private sock: SocketLike | null = null;

  constructor(private readonly deps: WhatsAppUIDeps) {}

  /** Attach to a (new) socket. Safe to call after every reconnect. */
  attach(sock: SocketLike): void {
    this.sock = sock;
    sock.ev.on(
      'messages.upsert',
      (evt: { messages: IncomingMessage[]; type: string }) => {
        if (evt.type !== 'notify') return;
        for (const m of evt.messages) this.enqueue(m);
      }
    );
    sock.ev.on('groups.upsert', (groups: RawGroupMetadata[]) => {
      for (const g of groups) void this.onGroupJoined(g);
    });
    sock.ev.on('groups.update', (updates: Array<Partial<RawGroupMetadata>>) => {
      for (const u of updates) if (u.id) void this.deps.directory.refresh(u.id);
    });
    sock.ev.on(
      'group-participants.update',
      (evt: {
        id: string;
        participants: Array<RawParticipant | string>;
        action: string;
      }) => void this.onParticipants(evt)
    );
  }

  /** The bot's own comparable ids. */
  private botIds(): string[] {
    return idsOf(this.sock?.user?.id, this.sock?.user?.lid);
  }

  /** One queue per chat: replies (and history) stay in order. */
  private enqueue(msg: IncomingMessage): void {
    const chat = msg.key.remoteJid ?? '';
    const prev = this.queues.get(chat) ?? Promise.resolve();
    const next = prev
      .then(() => this.handleMessage(msg))
      .catch(err =>
        this.deps.log?.error('Message handling failed', { error: String(err) })
      );
    this.queues.set(chat, next);
    void next.finally(() => {
      if (this.queues.get(chat) === next) this.queues.delete(chat);
    });
  }

  async handleMessage(msg: IncomingMessage): Promise<void> {
    const jid = msg.key.remoteJid;
    if (!jid || msg.key.fromMe || !msg.message) return;
    if (jid === 'status@broadcast' || parseJid(jid)?.server === 'newsletter')
      return;
    if (isGroupJid(jid)) return this.handleGroupMessage(jid, msg);
    return this.handleDirectMessage(jid, msg);
  }

  // ── Groups ───────────────────────────────────────────────────────────

  private async handleGroupMessage(
    jid: string,
    msg: IncomingMessage
  ): Promise<void> {
    const ctx = contextInfoOf(msg.message);
    const addressed = isAddressedToBot(ctx, { ids: this.botIds() });
    if (
      !shouldRespondInGroup({
        addressed,
        requireMention: this.deps.requireMention,
        fromMe: false,
      })
    )
      return;

    let group = await this.deps.directory.get(jid);
    if (!group) return;
    const senderIds = idsOf(msg.key.participant, msg.key.participantAlt);
    let participant = findParticipant(group.participants, senderIds);
    if (!participant) {
      // Maybe they just joined: ask WhatsApp once before refusing.
      group = (await this.deps.directory.refresh(jid)) ?? group;
      participant = findParticipant(group.participants, senderIds);
    }
    if (!participant) {
      this.deps.log?.warn('Ignoring a message from someone not in the group');
      return;
    }

    const botUsers = this.botIds().map(id => id.replace(/@lid$/, ''));
    let text = stripBotMentions(extractText(msg.message), botUsers);
    const isOperator = isDirectMessageAllowed(senderIds, this.deps.admins);

    const command = /^[/!](\w+)\s*(.*)$/s.exec(text);
    if (command) {
      const handled = await this.groupCommand(
        jid,
        msg,
        group.subject,
        participant,
        isOperator,
        command[1].toLowerCase(),
        command[2].trim()
      );
      if (handled) return;
    }

    const binding = await this.ensureBinding(jid, group.subject);
    if (!binding) {
      await this.reply(
        jid,
        msg,
        'This group is not linked to a holon yet. A group admin can link one with */link <holon id>*.'
      );
      return;
    }
    this.syncOnce(binding, group.participants);

    if (!text && isVoiceNote(msg.message)) {
      const heard = await this.transcribe(msg);
      if (heard === null) {
        await this.reply(
          jid,
          msg,
          'I cannot listen to voice notes here yet — please write it as text.'
        );
        return;
      }
      text = heard;
    }
    const pictures = await this.inboundPictures(msg);
    if (!text && !pictures.length) return;

    const actor: SandboxActor = {
      id: this.deps.membership.memberKey(participant),
      name: participant.name ?? msg.pushName ?? undefined,
      isAdmin: Boolean(participant.admin),
    };
    const answer = await this.deps.agent.reply({
      chatId: jid,
      holonId: binding.holonId,
      holonName: binding.chatName,
      actor,
      text,
      ...(pictures.length ? { pictures } : {}),
    });
    await this.send(jid, msg, answer);
  }

  /** The photo sent with the message, or the one it replies to, hosted. */
  private async inboundPictures(
    msg: IncomingMessage
  ): Promise<InboundPicture[]> {
    const own = hasImage(msg.message) ? msg : null;
    const quoted = own ? null : quotedImage(msg.key, msg.message);
    const source = (own ?? quoted) as IncomingMessage | null;
    if (!source || !source.message) return [];
    if (!this.deps.download || !this.deps.hostImage)
      return [{ failed: 'pictures are not enabled on this bot' }];
    if (imageSize(source.message) > MAX_CHAT_IMAGE_BYTES)
      return [{ failed: 'the photo is too large' }];
    try {
      const bytes = await this.deps.download(source);
      const hosted = await this.deps.hostImage(new Uint8Array(bytes));
      if (hosted.ok) return [{ url: hosted.url }];
      this.deps.log?.warn('Could not host a received photo', {
        reason: hosted.reason,
      });
      return [
        {
          failed:
            hosted.reason === 'not-an-image' || hosted.reason === 'too-large'
              ? 'it is not a supported picture'
              : 'the picture server did not take it',
        },
      ];
    } catch (err) {
      this.deps.log?.warn('Could not download a received photo', {
        error: String(err),
      });
      return [{ failed: 'it could not be downloaded' }];
    }
  }

  /** Returns true when the text was a command (handled), false to fall through to the agent. */
  private async groupCommand(
    jid: string,
    msg: IncomingMessage,
    subject: string,
    participant: ChatParticipant,
    isOperator: boolean,
    name: string,
    arg: string
  ): Promise<boolean> {
    if (name === 'help' || name === 'start') {
      await this.reply(jid, msg, HELP_GROUP);
      return true;
    }
    if (name === 'holon') {
      const binding = await this.deps.bindings.get(jid);
      await this.reply(
        jid,
        msg,
        binding
          ? `This group is bound to holon *${binding.holonId}*${binding.mode === 'created' ? ' (founded for this group)' : ' (linked)'}.`
          : 'This group is not bound to a holon yet.'
      );
      return true;
    }
    if (name === 'link') {
      const current = await this.deps.bindings.get(jid);
      const decision = canLinkHolon({
        holonId: arg,
        actorIsChatAdmin: Boolean(participant.admin),
        actorHolonRole: arg
          ? await this.deps.membership.holonRole(arg, participant)
          : null,
        actorIsOperator: isOperator,
        current,
      });
      if (!decision.ok) {
        await this.reply(jid, msg, REFUSALS[decision.refused]);
        return true;
      }
      const binding = makeChatBinding({
        provider: PROVIDER,
        chatId: jid,
        holonId: arg,
        mode: 'linked',
        chatName: subject,
        boundBy: this.deps.membership.memberKey(participant),
      });
      await this.deps.bindings.set(binding);
      this.deps.histories.clear(jid);
      this.synced.delete(jid);
      this.deps.log?.info('Group linked to an existing holon', { holon: arg });
      await this.reply(
        jid,
        msg,
        `Linked: this group now works on holon *${arg}*.`
      );
      const group = await this.deps.directory.get(jid);
      if (group) this.syncOnce(binding, group.participants);
      return true;
    }
    return false;
  }

  /** The group's binding, founding a holon for it on first contact. */
  async ensureBinding(
    jid: string,
    subject: string
  ): Promise<ChatBinding | null> {
    const existing = await this.deps.bindings.get(jid);
    if (existing) return existing;
    if (!this.deps.autoCreate) return null;
    const pending = this.creating.get(jid);
    if (pending) return pending;
    const run = (async () => {
      const name = holonNameForChat(subject);
      const holonId = await this.deps.createHolon(name);
      const binding = makeChatBinding({
        provider: PROVIDER,
        chatId: jid,
        holonId,
        mode: 'created',
        chatName: name,
      });
      await this.deps.bindings.set(binding);
      this.deps.log?.info('Founded a holon for a new group', {
        holon: holonId,
      });
      return binding;
    })().finally(() => this.creating.delete(jid));
    this.creating.set(jid, run);
    return run;
  }

  private syncOnce(
    binding: ChatBinding,
    participants: ChatParticipant[]
  ): void {
    if (this.synced.has(binding.chatId)) return;
    this.synced.add(binding.chatId);
    void this.deps.membership.syncGroup(binding, participants).catch(err => {
      this.synced.delete(binding.chatId);
      this.deps.log?.warn('Membership sync failed', { error: String(err) });
    });
  }

  private async onGroupJoined(raw: RawGroupMetadata): Promise<void> {
    const group = this.deps.directory.store(raw);
    try {
      const binding = await this.ensureBinding(group.id, group.subject);
      if (binding) this.syncOnce(binding, group.participants);
    } catch (err) {
      this.deps.log?.warn('Could not set up a newly joined group', {
        error: String(err),
      });
    }
  }

  private async onParticipants(evt: {
    id: string;
    participants: Array<RawParticipant | string>;
    action: string;
  }): Promise<void> {
    const before = this.deps.directory.peekRaw(evt.id);
    const old = before ? this.deps.directory.store(before).participants : [];
    const touched: ChatParticipant[] = [];
    for (const p of evt.participants) {
      const raw: RawParticipant = typeof p === 'string' ? { id: p } : p;
      const cp = toChatParticipant(raw);
      if (!cp) continue;
      // Prefer what we knew (its canonical id is what the key derives from).
      touched.push(findParticipant(old, [cp.id, ...(cp.aliases ?? [])]) ?? cp);
    }
    const group = await this.deps.directory.refresh(evt.id);
    const binding = await this.deps.bindings.get(evt.id);
    if (!binding) return;
    const botIds = new Set(this.botIds());
    if (evt.action === 'remove') {
      if (
        touched.some(p =>
          [p.id, ...(p.aliases ?? [])].some(id => botIds.has(id))
        )
      ) {
        // The bot itself left: forget the group's state (the binding stays).
        this.deps.histories.clear(evt.id);
        this.deps.directory.forget(evt.id);
        this.synced.delete(evt.id);
        return;
      }
      await this.deps.membership
        .removeParticipants(binding, touched)
        .catch(err =>
          this.deps.log?.warn('Could not unseat leavers', {
            error: String(err),
          })
        );
      return;
    }
    if (group) {
      await this.deps.membership
        .syncGroup(binding, group.participants)
        .catch(err =>
          this.deps.log?.warn('Membership sync failed', { error: String(err) })
        );
    }
  }

  // ── Direct messages ──────────────────────────────────────────────────

  private async handleDirectMessage(
    jid: string,
    msg: IncomingMessage
  ): Promise<void> {
    const ids = idsOf(jid, msg.key.remoteJidAlt);
    if (!ids.some(id => !id.endsWith('@lid')) && this.deps.phoneForLid) {
      const pn = await this.deps.phoneForLid(jid).catch(() => null);
      ids.push(...idsOf(pn));
    }
    if (!isDirectMessageAllowed(ids, this.deps.admins)) return; // silently ignored
    const text = extractText(msg.message)
      .toLowerCase()
      .replace(/^[/!]/, '')
      .trim();
    if (text === 'groups' || text === 'holons' || text === 'list') {
      const bindings = await this.deps.bindings.list();
      const lines = bindings.map(
        b => `• ${b.chatName ?? 'Unnamed group'} → *${b.holonId}* (${b.mode})`
      );
      await this.reply(
        jid,
        msg,
        lines.length
          ? `Bound groups (${lines.length}):\n${lines.join('\n')}`
          : 'No groups are bound yet.'
      );
      return;
    }
    await this.reply(jid, msg, HELP_DM);
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private async transcribe(msg: IncomingMessage): Promise<string | null> {
    if (!this.deps.transcriber || !this.deps.download) return null;
    try {
      const audio = await this.deps.download(msg);
      const mime = unwrap(msg.message)?.audioMessage?.mimetype ?? 'audio/ogg';
      const text = (await this.deps.transcriber.transcribe(audio, mime)).trim();
      return text || null;
    } catch (err) {
      this.deps.log?.warn('Voice note transcription failed', {
        error: String(err),
      });
      return null;
    }
  }

  private async reply(
    jid: string,
    quoted: IncomingMessage,
    text: string
  ): Promise<void> {
    await this.send(jid, quoted, textReply(text));
  }

  /**
   * Send an agent reply. One picture with a short text goes out as one
   * captioned image; otherwise the text first, then each picture. A picture
   * that fails to send leaves the text standing (its link was already added
   * when it could not be fetched).
   */
  private async send(
    jid: string,
    quoted: IncomingMessage,
    reply: ChatReply
  ): Promise<void> {
    if (!this.sock) return;
    const sock = this.sock;
    const { text: rawText, images } = reply.images.length
      ? await resolveReply(reply, {
          ...this.deps.media,
          onFailure: reason =>
            this.deps.log?.warn('Reply picture not sent', { reason }),
        })
      : { text: reply.text, images: [] };
    const text = rawText.trim();
    const image = (i: (typeof images)[number], caption?: string) =>
      sock.sendMessage(
        jid,
        {
          image: Buffer.from(i.bytes),
          mimetype: i.type,
          ...(caption ? { caption } : {}),
        },
        { quoted }
      );
    if (images.length === 1 && text.length <= MAX_CAPTION_CHARS) {
      try {
        await image(images[0], text || images[0].caption);
        return;
      } catch (err) {
        this.deps.log?.warn('Sending a picture failed', { error: String(err) });
        if (text) await sock.sendMessage(jid, { text }, { quoted });
        return;
      }
    }
    if (text) await sock.sendMessage(jid, { text }, { quoted });
    for (const i of images) {
      try {
        await image(i, i.caption);
      } catch (err) {
        this.deps.log?.warn('Sending a picture failed', { error: String(err) });
      }
    }
  }
}
