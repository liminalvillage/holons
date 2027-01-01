// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The Signal surface: routes received messages to the group sandbox.
 *
 * Groups — each bound to one holon (auto-founded on first contact, named
 * after the group, or linked explicitly by an admin). The bot speaks only
 * when addressed (@mention or a reply to it); only current members can act;
 * the agent's tools are pinned to the group's holon; history is per group.
 * Membership is re-read on group updates and on a timer, leavers unseated.
 *
 * Direct messages — `/linkcode` from anyone (a personal link code, or
 * redeeming one); everything else is ignored unless from an operator
 * (SIGNAL_ADMINS, numbers or ACIs), who gets the admin surface.
 *
 * Pictures and voice notes — attachments are downloaded from the REST API:
 * photos hosted on Blossom for the agent, voice notes transcribed; reply
 * pictures go out as attachments on the same message, behind the media
 * guard (`@holons/chat-ui`).
 */
import {
  findParticipant,
  shouldAcceptInvite,
  type AutoFoundPolicy,
  type ChatParticipant,
  type InviteMode,
  type LinkCodeDB,
} from '@holons/core/sandbox';
import {
  MAX_CHAT_DOCUMENT_BYTES,
  MAX_CHAT_IMAGE_BYTES,
} from '@holons/core/media';
import {
  ChatSandbox,
  MAX_REPLY_IMAGES,
  isDirectMessageAllowed,
  isDirectCommand,
  isOperatorCommand,
  leavers,
  resolveReply,
  shouldRespondInGroup,
  textReply,
  receivedPicture,
  type ChatAgent,
  type ChatBindingStore,
  type ChatReply,
  type GroupHistories,
  type HostOutcome,
  type InboundDocument,
  type InboundPicture,
  type KnownChat,
  type Log,
  type MediaFetchOptions,
  type MembershipSync,
  type PremiumGate,
  type Transcriber,
  type AddressJudge,
  type HeardInChat,
  type React,
} from '@holons/chat-ui';
import {
  isAddressedToBot,
  isAudio,
  isImage,
  isPdf,
  parseReceive,
  phoneDigits,
  textWithoutBotMentions,
  type Attachment,
  type BotIdentity,
  type SignalMessage,
} from '../transport/envelope.js';
import { RecentAttachments } from './recentAttachments.js';
import { attachmentDataUri, type SignalApi } from '../transport/rest.js';
import type { SignalGroup, SignalGroupDirectory } from './groupDirectory.js';

/** Transport id in binding records (`__signal__/chatBindings`). */
export const PROVIDER = 'signal';

export interface SignalUIDeps {
  /** The bot's account number (SIGNAL_NUMBER), E.164. */
  number: string;
  /** The bot's ACI when configured (else learned from the group list). */
  botAci?: string | null;
  /** Operators: phone digits and/or ACIs. */
  admins: ReadonlySet<string>;
  requireMention: boolean;
  /** Legacy switch for `autoFound: { enabled }`. */
  autoCreate?: boolean;
  /** Automatic founding policy (default: off). */
  autoFound?: AutoFoundPolicy;
  /**
   * Which invitations to accept: 'admins' (default: invited by an operator,
   * or an operator admins the group), 'all', 'off'. true/false = all/off.
   */
  autoJoin?: InviteMode | boolean;
  /** Link codes (groups and people): the shared store and the secret their hash is keyed with. */
  linkCodes?: LinkCodeDB;
  /** The Telegram bot's username, named in personal link-code instructions. */
  telegramBot?: string | null;
  linkSecret?: string | null;
  /** Seals `login <code>` confirmations (sign in with this app on the web). */
  loginSealKey?: Uint8Array | null;
  /** Names and photos of people who sign in are published. */
  publishesProfiles?: boolean;
  linkCodeTtlMs?: number;
  /** Max roster age before a write; older rosters are re-read (default 60 s). */
  memberRecheckMs?: number;
  /** How long photos can be used by replying to them (default 30 min). */
  attachmentCacheMs?: number;
  api: SignalApi;
  directory: SignalGroupDirectory;
  bindings: ChatBindingStore;
  /** Private chats → personal holons; absent = private chats take commands only. */
  personal?: ChatBindingStore;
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
  createHolon(name: string): Promise<string>;
  transcriber: Transcriber | null;
  /** Host a received photo (Blossom); off when absent. */
  hostImage?: (bytes: Uint8Array) => Promise<HostOutcome>;
  /** Host a PDF a member sent (absent = documents are not taken). */
  hostDocument?: (bytes: Uint8Array) => Promise<HostOutcome>;
  media?: MediaFetchOptions;
  log?: Log;
}

