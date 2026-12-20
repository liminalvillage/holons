// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

/**
 * @fileoverview The Holons assistant in Telegram groups, on demand: mention
 * the bot (or reply to it, or name it in plain text, or carry on the
 * exchange it just had — chat-ui `addressing.ts` decides) and ask in plain words — the same assistant the
 * WhatsApp and Signal bots are (`@holons/chat-ui` SandboxAgent: the Holons
 * tools, pinned to this group's holon, acting as the sender's own key, with
 * the turn harness that keeps it from claiming what it did not do).
 *
 * Commands, scenes and every other module are untouched: the assistant only
 * sees group messages addressed to the bot that are not commands. With
 * AI_PREMIUM=required a group needs AI premium (Premium.ts) — commands stay
 * free. AI_CHAT=off turns the assistant off.
 *
 * Telegram owns its transport here: who is addressed, the sender's key
 * (`telegram:<id>`, the bot's custody), photos (hosted on Blossom) and voice
 * notes (transcribed), and sending the reply with its pictures.
 *
 * @module src/AIChat
 */

import type { Telegraf } from 'telegraf';
import type {
  AddressJudge,
  ChatReply,
  GroupAttention,
  InboundAudio,
  InboundDocument,
  InboundPicture,
  QuotedContext,
  RecentChatter,
  SandboxAgent,
  ToolSource,
  Transcriber,
} from '@holons/chat-ui';
import {
  MAX_CHAT_DOCUMENT_BYTES,
  MAX_CHAT_IMAGE_BYTES,
  resolveMediaServers,
} from '@holons/core/media';
import { signerFromSecretKey, type NostrSigner } from '@holons/core/holosphere';
import { botKeys } from './custody.js';
import { holonSecretKey, holonSigner } from './createHoloSphere.js';
import { isAddressedToBot, textWithoutBotMention } from './aiAddressing.js';
import type Premium from './Premium.js';

type Ctx = any;

/**
 * The agent stack (model client, MCP tools, renderers) loads only when the
 * assistant is on: importing the bot must stay light.
 */
type ChatUi = typeof import('@holons/chat-ui');
let chatUi: ChatUi | null = null;
async function loadChatUi(): Promise<ChatUi> {
  chatUi ??= await import('@holons/chat-ui');
  return chatUi;
}

const ADMIN = new Set(['creator', 'administrator']);
const GONE = new Set(['left', 'kicked']);
/** A group without premium hears the offer at most once per window. */
const OFFER_WINDOW_MS = 10 * 60 * 1000;
const ADMIN_TTL_MS = 5 * 60 * 1000;

/** Is the assistant switched on (AI_CHAT, default on when Claude is configured)? */
export function aiChatEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (/^(0|false|no|off)$/i.test(String(env.AI_CHAT ?? '').trim()))
    return false;
  return Boolean(env.ANTHROPIC_API_KEY);
}

export interface AIChatAgent {
  reply(input: Parameters<SandboxAgent['reply']>[0]): Promise<ChatReply>;
}

export interface AIChatOptions {
  env?: NodeJS.ProcessEnv;
  /** Test seams. */
  agent?: AIChatAgent;
  memberPubkey?: (telegramId: string) => string | null;
  fetchBytes?: (url: string) => Promise<Uint8Array>;
  /** Decides whether a plain group message is for the assistant (default: Claude, see chat-ui addressing). */
  judge?: AddressJudge | null;
  now?: () => number;
}

export default class AIChat {
  private agent: AIChatAgent | null = null;
  private tools: ToolSource | null = null;
  private transcriber: Transcriber | null = null;
  private readonly queues = new Map<string, Promise<void>>();
  private readonly offered = new Map<string, number>();
  private readonly admins = new Map<string, { admin: boolean; at: number }>();
  /** pubkey → Telegram id, for the member signer (only keys derived here). */
  private readonly byPubkey = new Map<string, string>();
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private servers: string[] = [];
  /** What members said to each other lately, per group (memory only). */
  private recent: RecentChatter | null = null;
  /** When the assistant last spoke in each group (built at the first group message: it needs the bot's names). */
  private attention: GroupAttention | null = null;

