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
 * Direct messages — `/linkcode` from anyone (a personal link code, or
 * redeeming one: this account joins its Telegram person); everything else
 * is ignored unless from an operator (WHATSAPP_ADMINS), who gets a minimal
 * admin surface (which groups are bound to which holons).
 *
 * Pictures — a photo sent with (or replied to by) a request is hosted on
 * Blossom and handed to the agent; the agent's reply images (a record's
 * picture, a QR code) go out as WhatsApp image messages, resolved behind the
 * media-host guard in `@holons/chat-ui`; anything that cannot be sent
 * falls back to a link in the text.
 */
import {
  findParticipant,
  type AutoFoundPolicy,
  type ChatParticipant,
  type LinkCodeDB,
} from '@holons/core/sandbox';
import {
  ChatSandbox,
  isDirectMessageAllowed,
  isDirectCommand,
  isOperatorCommand,
  isLoginCommand,
  resolveReply,
  shouldRespondInGroup,
  textReply,
  receivedPicture,
  type ChatAgent,
  type ChatBindingStore,
  type ChatReply,
  type GroupHistories,
  type HostOutcome,
  type InboundAudio,
  type InboundDocument,
  type InboundPicture,
  type KnownChat,
  type MediaFetchOptions,
  type MembershipSync,
  type QuotedContext,
  type PremiumGate,
  type Transcriber,
  type AddressJudge,
  type HeardInChat,
  type React,
} from '@holons/chat-ui';
import {
  MAX_CHAT_DOCUMENT_BYTES,
  MAX_CHAT_IMAGE_BYTES,
} from '@holons/core/media';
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
  documentInfo,
  hasDocument,
  hasImage,
  imageSize,
  isVoiceNote,
  quotedAudio,
  quotedDocument,
  quotedImage,
  quotedInfo,
  stripBotMentions,
  unwrap,
  type MessageLike,
} from '../transport/message.js';
import type { Log } from '../utils/logger.js';
import { isAddressedToBot } from './gating.js';
import type { GroupDirectory, RawGroupMetadata } from './groupDirectory.js';

/** Transport id in binding records (`__whatsapp__/chatBindings`). */
export const PROVIDER = 'whatsapp';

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
  /** Baileys marks a message it could not decrypt with stub type 2 (CIPHERTEXT). */
  messageStubType?: number | null;
  messageStubParameters?: string[] | null;
}

/** `proto.WebMessageInfo.StubType.CIPHERTEXT`: arrived, not decryptable. */
const CIPHERTEXT_STUB = 2;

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

/**
 * What the UI sends: text, an image with an optional caption, or its
 * reaction on a message (an empty text takes the reaction off).
 */
export type OutgoingContent =
  | { text: string }
  | { image: Buffer; caption?: string; mimetype?: string }
  | { react: { text: string; key: unknown } };

/** How many sent task cards are remembered for replies to them. */
export const CARD_MEMORY = 500;

/** A WhatsApp caption longer than this goes out as a separate text. */
export const MAX_CAPTION_CHARS = 1000;