export class SignalUI {
  private readonly queues = new Map<string, Promise<void>>();
  private readonly sandbox: ChatSandbox;
  /** Last seen roster per group, to spot joins and leaves. */
  private readonly known = new Map<string, ChatParticipant[]>();
  private readonly joining = new Set<string>();
  /** Who invited the bot into a group it has not joined (from the UPDATE message). */
  private readonly invitedBy = new Map<string, string[]>();
  private readonly recent: RecentAttachments;
  private readonly inviteMode: InviteMode;
  private botAci: string | null;
  private readonly botNumber: string | null;

  constructor(private readonly deps: SignalUIDeps) {
    this.botAci = deps.botAci ?? null;
    this.botNumber = phoneDigits(deps.number);
    this.recent = new RecentAttachments(deps.attachmentCacheMs ?? 30 * 60_000);
    this.inviteMode =
      deps.autoJoin === true
        ? 'all'
        : deps.autoJoin === false
          ? 'off'
          : (deps.autoJoin ?? 'admins');
    this.sandbox = new ChatSandbox({
      provider: PROVIDER,
      surface: 'Signal',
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
      listChats: async () => this.listChats(),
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

  private bot(): BotIdentity {
    return { uuid: this.botAci, number: this.botNumber };
  }

  /** Read the groups once and set every bound group up. */
  async start(): Promise<void> {
    await this.syncGroups(true);
  }

  /** One receive-websocket frame. */
  onFrame(frame: unknown): void {
    const msg = parseReceive(frame);
    if (!msg) return;
    this.enqueue(msg);
  }

  /** One queue per chat: replies (and history) stay in order. */
  private enqueue(msg: SignalMessage): void {
    const chat = msg.groupId ?? `dm:${msg.sourceUuid}`;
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

  async handleMessage(msg: SignalMessage): Promise<void> {
    if (this.botAci && msg.sourceUuid === this.botAci) return;
    this.deps.directory.learnName(msg.sourceUuid, msg.sourceName);
    if (msg.groupId) return this.handleGroupMessage(msg.groupId, msg);
    return this.handleDirectMessage(msg);
  }

  // ── Groups ───────────────────────────────────────────────────────────

  private async handleGroupMessage(
    groupId: string,
    msg: SignalMessage
  ): Promise<void> {
    if (msg.groupUpdate) {
      // An update from a group we have not joined is (normally) the
      // invitation: remember who sent it, for the invitation policy.
      if (!this.deps.directory.peek(groupId)?.joined) {
        const ids = [msg.sourceUuid];
        const d = phoneDigits(msg.sourceNumber);
        if (d) ids.push(d);
        this.invitedBy.set(groupId, ids);
      }
      await this.syncGroups(true);
      if (!msg.text && !msg.attachments.length) return;
    }
    // Remember photos and PDFs (ids only) so a later reply to them can use them.
    const photos = msg.attachments.filter(a => isImage(a) || isPdf(a));
    if (photos.length)
      this.recent.remember(groupId, msg.sourceUuid, msg.timestamp, photos);
    const addressed = await this.sandbox.addressed(
      groupId,
      [msg.sourceUuid],
      msg.text,
      isAddressedToBot(msg, this.bot()),
      msg.sourceName || undefined
    );
    if (
      !shouldRespondInGroup({
        addressed,
        requireMention: this.deps.requireMention,
        fromMe: false,
      })
    ) {
      // Kept briefly (memory only) so a later mention can point at it.
      if (msg.text)
        this.sandbox.overhear(groupId, msg.text, msg.sourceName || undefined);
      return;
    }

    let group = await this.deps.directory.get(groupId);
    let participant = group
      ? findParticipant(group.participants, [msg.sourceUuid])
      : null;
    if (!participant) {
      // Maybe they (or we) just joined: read the groups once more.
      await this.deps.directory.refresh(true);
      group = this.deps.directory.peek(groupId);
      participant = group
        ? findParticipant(group.participants, [msg.sourceUuid])
        : null;
    }
    if (!group || !participant) {
      this.deps.log?.warn('Ignoring a message from someone not in the group');
      return;
    }

    const text = textWithoutBotMentions(msg, this.bot(), u =>
      this.deps.directory.nameOf(u)
    );
    const audio = msg.attachments.find(isAudio);
    const reply = await this.sandbox.handleGroupMessage({
      chatId: group.id,
      chatName: group.name,
      participants: group.participants,
      participant,
      senderName: msg.sourceName ?? undefined,
      isOperator: this.isOperator(msg),
      text,
      stillMember: () => this.stillMember(groupId, msg.sourceUuid),
      ...(audio
        ? { voice: () => this.transcribe(audio.id, audio.contentType) }
        : {}),
      pictures: () => this.inboundPictures(msg),
      documents: () => this.inboundDocuments(msg),
      ...this.reactOn(group.apiId, msg),
    });
    if (reply) await this.send(group.apiId, msg, reply);
  }

  /**
   * Whether the sender is still in the group, from a roster at most
   * `memberRecheckMs` old — Signal pushes no leave events, so this is what
   * keeps someone who just left from writing.
   */
  private async stillMember(groupId: string, aci: string): Promise<boolean> {
    const group = await this.deps.directory.fresh(
      groupId,
      this.deps.memberRecheckMs ?? 60_000
    );
    return Boolean(group?.joined && findParticipant(group.participants, [aci]));
  }

  private async sendPrivate(
    p: ChatParticipant,
    text: string
  ): Promise<boolean> {
    try {
      await this.deps.api.send({ recipient: p.id, message: text });
      return true;
    } catch (err) {
      this.deps.log?.warn('Could not send a private message', {
        error: String(err),
      });
      return false;
    }
  }

  private listChats(): KnownChat[] {
    return this.deps.directory
      .all()
      .filter(g => g.joined)
      .map(g => ({
        chatId: g.id,
        chatName: g.name,
        participants: g.participants,
      }));
  }

  private isOperator(msg: SignalMessage): boolean {
    const ids = [msg.sourceUuid];
    const d = phoneDigits(msg.sourceNumber);
    if (d) ids.push(d);
    return isDirectMessageAllowed(ids, this.deps.admins);
  }

  /**
   * Re-read the groups: accept invitations (when allowed), set new groups
   * up, re-sync changed rosters, unseat leavers, forget groups we left.
   */
  async syncGroups(force = false): Promise<void> {
    const { directory } = this.deps;
    await directory.refresh(force);
    this.botAci = this.botAci ?? directory.botAci(this.botNumber);
    const seen = new Set<string>();
    for (const g of directory.all()) {
      seen.add(g.id);
      if (!g.joined) {
        await this.maybeJoin(g);
        continue;
      }
      const before = this.known.get(g.id);
      this.known.set(g.id, g.participants);
      if (!before) {
        await this.sandbox.groupJoined(g.id, g.name, g.participants);
        continue;
      }
      const left = leavers(before, g.participants);
      const changed =
        left.length ||
        leavers(g.participants, before).length ||
        g.participants.some(p => {
          const old = before.find(b => b.id === p.id);
          return Boolean(old?.admin) !== Boolean(p.admin);
        });
      if (!changed) continue;
      await this.sandbox.participantsLeft(g.id, left);
      await this.sandbox.resync(g.id, g.participants);
    }
    for (const id of [...this.known.keys()]) {
      if (seen.has(id)) continue;
      // The bot left (or was removed): forget the group (the binding stays).
      this.known.delete(id);
      this.recent.forget(id);
      this.sandbox.forgetChat(id);
    }
  }

  private async maybeJoin(g: SignalGroup): Promise<void> {
    if (this.joining.has(g.id)) return;
    const inviter = this.invitedBy.get(g.id) ?? [];
    const accept = shouldAcceptInvite({
      mode: this.inviteMode,
      inviterIsOperator: isDirectMessageAllowed(inviter, this.deps.admins),
      operatorIsGroupAdmin: g.participants.some(
        p => p.admin && isDirectMessageAllowed([p.id], this.deps.admins)
      ),
    });
    if (!accept) return;
    this.joining.add(g.id);
    try {
      await this.deps.api.joinGroup(g.apiId);
      this.invitedBy.delete(g.id);
      this.deps.log?.info('Accepted a Signal group invitation');
    } catch (err) {
      this.deps.log?.warn('Could not accept a group invitation', {
        error: String(err),
      });
    } finally {
      this.joining.delete(g.id);
    }
  }

  // ── Direct messages ──────────────────────────────────────────────────

  private async handleDirectMessage(msg: SignalMessage): Promise<void> {
    if (
      isDirectCommand(msg.text) ||
      this.sandbox.isLoginAnswer({ id: msg.sourceUuid }, msg.text)
    ) {
      // What anyone may send privately (/linkcode, login <code>, and the YES
      // or NO the bot asked for after it); the ACI, as in groups.
      const out = await this.sandbox.directMessage({
        participant: { id: msg.sourceUuid },
        text: msg.text,
      });
      if (out) await this.send(msg.sourceUuid, msg, textReply(out));
      return;
    }
    const operator = this.isOperator(msg);
    if (operator && isOperatorCommand(msg.text)) {
      await this.send(
        msg.sourceUuid,
        msg,
        textReply(await this.sandbox.operatorMessage(msg.text))
      );
      return;
    }
    // Anything else in private: the assistant, always, on their personal holon.
    const audio = msg.attachments.find(isAudio);
    const reply = await this.sandbox.privateMessage({
      participant: {
        id: msg.sourceUuid,
        ...(msg.sourceName ? { name: msg.sourceName } : {}),
      },
      ...(msg.sourceName ? { senderName: msg.sourceName } : {}),
      text: msg.text,
      ...(audio
        ? { voice: () => this.transcribe(audio.id, audio.contentType) }
        : {}),
      pictures: () => this.inboundPictures(msg),
      documents: () => this.inboundDocuments(msg),
      ...this.reactOn(msg.sourceUuid, msg),
    });
    if (reply) await this.send(msg.sourceUuid, msg, reply);
    else if (operator)
      // This bot keeps no personal holons: the operator console, as before.
      await this.send(
        msg.sourceUuid,
        msg,
        textReply(await this.sandbox.operatorMessage(msg.text))
      );
  }

  // ── Helpers ──────────────────────────────────────────────────────────

  private async transcribe(id: string, mime: string): Promise<string | null> {
    if (!this.deps.transcriber) return null;
    try {
      const audio = await this.deps.api.attachment(id);
      const text = (await this.deps.transcriber.transcribe(audio, mime)).trim();
      return text || null;
    } catch (err) {
      this.deps.log?.warn('Voice note transcription failed', {
        error: String(err),
      });
      return null;
    }
  }

  /**
   * Photos attached to the message — or, when it has none and replies to a
   * message with photos (still remembered for this group), those — hosted.
   */
  /** The PDF sent with the message, or the one it replies to, hosted. */
  private async inboundDocuments(
    msg: SignalMessage
  ): Promise<InboundDocument[]> {
    let source: Attachment[] = msg.attachments.filter(isPdf);
    if (!source.length && msg.quote && msg.groupId)
      source = this.recent.find(msg.groupId, msg.quote).filter(isPdf);
    const a = source[0];
    if (!a) return [];
    if (!this.deps.hostDocument)
      return [{ failed: 'documents are not enabled on this bot' }];
    if (a.size > MAX_CHAT_DOCUMENT_BYTES)
      return [{ failed: 'the document is too large' }];
    try {
      const bytes = await this.deps.api.attachment(a.id);
      const hosted = await this.deps.hostDocument(new Uint8Array(bytes));
      if (hosted.ok)
        return [
          { url: hosted.url, ...(a.filename ? { name: a.filename } : {}) },
        ];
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

  private async inboundPictures(msg: SignalMessage): Promise<InboundPicture[]> {
    let source: Attachment[] = msg.attachments.filter(isImage);
    if (!source.length && msg.quote && msg.groupId)
      source = this.recent.find(msg.groupId, msg.quote).filter(isImage);
    const images = source.slice(0, MAX_REPLY_IMAGES);
    if (!images.length) return [];
    const out: InboundPicture[] = [];
    for (const a of images) {
      if (a.size > MAX_CHAT_IMAGE_BYTES) {
        out.push({ failed: 'the photo is too large' });
        continue;
      }
      try {
        const bytes = new Uint8Array(await this.deps.api.attachment(a.id));
        const hosted = this.deps.hostImage
          ? await this.deps.hostImage(bytes)
          : null;
        if (hosted && !hosted.ok)
          this.deps.log?.warn('Could not host a received photo', {
            reason: hosted.reason,
          });
        // Read by the agent also when it could not be hosted.
        out.push(receivedPicture(bytes, hosted));
      } catch (err) {
        this.deps.log?.warn('Could not download a received photo', {
          error: String(err),
        });
        out.push({ failed: 'it could not be downloaded' });
      }
    }
    return out;
  }

  /**
   * The bot's reaction on a message, as a turn's `react` (nothing when the
   * API has no reactions or the message carries no timestamp to point at).
   */
  private reactOn(recipient: string, msg: SignalMessage): { react?: React } {
    const api = this.deps.api;
    if (!api.react || !msg.timestamp) return {};
    let shown: string | null = null;
    return {
      react: async emoji => {
        // Signal removes a reaction by naming it.
        if (emoji === null && shown === null) return;
        await api.react!({
          recipient,
          targetAuthor: msg.sourceUuid,
          timestamp: msg.timestamp,
          emoji: emoji ?? shown!,
          ...(emoji === null ? { remove: true } : {}),
        });
        shown = emoji;
      },
    };
  }

  /**
   * Send a reply quoting the request: the text and its pictures in one
   * Signal message. If the attachments are refused, the text still goes.
   */
  private async send(
    recipient: string,
    quoted: SignalMessage,
    reply: ChatReply
  ): Promise<void> {
    const { text: rawText, images } = reply.images.length
      ? await resolveReply(reply, {
          ...this.deps.media,
          onFailure: reason =>
            this.deps.log?.warn('Reply picture not sent', { reason }),
        })
      : { text: reply.text, images: [] };
    const captions = images
      .map(i => i.caption?.trim())
      .filter((c): c is string => Boolean(c) && !rawText.includes(c!));
    const text = [rawText.trim(), ...captions].filter(Boolean).join('\n');
    if (!text && !images.length) return;
    const quote = quoted.timestamp
      ? {
          timestamp: quoted.timestamp,
          author: quoted.sourceUuid,
          message: quoted.text,
        }
      : undefined;
    const attachments = images.map((i, n) =>
      attachmentDataUri(
        i.bytes,
        i.type,
        `picture-${n + 1}.${i.type.split('/')[1] ?? 'jpg'}`
      )
    );
    try {
      await this.deps.api.send({
        recipient,
        message: text,
        attachments,
        quote,
      });
    } catch (err) {
      if (!attachments.length || !text) throw err;
      this.deps.log?.warn('Sending pictures failed, sending the text', {
        error: String(err),
      });
      await this.deps.api.send({ recipient, message: text, quote });
    }
  }
}