  constructor(
    private readonly bot: Telegraf,
    private readonly db: any,
    private readonly premium: Premium | null,
    private readonly options: AIChatOptions = {}
  ) {
    this.env = options.env ?? process.env;
    this.now = options.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.agent !== null;
  }

  async init(): Promise<this> {
    if (this.options.agent || aiChatEnabled(this.env)) await loadChatUi();
    if (this.options.agent) {
      this.agent = this.options.agent;
    } else if (aiChatEnabled(this.env)) {
      try {
        await this.buildAgent();
      } catch (err) {
        console.warn(
          '[ai-chat] the assistant is off:',
          (err as Error)?.message
        );
        this.agent = null;
      }
    }
    if (this.agent) {
      this.recent = new chatUi!.RecentChatter({ now: () => this.now() });
      this.register();
    }
    return this;
  }

  private async buildAgent(): Promise<void> {
    const keys = botKeys();
    if (!keys)
      throw new Error(
        'no key custody (NOSTR_DERIVATION_SECRET): members cannot act as themselves'
      );
    const {
      GroupHistories,
      SandboxAgent,
      createInProcessToolSource,
      createTranscriber,
    } = await loadChatUi();
    const { loadChatConfig } = await import('@holons/chat-ui/runtime');
    const chat = loadChatConfig(this.env);
    this.servers = resolveMediaServers(this.env.MEDIA_SERVERS);
    const histories = new GroupHistories({
      dir: chat.historyDir,
      namespace: 'telegram',
      ttlMs: chat.historyTtlMs,
      maxMessages: chat.historyMaxMessages,
      onError: err =>
        console.warn('[ai-chat] history file error:', String(err)),
    });
    this.tools = await createInProcessToolSource({
      holosphere: this.db,
      signerSecret: holonSecretKey(),
      name: 'holons-telegram-ai',
      memberSigner: pubkey => this.memberSigner(pubkey),
    });
    this.agent = new SandboxAgent({
      source: this.tools,
      histories,
      surface: 'Telegram',
      emphasis: false,
      model: this.env.HOLONS_AI_MODEL?.trim() || undefined,
      timeZone: this.env.TZ?.trim() || 'Europe/Rome',
      dashboardUrl:
        this.env.DASHBOARD_ADDRESS?.trim() || 'https://dashboard.holons.io',
      autoAttachPictures: chat.autoAttachPictures,
      boards: chat.boards,
      media: { servers: this.servers },
    });
    this.transcriber = await createTranscriber(
      /^(off|false|no|0)$/i.test(String(this.env.CHAT_STT ?? '').trim())
        ? 'off'
        : 'openai',
      this.env.OPENAI_API_KEY,
      { ffmpeg: chat.ffmpeg }
    );
    console.log(`[ai-chat] assistant on (${this.tools.tools.length} tools)`);
  }

  private memberPubkey(telegramId: string): string | null {
    const pub = this.options.memberPubkey
      ? this.options.memberPubkey(telegramId)
      : (botKeys()?.memberPubkey(telegramId) ?? null);
    if (pub) {
      this.byPubkey.set(pub.toLowerCase(), telegramId);
      if (this.byPubkey.size > 10_000)
        this.byPubkey.delete(this.byPubkey.keys().next().value as string);
    }
    return pub;
  }

  /** The signer of a member key this process derived, or null (fail closed). */
  private memberSigner(pubkey: string): NostrSigner | null {
    const id = this.byPubkey.get(String(pubkey).toLowerCase());
    const key = id ? botKeys()?.memberKey(id) : null;
    if (!key || key.publicKey.toLowerCase() !== String(pubkey).toLowerCase())
      return null;
    return signerFromSecretKey(key.privateKey);
  }

  private register(): void {
    (this.bot as any).on('message', (ctx: Ctx, next: () => Promise<void>) => {
      this.report(ctx);
      if (!this.isForMe(ctx)) {
        this.consider(ctx);
        return next();
      }
      this.enqueue(String(ctx.chat.id), () => this.handle(ctx));
      return undefined;
    });
  }