export interface WhatsAppUIDeps {
  admins: ReadonlySet<string>;
  requireMention: boolean;
  /** Legacy switch for `autoFound: { enabled }`. */
  autoCreate?: boolean;
  /** Automatic founding policy (default: off). */
  autoFound?: AutoFoundPolicy;
  /** Link codes (groups and people): the shared store and the secret their hash is keyed with. */
  linkCodes?: LinkCodeDB;
  linkSecret?: string | null;
  /** Seals `login <code>` confirmations (sign in with this app on the web). */
  loginSealKey?: Uint8Array | null;
  /** Names and photos of people who sign in are published. */
  publishesProfiles?: boolean;
  linkCodeTtlMs?: number;
  /** The Telegram bot's username, named in personal link-code instructions. */
  telegramBot?: string | null;
  /** Max roster age before a write; older rosters are re-read (default 60 s). */
  memberRecheckMs?: number;
  /** How long a turn may hold its chat's queue (default 3 min; 0 = no limit). */
  turnTimeoutMs?: number;
  /** Every group the bot is in (Baileys `groupFetchAllParticipating`). */
  listGroups?: () => Promise<RawGroupMetadata[]>;
  bindings: ChatBindingStore;
  /** Private chats → personal holons; absent = private chats take commands only. */
  personal?: ChatBindingStore;
  directory: GroupDirectory;
  histories: GroupHistories;
  membership: MembershipSync;
  /** Plain-language turns, and typed tool commands (/task …) without the model. */
  agent: ChatAgent;
  /** AI premium (AI_PREMIUM); absent = every bound group gets the agent. */
  premium?: PremiumGate;
  /** A loaded extension that listens to group chats (`ToolSource.observe`). */
  observe?: (heard: HeardInChat) => void;
  /** The names the assistant answers to in plain text (`assistantNames`). */
  names?: readonly string[];
  /** Decides whether a plain message naming or following the assistant is for it. */
  judge?: AddressJudge | null;
  /**
   * Mark a message (👀, ✅) instead of answering "noted" or "done" in words
   * (CHAT_REACTIONS, default true).
   */
  reactions?: boolean;
  /** Found a holon for a group; returns its id. */
  createHolon(name: string): Promise<string>;
  transcriber: Transcriber | null;
  /** Download a voice note's or photo's bytes (Baileys `downloadMediaMessage`). */
  download?: (msg: IncomingMessage) => Promise<Buffer>;
  /** Host a received photo (Blossom via `@holons/chat-ui`); off when absent. */
  hostImage?: (bytes: Uint8Array) => Promise<HostOutcome>;
  /** Host a PDF a member sent (absent = documents are not taken). */
  hostDocument?: (bytes: Uint8Array) => Promise<HostOutcome>;
  /** Host a received voice note, so a task can link the recording. */
  hostAudio?: (bytes: Uint8Array) => Promise<HostOutcome>;
  /** Where reply pictures may be fetched from (MEDIA_SERVERS) and how. */
  media?: MediaFetchOptions;
  /** Phone number behind a LID, when the socket knows it. */
  phoneForLid?: (jid: string) => Promise<string | null>;
  /** The LID behind a phone-number jid, when the socket knows it. */
  lidForPhone?: (jid: string) => Promise<string | null>;
  log?: Log;
}

export class WhatsAppUI {
  private readonly queues = new Map<string, Promise<void>>();
  /** Sent card message id → the task it shows (most recent CARD_MEMORY). */
  private readonly cards = new Map<string, string>();
  private readonly sandbox: ChatSandbox;
  private sock: SocketLike | null = null;

  constructor(private readonly deps: WhatsAppUIDeps) {
    this.sandbox = new ChatSandbox({
      provider: PROVIDER,
      surface: 'WhatsApp',
      bold: t => `*${t}*`,
      ...(deps.autoFound
        ? { autoFound: deps.autoFound }
        : { autoCreate: deps.autoCreate ?? false }),
      ...(deps.linkCodes ? { linkCodes: deps.linkCodes } : {}),
      linkSecret: deps.linkSecret ?? null,
      loginSealKey: deps.loginSealKey ?? null,
      publishesProfiles: deps.publishesProfiles ?? false,
      ...(deps.linkCodeTtlMs ? { linkCodeTtlMs: deps.linkCodeTtlMs } : {}),
      telegramBot: deps.telegramBot ?? null,
      sendPrivate: (p, text) => this.sendPrivate(p, text),
      listChats: () => this.listChats(),
      bindings: deps.bindings,
      ...(deps.personal ? { personal: deps.personal } : {}),
      histories: deps.histories,
      membership: deps.membership,
      agent: deps.agent,
      ...(deps.premium ? { premium: deps.premium } : {}),
      ...(deps.observe ? { observe: deps.observe } : {}),
      ...(deps.names ? { names: deps.names } : {}),
      ...(deps.judge ? { judge: deps.judge } : {}),
      marks: deps.reactions ?? true,
      createHolon: deps.createHolon,
      log: deps.log,
    });
  }

  /** The bot's reaction on a message; null takes it off. */
  private reactOn(jid: string, msg: IncomingMessage): React {
    return async emoji => {
      if (!this.sock) throw new Error('not connected');
      await this.sock.sendMessage(jid, {
        react: { text: emoji ?? '', key: msg.key },
      });
    };
  }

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
      .then(() => this.withinTurnLimit(this.handleMessage(msg)))
      .catch(err =>
        this.deps.log?.error('Message handling failed', { error: String(err) })
      );
    this.queues.set(chat, next);
    void next.finally(() => {
      if (this.queues.get(chat) === next) this.queues.delete(chat);
    });
  }

  /**
   * A turn that never settles (a hung download, relay read or model call)
   * must not hold its chat's queue forever: after `turnTimeoutMs` the queue
   * moves on. The turn itself is not cancelled — if it finishes later its
   * reply is still sent.
   */
  private withinTurnLimit(turn: Promise<void>): Promise<void> {
    const ms = this.deps.turnTimeoutMs ?? 180_000;
    if (!(ms > 0)) return turn;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>(resolve => {
      timer = setTimeout(() => {
        this.deps.log?.warn('A turn is taking too long; the chat moves on', {
          ms,
        });
        resolve();
      }, ms);
    });
    return Promise.race([turn, limit]).finally(() => clearTimeout(timer));
  }

  async handleMessage(msg: IncomingMessage): Promise<void> {
    const jid = msg.key.remoteJid;
    if (!jid || msg.key.fromMe) return;
    if (!msg.message) {
      // Baileys answers with a retry receipt and drops it without a word;
      // a run of these is the bot "not replying" while it looks connected.
      if (msg.messageStubType === CIPHERTEXT_STUB)
        this.deps.log?.warn('Could not decrypt a message', {
          group: isGroupJid(jid),
          reason: msg.messageStubParameters?.[0] ?? 'unknown',
        });
      return;
    }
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
    const botIds = this.botIds();
    const addressed = await this.sandbox.addressed(
      jid,
      idsOf(msg.key.participant, msg.key.participantAlt),
      extractText(msg.message),
      isAddressedToBot(ctx, { ids: botIds }),
      msg.pushName ?? undefined
    );
    if (
      !shouldRespondInGroup({
        addressed,
        requireMention: this.deps.requireMention,
        fromMe: false,
      })
    ) {
      // Kept briefly (memory only) so a later mention can point at it.
      this.sandbox.overhear(
        jid,
        extractText(msg.message),
        msg.pushName ?? undefined
      );
      // A mention that names no id of ours is the usual way a bot goes
      // quiet (its LID unknown after a reconnect): say so, without content.
      if (ctx?.mentionedJid?.length)
        this.deps.log?.info('Group mention not addressed to the bot', {
          mentions: ctx.mentionedJid.length,
          botIds: botIds.length,
          botLid: Boolean(this.sock?.user?.lid),
        });
      return;
    }

    let group = await this.deps.directory.get(jid);
    if (!group) {
      this.deps.log?.warn('Ignoring a message from a group I cannot read');
      return;
    }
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
    const text = stripBotMentions(extractText(msg.message), botUsers);
    // Names and photos are re-checked about daily; never waits.
    this.deps.membership.refreshProfiles?.(jid, group.participants);
    const quoted = this.quotedContext(msg, group.participants);
    const hasAudio =
      isVoiceNote(msg.message) || Boolean(quotedAudio(msg.key, msg.message));
    const reply = await this.sandbox.handleGroupMessage({
      chatId: jid,
      chatName: group.subject,
      participants: group.participants,
      participant,
      senderName: msg.pushName ?? undefined,
      isOperator: isDirectMessageAllowed(senderIds, this.deps.admins),
      text,
      stillMember: () => this.stillMember(jid, senderIds),
      ...(quoted ? { quoted } : {}),
      ...(hasAudio ? { audio: () => this.inboundAudio(msg) } : {}),
      pictures: () => this.inboundPictures(msg),
      documents: () => this.inboundDocuments(msg),
      react: this.reactOn(jid, msg),
    });
    this.deps.log?.info('Group turn', { replied: Boolean(reply) });
    if (reply) await this.send(jid, msg, reply);
  }

  /**
   * Whether the sender is still in the group, from a roster at most
   * `memberRecheckMs` old (re-read from WhatsApp otherwise).
   */
  private async stillMember(
    jid: string,
    senderIds: string[]
  ): Promise<boolean> {
    const group = await this.deps.directory.fresh(
      jid,
      this.deps.memberRecheckMs ?? 60_000
    );
    return Boolean(group && findParticipant(group.participants, senderIds));
  }

  /** A private message to a participant (a link code). */
  private async sendPrivate(
    p: ChatParticipant,
    text: string
  ): Promise<boolean> {
    if (!this.sock) return false;
    const jid = p.id.endsWith('@lid')
      ? p.id
      : /^\d+$/.test(p.id)
        ? `${p.id}@s.whatsapp.net`
        : null;
    if (!jid) return false;
    try {
      await this.sock.sendMessage(jid, { text });
      return true;
    } catch (err) {
      this.deps.log?.warn('Could not send a private message', {
        error: String(err),
      });
      return false;
    }
  }

  /** The groups the bot is in, for the operator surface. */
  private async listChats(): Promise<KnownChat[]> {
    if (!this.deps.listGroups) return [];
    const raw = await this.deps.listGroups();
    const enriched = await Promise.all(
      raw.map(g => this.deps.directory.withLids(g))
    );
    return enriched.map(g => {
      const info = this.deps.directory.store(g);
      return {
        chatId: info.id,
        chatName: info.subject,
        participants: info.participants,
      };
    });
  }

  /** The PDF sent with the message, or the one it replies to, hosted. */
  private async inboundDocuments(
    msg: IncomingMessage
  ): Promise<InboundDocument[]> {
    const own = hasDocument(msg.message) ? msg : null;
    const source = (own ??
      quotedDocument(msg.key, msg.message)) as IncomingMessage | null;
    if (!source || !source.message) return [];
    if (!this.deps.download || !this.deps.hostDocument)
      return [{ failed: 'documents are not enabled on this bot' }];
    const { name, size } = documentInfo(source.message);
    if (size > MAX_CHAT_DOCUMENT_BYTES)
      return [{ failed: 'the document is too large' }];
    try {
      const bytes = await this.deps.download(source);
      const hosted = await this.deps.hostDocument(new Uint8Array(bytes));
      if (hosted.ok) return [{ url: hosted.url, ...(name ? { name } : {}) }];
      this.deps.log?.warn('Could not host a received document', {
        reason: hosted.reason,
      });
      return [
        {
          failed:
            hosted.reason === 'not-a-document'
              ? 'only PDF documents can be kept'
              : hosted.reason === 'too-large'
                ? 'the document is too large'
                : 'the media server did not take it',
        },
      ];
    } catch (err) {
      this.deps.log?.warn('Could not download a received document', {
        error: String(err),
      });
      return [{ failed: 'it could not be downloaded' }];
    }
  }

  /** The photo sent with the message, or the one it replies to, hosted. */
  private async inboundPictures(
    msg: IncomingMessage
  ): Promise<InboundPicture[]> {
    const own = hasImage(msg.message) ? msg : null;
    // The bot's own images (its task cards, boards) are not photos to keep.
    const q = quotedInfo(msg.message);
    const fromBot = Boolean(
      q && (this.isBot(q.participant) || (q.id && this.cards.has(q.id)))
    );
    const quoted = own || fromBot ? null : quotedImage(msg.key, msg.message);
    const source = (own ?? quoted) as IncomingMessage | null;
    if (!source || !source.message) return [];
    if (!this.deps.download)
      return [{ failed: 'pictures are not enabled on this bot' }];
    if (imageSize(source.message) > MAX_CHAT_IMAGE_BYTES)
      return [{ failed: 'the photo is too large' }];
    try {
      const bytes = new Uint8Array(await this.deps.download(source));
      const hosted = this.deps.hostImage
        ? await this.deps.hostImage(bytes)
        : null;
      if (hosted && !hosted.ok)
        this.deps.log?.warn('Could not host a received photo', {
          reason: hosted.reason,
        });
      // Hosted to keep, and shown to the agent to read (a card, a bill) —
      // read also when it could not be hosted.
      return [receivedPicture(bytes, hosted)];
    } catch (err) {
      this.deps.log?.warn('Could not download a received photo', {
        error: String(err),
      });
      return [{ failed: 'it could not be downloaded' }];
    }
  }

  /**
   * Post into a group unprompted (reminders, tasks starting, join requests:
   * `ProactiveRunner`). Only into a group the bot is in right now; the same
   * sending path as a reply (text + pictures), quoting nothing. A text-only
   * post about a task is remembered like a card, so a reply to it ("done")
   * is about that task. False when nothing could be sent.
   */
  async sendToGroup(jid: string, reply: ChatReply): Promise<boolean> {
    const sock = this.sock;
    if (!sock || !isGroupJid(jid)) return false;
    try {
      const group = await this.deps.directory.get(jid);
      if (!group || !findParticipant(group.participants, this.botIds()))
        return false;
      if (reply.cardOf && !reply.images.length) {
        const text = reply.text.trim();
        if (!text) return false;
        this.rememberCard(await sock.sendMessage(jid, { text }), reply.cardOf);
        return true;
      }
      await this.send(jid, undefined, reply);
      return true;
    } catch (err) {
      this.deps.log?.warn('Could not post into a group', {
        error: String(err),
      });
      return false;
    }
  }

  /** The group's binding, founding a holon for it on first contact. */
  ensureBinding(jid: string, subject: string) {
    return this.sandbox.ensureBinding(jid, subject);
  }

  private async onGroupJoined(raw: RawGroupMetadata): Promise<void> {
    const group = this.deps.directory.store(
      await this.deps.directory.withLids(raw)
    );
    await this.sandbox.groupJoined(group.id, group.subject, group.participants);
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
    const botIds = new Set(this.botIds());
    if (evt.action === 'remove') {
      if (
        touched.some(p =>
          [p.id, ...(p.aliases ?? [])].some(id => botIds.has(id))
        )
      ) {
        // The bot itself left: forget the group's state (the binding stays).
        this.sandbox.forgetChat(evt.id);
        this.deps.directory.forget(evt.id);
        return;
      }
      await this.sandbox.participantsLeft(evt.id, touched);
      return;
    }
    if (group) await this.sandbox.resync(evt.id, group.participants);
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
    const text = extractText(msg.message);
    const operator = isDirectMessageAllowed(ids, this.deps.admins);
    if (operator && isOperatorCommand(text) && !isDirectCommand(text)) {
      await this.reply(jid, msg, await this.sandbox.operatorMessage(text));
      return;
    }
    // The sender as a participant: the LID, as in groups, so the key (and the
    // personal holon) is the one their groups see. A chat that shows only a
    // phone number is mapped to its LID; without one nothing is keyed.
    let lid = ids.find(id => id.endsWith('@lid'));
    if (!lid && this.deps.lidForPhone) {
      const found = await this.deps.lidForPhone(jid).catch(() => null);
      lid = idsOf(found).find(id => id.endsWith('@lid'));
    }
    if (
      isDirectCommand(text) ||
      (!!lid && this.sandbox.isLoginAnswer({ id: lid }, text))
    ) {
      // What anyone may send privately (/linkcode, login <code>, and the
      // YES or NO the bot asked for after it).
      if (!lid) {
        await this.reply(
          jid,
          msg,
          isLoginCommand(text)
            ? 'WhatsApp has not told me which account this chat belongs to yet, so I cannot sign you in from it. Try again in a little while.'
            : 'I cannot tell which account this is yet. Send /linkcode me in a group we share instead, and I will message you the code.'
        );
        return;
      }
      const out = await this.sandbox.directMessage({
        participant: { id: lid },
        text,
      });
      if (out) await this.reply(jid, msg, out);
      return;
    }
    if (!this.deps.personal) {
      // This bot keeps no personal holons: the operator console, as before;
      // anyone else is ignored.
      if (operator)
        await this.reply(jid, msg, await this.sandbox.operatorMessage(text));
      return;
    }
    // Anything else in private: the assistant, always, on their personal holon.
    if (!lid) {
      await this.reply(
        jid,
        msg,
        'WhatsApp has not told me which account this chat belongs to yet. Try again in a little while.'
      );
      return;
    }
    const hasAudio =
      isVoiceNote(msg.message) || Boolean(quotedAudio(msg.key, msg.message));
    const quoted = this.quotedContext(msg, []);
    const reply = await this.sandbox.privateMessage({
      participant: {
        id: lid,
        ...(msg.pushName ? { name: msg.pushName } : {}),
      },
      ...(msg.pushName ? { senderName: msg.pushName } : {}),
      text,
      ...(quoted ? { quoted } : {}),
      ...(hasAudio ? { audio: () => this.inboundAudio(msg) } : {}),
      pictures: () => this.inboundPictures(msg),
      documents: () => this.inboundDocuments(msg),
      react: this.reactOn(jid, msg),
    });
    this.deps.log?.info('Private turn', { replied: Boolean(reply) });
    if (reply) await this.send(jid, msg, reply);
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  /** Whether a WhatsApp id is this bot (any of its jids). */
  private isBot(id: string | null | undefined): boolean {
    if (!id) return false;
    const mine = new Set(this.botIds());
    return idsOf(id).some(i => mine.has(i));
  }

  /** What the message replies to: a task card, or someone's text. */
  private quotedContext(
    msg: IncomingMessage,
    participants: ChatParticipant[]
  ): QuotedContext | null {
    const q = quotedInfo(msg.message);
    if (!q) return null;
    const taskId = q.id ? this.cards.get(q.id) : undefined;
    if (taskId) return { taskId };
    if (!q.text) return null;
    if (this.isBot(q.participant)) return { text: q.text, fromBot: true };
    const author = q.participant
      ? findParticipant(participants, idsOf(q.participant))
      : null;
    return { text: q.text, ...(author?.name ? { from: author.name } : {}) };
  }

  /** The voice note sent, and the one replied to: transcribed and hosted. */
  private async inboundAudio(msg: IncomingMessage): Promise<InboundAudio[]> {
    const out: InboundAudio[] = [];
    if (isVoiceNote(msg.message)) out.push(await this.hear(msg, false));
    const quoted = quotedAudio(msg.key, msg.message) as IncomingMessage | null;
    if (quoted) out.push(await this.hear(quoted, true));
    return out;
  }

  private async hear(
    msg: IncomingMessage,
    quoted: boolean
  ): Promise<InboundAudio> {
    if (!this.deps.transcriber || !this.deps.download)
      return { failed: 'voice notes are not enabled on this bot', quoted };
    let bytes: Buffer;
    try {
      bytes = await this.deps.download(msg);
    } catch (err) {
      this.deps.log?.warn('Could not download a voice note', {
        error: String(err),
      });
      return { failed: 'it could not be downloaded', quoted };
    }
    const mime = unwrap(msg.message)?.audioMessage?.mimetype ?? 'audio/ogg';
    const [heard, hosted] = await Promise.all([
      this.deps.transcriber
        .transcribe(bytes, mime)
        .then(t => t.trim())
        .catch(err => {
          this.deps.log?.warn('Voice note transcription failed', {
            error: String(err),
          });
          return '';
        }),
      this.deps.hostAudio
        ? this.deps
            .hostAudio(new Uint8Array(bytes))
            .catch(err => ({ ok: false, reason: String(err) }) as HostOutcome)
        : Promise.resolve(null),
    ]);
    if (hosted && !hosted.ok)
      this.deps.log?.warn('Could not host a voice note', {
        reason: hosted.reason,
      });
    if (!heard) return { failed: 'nothing could be made out of it', quoted };
    return {
      transcript: heard,
      ...(hosted?.ok ? { url: hosted.url } : {}),
      quoted,
    };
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
    quoted: IncomingMessage | undefined,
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
    const image = async (i: (typeof images)[number], caption?: string) => {
      const sent = await sock.sendMessage(
        jid,
        {
          image: Buffer.from(i.bytes),
          mimetype: i.type,
          ...(caption ? { caption } : {}),
        },
        { quoted }
      );
      // The card is the reply's first image: remember which task it shows.
      if (reply.cardOf && i === images[0])
        this.rememberCard(sent, reply.cardOf);
      return sent;
    };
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

  private rememberCard(sent: unknown, taskId: string): void {
    const id = (sent as { key?: { id?: string | null } } | null)?.key?.id;
    if (!id) return;
    this.cards.set(id, taskId);
    while (this.cards.size > CARD_MEMORY)
      this.cards.delete(this.cards.keys().next().value as string);
  }
}