  /** The group's attention, with the names this bot answers to in text. */
  private attentionFor(ctx: Ctx): GroupAttention {
    if (this.attention) return this.attention;
    const ui = chatUi!;
    const { names, judge } = ui.chatAttention(
      this.env,
      ctx.botInfo?.username,
      ctx.botInfo?.first_name
    );
    const chosen = this.options.judge !== undefined ? this.options.judge : judge;
    this.attention = new ui.GroupAttention({
      names,
      ...(chosen ? { judge: chosen } : {}),
      now: () => this.now(),
    });
    return this.attention;
  }

  /**
   * A group message that does not @mention or reply to the bot: kept as
   * recent conversation, unless it is for the assistant after all — the
   * member answering its question, or (a small model decides, in a group
   * with premium) naming it in plain text or carrying on the exchange it
   * just had. Never waits: the rest of the bot gets the message at once.
   */
  private consider(ctx: Ctx): void {
    const type = ctx.chat?.type;
    if (type !== 'group' && type !== 'supergroup') return;
    if (ctx.scene?.current || !this.recent || !chatUi) return;
    const msg = ctx.message;
    if (!msg || ctx.from?.is_bot || !ctx.botInfo) return;
    const text = typeof msg.text === 'string' ? msg.text : msg.caption;
    if (typeof text !== 'string' || !text.trim() || /^\//.test(text.trim()))
      return;
    const chat = String(ctx.chat.id);
    const from = ctx.from?.first_name ?? ctx.from?.username;
    const senderIds = [String(ctx.from?.id)];
    const attention = this.attentionFor(ctx);
    const kind = attention.attention(chat, senderIds, text);
    if (kind === 'sure') {
      this.enqueue(chat, () => this.handle(ctx));
      return;
    }
    if (kind === 'no') {
      this.recent.record(chat, text, from);
      return;
    }
    const recent = this.recent.get(chat);
    void (async () => {
      const allowed =
        !this.premium || (await this.premium.gate.allowed(chat));
      const meant =
        allowed &&
        (await attention.decide(chat, {
          text,
          ...(from ? { from } : {}),
          senderIds,
          recent,
        }));
      if (meant) this.enqueue(chat, () => this.handle(ctx));
      else this.recent!.record(chat, text, from);
    })().catch(() => this.recent?.record(chat, text, from));
  }

  /**
   * Tell a listening extension (`ToolSource.observe`) what was said in a
   * group, addressed to the bot or not. With Telegram's privacy mode on the
   * bot only receives commands, mentions and replies to it; it hears the
   * whole conversation when privacy mode is off or it is a group admin.
   */
  private report(ctx: Ctx): void {
    const observe = this.tools?.observe;
    if (!observe) return;
    const type = ctx.chat?.type;
    if (type !== 'group' && type !== 'supergroup') return;
    const msg = ctx.message;
    if (!msg || ctx.from?.is_bot) return;
    const text = typeof msg.text === 'string' ? msg.text : msg.caption;
    if (typeof text !== 'string' || !text.trim() || /^\//.test(text.trim()))
      return;
    try {
      observe({
        platform: 'telegram',
        chatId: String(ctx.chat.id),
        holonId: String(ctx.chat.id),
        text,
        senderName: ctx.from?.first_name ?? ctx.from?.username,
        at: msg.date ? msg.date * 1000 : this.now(),
      });
    } catch {
      /* an observer never breaks the chat */
    }
  }

  /**
   * Private chats: the assistant answers everything, always — on the
   * person's personal holon (the private chat's id is their Telegram id).
   * Registered LAST (after every module), so only a message no flow claimed
   * reaches it: scenes, onboarding answers and waiting inputs keep theirs.
   */
  registerPrivate(): void {
    if (!this.agent) return;
    (this.bot as any).on('message', (ctx: Ctx, next: () => Promise<void>) => {
      if (!this.isPrivateForMe(ctx)) return next();
      this.enqueue(String(ctx.chat.id), () => this.handle(ctx));
      return undefined;
    });
  }

  /** A private message in plain words (or a voice note), outside any scene. */
  isPrivateForMe(ctx: Ctx): boolean {
    if (ctx.chat?.type !== 'private') return false;
    if (ctx.scene?.current) return false;
    const msg = ctx.message;
    if (!msg || ctx.from?.is_bot) return false;
    if (typeof msg.text === 'string')
      return msg.text.trim() !== '' && !/^\//.test(msg.text.trim());
    return Boolean(
      msg.voice ||
        msg.audio ||
        /^application\/pdf\b/i.test(msg.document?.mime_type ?? '')
    );
  }

  /** A group message addressed to the bot, not a command, outside any scene. */
  isForMe(ctx: Ctx): boolean {
    const type = ctx.chat?.type;
    if (type !== 'group' && type !== 'supergroup') return false;
    if (ctx.scene?.current) return false;
    const me = ctx.botInfo;
    if (!me || !ctx.message) return false;
    return isAddressedToBot(ctx.message, { id: me.id, username: me.username });
  }

  /** One queue per chat: replies (and history) stay in order. */
  private enqueue(chat: string, job: () => Promise<void>): void {
    const prev = this.queues.get(chat) ?? Promise.resolve();
    const next = prev
      .then(job)
      .catch(err =>
        console.error('[ai-chat] turn failed:', (err as Error)?.message)
      );
    this.queues.set(chat, next);
    void next.finally(() => {
      if (this.queues.get(chat) === next) this.queues.delete(chat);
    });
  }

  async handle(ctx: Ctx): Promise<void> {
    const holonId = String(ctx.chat.id);
    const msg = ctx.message;
    // A private chat is the person's own holon: free, theirs to change.
    const isPrivate = ctx.chat.type === 'private';

    if (
      !isPrivate &&
      this.premium &&
      !(await this.premium.gate.allowed(holonId))
    ) {
      const last = this.offered.get(holonId);
      if (last !== undefined && this.now() - last < OFFER_WINDOW_MS) return;
      this.offered.set(holonId, this.now());
      await this.premium.offer(ctx, holonId);
      return;
    }

    const actorId = this.memberPubkey(String(ctx.from.id));
    if (!actorId) return;
    void ctx.sendChatAction?.('typing').catch(() => {});

    const me = { id: ctx.botInfo.id, username: ctx.botInfo.username };
    let text = textWithoutBotMention(msg, me);
    const audio = await this.inboundAudio(ctx);
    const own = audio.find(a => !a.quoted);
    if (!text && own) {
      if ('failed' in own) {
        await this.reply(ctx, {
          text: `I could not understand that voice note (${own.failed}) — please write it as text.`,
          images: [],
        });
        return;
      }
      text = own.transcript;
    }
    const pictures = await this.inboundPictures(ctx);
    const documents = await this.inboundDocuments(ctx);
    const quoted = this.quoted(ctx);
    const ui = await loadChatUi();
    // What the group said lately: a mention usually points at it.
    const recent = isPrivate ? [] : (this.recent?.get(holonId) ?? []);
    if (!text && (audio.length || quoted?.text)) text = ui.WORDLESS_REPLY_TEXT;
    if (!text && !pictures.length && !documents.length) {
      if (!recent.length) {
        await this.reply(ctx, { text: ui.BARE_MENTION_REPLY, images: [] });
        if (!isPrivate)
          this.attentionFor(ctx).spoke(
            holonId,
            [String(ctx.from.id)],
            ui.BARE_MENTION_REPLY,
            { toName: ctx.from.first_name, asked: true }
          );
        return;
      }
      text = ui.BARE_MENTION_TEXT;
    }
    if (!isPrivate) this.attention?.reset(holonId);

    const reply = await this.agent!.reply({
      chatId: holonId,
      holonId,
      holonName: isPrivate ? 'your personal holon' : ctx.chat.title,
      actor: {
        id: actorId,
        name:
          [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') ||
          ctx.from.username ||
          undefined,
        isAdmin: isPrivate || (await this.isAdmin(ctx, holonId, ctx.from.id)),
      },
      text,
      ...(pictures.length ? { pictures } : {}),
      ...(documents.length ? { documents } : {}),
      ...(audio.length ? { audio } : {}),
      ...(quoted ? { quoted } : {}),
      ...(recent.length ? { recent } : {}),
      stillMember: async () =>
        isPrivate || this.stillMember(ctx, holonId, ctx.from.id),
    });
    await this.reply(ctx, reply);
    if (!isPrivate && reply.text) {
      // The exchange is open: a follow-up may reach the assistant without a mention.
      this.attentionFor(ctx).spoke(holonId, [String(ctx.from.id)], reply.text, {
        toName: ctx.from.first_name ?? ctx.from.username,
      });
      this.heard(holonId, reply.text, ctx.botInfo?.first_name ?? 'Holons');
    }
  }

  /** Tell a listening extension what the assistant itself said in a group. */
  private heard(chat: string, text: string, name: string): void {
    try {
      this.tools?.observe?.({
        platform: 'telegram',
        chatId: chat,
        holonId: chat,
        text,
        senderName: name,
        at: this.now(),
      });
    } catch {
      /* an observer never breaks the chat */
    }
  }

  private async isAdmin(
    ctx: Ctx,
    chat: string,
    user: number
  ): Promise<boolean> {
    const k = `${chat}:${user}`;
    const hit = this.admins.get(k);
    if (hit && this.now() - hit.at < ADMIN_TTL_MS) return hit.admin;
    let admin = false;
    try {
      admin = ADMIN.has((await ctx.telegram.getChatMember(chat, user)).status);
    } catch {
      /* unknown: not an admin */
    }
    this.admins.set(k, { admin, at: this.now() });
    return admin;
  }

  /** Telegram delivered the message, but a write waits: are they still in the group? */
  private async stillMember(
    ctx: Ctx,
    chat: string,
    user: number
  ): Promise<boolean> {
    try {
      const m = await ctx.telegram.getChatMember(chat, user);
      return (
        !GONE.has(m.status) &&
        !(m.status === 'restricted' && m.is_member === false)
      );
    } catch {
      return false;
    }
  }

  private quoted(ctx: Ctx): QuotedContext | undefined {
    const r = ctx.message?.reply_to_message;
    if (!r) return undefined;
    const text = (r.text ?? r.caption ?? '').trim();
    const fromBot = r.from?.id === ctx.botInfo?.id;
    const from =
      [r.from?.first_name, r.from?.last_name].filter(Boolean).join(' ') ||
      r.from?.username;
    if (!text && !fromBot) return undefined;
    return {
      ...(text ? { text } : {}),
      ...(from ? { from } : {}),
      ...(fromBot ? { fromBot: true } : {}),
    };
  }

  private async bytesOf(ctx: Ctx, fileId: string): Promise<Uint8Array> {
    const url = String(await ctx.telegram.getFileLink(fileId));
    if (this.options.fetchBytes) return this.options.fetchBytes(url);
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** The PDF sent with the message, or the one it replies to — hosted. */
  private async inboundDocuments(ctx: Ctx): Promise<InboundDocument[]> {
    const isPdf = (d: any) => /^application\/pdf\b/i.test(d?.mime_type ?? '');
    const own = ctx.message?.document;
    const replied = ctx.message?.reply_to_message?.document;
    const doc = isPdf(own) ? own : isPdf(replied) ? replied : null;
    if (!doc) return [];
    const signer = holonSigner();
    if (!signer || !this.servers.length)
      return [{ failed: 'documents are not enabled on this bot' }];
    if ((doc.file_size ?? 0) > MAX_CHAT_DOCUMENT_BYTES)
      return [{ failed: 'the document is too large' }];
    try {
      const bytes = await this.bytesOf(ctx, doc.file_id);
      const hosted = await chatUi!.hostInboundDocument(bytes, {
        signer,
        servers: this.servers,
      });
      if (hosted.ok)
        return [
          { url: hosted.url, ...(doc.file_name ? { name: doc.file_name } : {}) },
        ];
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
    } catch {
      return [{ failed: 'it could not be downloaded' }];
    }
  }

  /** The photo sent with the message, or the one it replies to — hosted. */
  private async inboundPictures(ctx: Ctx): Promise<InboundPicture[]> {
    const own = ctx.message?.photo;
    const replied = ctx.message?.reply_to_message?.photo;
    const sizes: any[] | undefined = own?.length
      ? own
      : replied?.length
        ? replied
        : undefined;
    if (!sizes) return [];
    const signer = holonSigner();
    if (!signer || !this.servers.length)
      return [{ failed: 'pictures are not enabled on this bot' }];
    const best = [...sizes].sort(
      (a, b) => (b.file_size ?? 0) - (a.file_size ?? 0)
    )[0];
    if ((best.file_size ?? 0) > MAX_CHAT_IMAGE_BYTES)
      return [{ failed: 'the photo is too large' }];
    try {
      const bytes = await this.bytesOf(ctx, best.file_id);
      const { hostInboundImage, viewable } = chatUi!;
      const hosted = await hostInboundImage(bytes, {
        signer,
        servers: this.servers,
      });
      if (hosted.ok)
        return [{ url: hosted.url, ...viewable(bytes, hosted.type) }];
      return [
        {
          failed:
            hosted.reason === 'not-an-image' || hosted.reason === 'too-large'
              ? 'it is not a supported picture'
              : 'the picture server did not take it',
        },
      ];
    } catch {
      return [{ failed: 'it could not be downloaded' }];
    }
  }

  /** Voice notes with the message, or the one it replies to — transcribed. */
  private async inboundAudio(ctx: Ctx): Promise<InboundAudio[]> {
    const out: InboundAudio[] = [];
    const take = async (v: any, quoted: boolean) => {
      if (!v?.file_id) return;
      if (!this.transcriber) {
        out.push({ failed: 'I cannot listen to voice notes here yet', quoted });
        return;
      }
      try {
        const bytes = await this.bytesOf(ctx, v.file_id);
        const transcript = (
          await this.transcriber.transcribe(
            Buffer.from(bytes),
            v.mime_type ?? 'audio/ogg'
          )
        ).trim();
        out.push(
          transcript
            ? { transcript, quoted }
            : { failed: 'I heard nothing', quoted }
        );
      } catch {
        out.push({ failed: 'it could not be transcribed', quoted });
      }
    };
    await take(ctx.message?.voice ?? ctx.message?.audio, false);
    await take(
      ctx.message?.reply_to_message?.voice ??
        ctx.message?.reply_to_message?.audio,
      true
    );
    return out;
  }

  /** Send the reply quoting the request: text, then its pictures (one album when several). */
  private async reply(ctx: Ctx, reply: ChatReply): Promise<void> {
    const { text: raw, images } = reply.images.length
      ? await chatUi!.resolveReply(reply, {
          servers: this.servers,
          onFailure: reason =>
            console.warn('[ai-chat] reply picture not sent:', reason),
        })
      : { text: reply.text, images: [] };
    const text = raw.trim();
    const quote = {
      reply_to_message_id: ctx.message?.message_id,
      allow_sending_without_reply: true,
    };
    const photo = (i: { bytes: Uint8Array }) => ({
      source: Buffer.from(i.bytes),
    });
    let textSent = false;
    try {
      if (images.length === 1 && text.length <= 1024) {
        await ctx.replyWithPhoto(photo(images[0]), {
          caption: text || images[0].caption,
          ...quote,
        });
        return;
      }
      if (text) {
        await ctx.reply(text, quote);
        textSent = true;
      }
      if (images.length === 1)
        await ctx.replyWithPhoto(photo(images[0]), {
          caption: images[0].caption,
        });
      else if (images.length > 1)
        await ctx.replyWithMediaGroup(
          images.map(i => ({
            type: 'photo',
            media: photo(i),
            ...(i.caption ? { caption: i.caption } : {}),
          }))
        );
    } catch (err) {
      if (!text || textSent) {
        console.warn(
          '[ai-chat] sending pictures failed:',
          (err as Error)?.message
        );
        return;
      }
      console.warn(
        '[ai-chat] sending pictures failed, sending the text:',
        (err as Error)?.message
      );
      await ctx.reply(text, quote);
    }
  }

  async shutdown(): Promise<void> {
    await this.tools?.close();
  }
}
