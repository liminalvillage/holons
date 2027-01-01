// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * One group = one holon sandbox: the orchestration every chat transport
 * shares once it knows who spoke, in which group, and that they are a
 * current participant.
 *
 * - commands: /help, /holon, /link <holon id>, /linkcode [me|code], /create
 *   (rules: `@holons/core/sandbox`)
 * - typed tool commands (`/task Fix the gate`, any tool by name): run at
 *   once through the agent's sandboxed tools, no model, free of premium;
 *   an unknown command is answered, never guessed at (grammar:
 *   `@holons/core/sandbox` command.ts)
 * - link codes, one mechanism for groups and people (`@holons/core/sandbox`
 *   linkCode): `/linkcode` in a group gives a code that binds a group on
 *   another app to this group's holon; `/linkcode me` (or `/linkcode` in a
 *   private chat with the bot, the one thing anyone may do there) gives a
 *   personal code, always privately, that makes this account and a Telegram
 *   account one person; `/linkcode <code>` redeems — a group code in a
 *   group, a personal code in a private chat
 * - the group's binding. Founding a holon automatically is off by default
 *   (CHAT_AUTO_CREATE_HOLONS); an unbound group gets one short answer saying
 *   an operator or holon admin has to link it. When automatic founding is
 *   on, the core policy (allowlist, daily cap) decides.
 * - one roster sync per group, re-synced on membership changes, leavers unseated
 * - voice notes transcribed (or the member asked for text), photos hosted
 * - marks instead of words (reactions.ts): 👀 on the member's message while
 *   the assistant works on it, left there when it only took something in,
 *   ✅ when it did what was asked; a reply in words only when there is
 *   something to say
 * - the agent turn as the sender, pinned to the bound holon, with a
 *   membership re-check before any write
 * - sign-in with this app (`@holons/core/auth` chat-login): `login <code>`
 *   in a private chat vouches that this account sent the code the web
 *   showed, so the web signs the person in on the key their groups know
 * - AI premium (`@holons/core/premium`, gate in ./premium.ts): plain-language
 *   turns need the holon to have premium when the deployment asks for it
 *   (AI_PREMIUM=required); commands stay free; `/premium` says where to
 *   subscribe; operators comp or revoke from their DMs
 * - the operator DM surface: list groups, found or link a holon for one
 *
 * Transports keep what is theirs: ids, gating (what "addressed" means),
 * participant lookup, downloading, sending.
 */
import {
  chatMemberSubject,
  confirmChatLogin,
  isChatSurface,
  parseChatLoginCommand,
  markSignedIn,
  storeChatLogin,
} from '@holons/core/auth';
import {
  TELEGRAM_PROVIDER,
  autoFoundDecision,
  canIssueLinkCode,
  canLinkHolon,
  commandName,
  splitCommand,
  foundedSince,
  holonNameForChat,
  issueLinkCode,
  makeChatBinding,
  normalizeLinkCode,
  personOfAccount,
  redeemHolonLink,
  storeLinkCode,
  type AutoFoundPolicy,
  type ChatBinding,
  type ChatParticipant,
  type IssueRefusal,
  type LinkCodeDB,
  type LinkCodeScope,
  type LinkRefusal,
  type RedeemRefusal,
} from '@holons/core/sandbox';
import { RecentChatter } from './recent.js';
import {
  ANSWER_WINDOW_MS,
  GroupAttention,
  type AddressJudge,
} from './addressing.js';
import {
  BARE_MENTION_REPLY,
  BARE_MENTION_TEXT,
  WORDLESS_REPLY_TEXT,
  type InboundAudio,
  type InboundDocument,
  type CommandInput,
  type InboundPicture,
  type QuotedContext,
  type ReplyInput,
} from './agent.js';
import type { ChatBindingStore } from './bindings.js';
import type { GroupHistories } from './history.js';
import { textReply, type ChatReply } from './media/reply.js';
import type { MembershipSync } from './membership.js';
import type { PremiumGate } from './premium.js';
import { TurnMark, type Ack, type React } from './reactions.js';
import type { Log, SandboxActor } from './types.js';
import type { HeardInChat } from './toolSource.js';

/** A group the bot is in, as the operator surface lists it. */
export interface KnownChat {
  chatId: string;
  chatName: string;
  participants: ChatParticipant[];
}

/**
 * The agent a sandbox talks to: plain-language turns, and (when it has
 * them) typed tool commands run without the model (`SandboxAgent`).
 */
export interface ChatAgent {
  reply(input: ReplyInput): Promise<ChatReply>;
  /** Run `/<tool or alias> …` directly; null when it names no tool here. */
  command?(input: CommandInput): Promise<ChatReply | null>;
  /** Whether `/<name>` is one of its tool commands. */
  knowsCommand?(name: string): boolean;
  /** The tool commands, for /help. */
  commandHelp?(isAdmin: boolean): string;
}

export interface ChatSandboxDeps {
  /** Transport id in binding records ('whatsapp', 'signal'). */
  provider: string;
  /** Name people know the app by ("WhatsApp", "Signal"). */
  surface: string;
  /** How the transport emphasises a word (`*x*` on WhatsApp; plain on Signal). */
  bold?: (s: string) => string;
  /** Automatic founding policy. Off unless enabled (CHAT_AUTO_CREATE_HOLONS). */
  autoFound?: AutoFoundPolicy;
  /** Legacy switch: same as `autoFound: { enabled }`. */
  autoCreate?: boolean;
  bindings: ChatBindingStore;
  histories: GroupHistories;
  membership: MembershipSync;
  agent: ChatAgent;
  /** Found a holon for a group; returns its id. */
  createHolon(name: string): Promise<string>;
  /**
   * Link codes, both scopes: the holosphere every bot of the deployment
   * shares (records, person bindings, the person's linked keys) and the
   * secret their hash is keyed with.
   */
  linkCodes?: LinkCodeDB;
  linkSecret?: string | null;
  linkCodeTtlMs?: number;
  /**
   * Seals sign-in confirmations (`login <code>`); with `linkCodes` and
   * `linkSecret` it turns on sign-in with this app. Null = off.
   */
  loginSealKey?: Uint8Array | null;
  /** Names and photos of people who sign in are published (CHAT_PUBLISH_PROFILES). */
  publishesProfiles?: boolean;
  /** The Telegram bot's username (no @), named in personal-code instructions. */
  telegramBot?: string | null;
  /** Send a participant a private message; false when it could not go. */
  sendPrivate?: (
    participant: ChatParticipant,
    text: string
  ) => Promise<boolean>;
  /** The groups the bot is in (for the operator surface). */
  listChats?: () => Promise<KnownChat[]>;
  /** AI premium; absent = every bound group gets plain-language turns. */
  premium?: PremiumGate;
  /** Recent unaddressed group talk (default: a fresh in-memory window). */
  recent?: RecentChatter;
  /**
   * An extension that listens to group chats (`ToolSource.observe`): told
   * every message of a bound group, addressed to the bot or not. Absent =
   * nobody listens.
   */
  observe?: (heard: HeardInChat) => void;
  /**
   * The names the assistant answers to in plain text (`assistantNames`):
   * "holons, what is left?" can reach it without an @mention.
   */
  names?: readonly string[];
  /**
   * Decides whether a plain message that names the assistant, or follows
   * shortly after it spoke, is meant for it (`claudeAddressJudge`). Absent:
   * only mentions, replies, commands and answers to its questions count.
   */
  judge?: AddressJudge | null;
  /**
   * Private chats → the personal holon the bot founded for the account
   * (`PERSONAL_HOLONS_LENS`). Absent: private chats answer only commands.
   */
  personal?: ChatBindingStore;
  /**
   * Marks on the member's message (`GroupTurn.react`); false = never, the
   * assistant always answers in a message (CHAT_REACTIONS). Default true.
   */
  marks?: boolean;
  /** This app's emoji for a mark, where it cannot show the usual one. */
  markEmoji?: Partial<Record<Ack, string>>;
  now?: () => number;
  log?: Log;
}

/** One group message from a verified current participant. */
export interface GroupTurn {
  chatId: string;
  chatName: string;
  /** Everyone currently in the group. */
  participants: ChatParticipant[];
  /** The sender, as found among `participants`. */
  participant: ChatParticipant;
  /** Display name on the message, when the participant has none. */
  senderName?: string;
  /** The sender is a bot operator (may /link any holon, /create). */
  isOperator: boolean;
  /** The request, the bot's own mention removed. */
  text: string;
  /** Present for a voice note: its transcript, or null when it cannot be heard. */
  voice?: () => Promise<string | null>;
  /** Photos sent with (or quoted by) the message, hosted. */
  pictures?: () => Promise<InboundPicture[]>;
  /** Documents (PDFs) sent with the message or the one it replies to, hosted. */
  documents?: () => Promise<InboundDocument[]>;
  /**
   * Voice notes sent with (or quoted by) the message: transcribed and hosted.
   * Supersedes `voice` for the member's own voice note when present.
   */
  audio?: () => Promise<InboundAudio[]>;
  /** The message this one replies to. */
  quoted?: QuotedContext;
  /** Re-check (fresh roster) that the sender is still in the group. */
  stillMember?: () => Promise<boolean>;
  /**
   * Put an emoji on this message as the bot's reaction (null takes it off).
   * With it the assistant marks the message instead of answering "noted" or
   * "done" in words (reactions.ts). Absent: the app has no reactions.
   */
  react?: React;
}

/** A private message to the bot, from anyone. */
export interface DirectTurn {
  /** The sender as a participant (its canonical id is what the key derives from). */
  participant: ChatParticipant;
  text: string;
}

/** A private message in plain words: the assistant, on the sender's personal holon. */
export interface PrivateTurn extends DirectTurn {
  /** Display name on the message. */
  senderName?: string;
  voice?: GroupTurn['voice'];
  pictures?: GroupTurn['pictures'];
  documents?: GroupTurn['documents'];
  audio?: GroupTurn['audio'];
  quoted?: QuotedContext;
  react?: GroupTurn['react'];
}

/** The binding id of a private chat: one per account, never a group's id. */
export function privateChatId(
  participant: Pick<ChatParticipant, 'id'>
): string {
  return `dm:${participant.id}`;
}

/**
 * An operator's command in a private chat (`groups`, `create 2`,
 * `link 2 <holon>`, `premium 2 30`, the same with a slash, or `/admin`):
 * everything else an operator writes is plain words for the assistant or a
 * tool command, like anyone's.
 */
export function isOperatorCommand(text: string): boolean {
  const t = String(text ?? '').trim();
  return (
    /^[/!](admin|groups|holons|list|premium|unpremium|create|link)\b/i.test(
      t
    ) ||
    /^(groups|holons|list)$/i.test(t) ||
    /^(premium|unpremium)\s+\d+(\s+\S+)?$/i.test(t) ||
    /^create\s+\d+$/i.test(t) ||
    /^link\s+\d+\s+\S+$/i.test(t)
  );
}

/** Whether a message is the link command. */
export function isLinkCodeCommand(text: string): boolean {
  return /^[/!]linkcode(?:\s|$)/i.test(String(text ?? '').trim());
}

/** Whether a message is the sign-in command (`login <code>`). */
export function isLoginCommand(text: string): boolean {
  return parseChatLoginCommand(text) !== null;
}

/**
 * Whether a private message is one anyone may send the bot: the link
 * command or the sign-in command. Everything else is for operators only.
 */
export function isDirectCommand(text: string): boolean {
  return isLinkCodeCommand(text) || isLoginCommand(text);
}

export { ANSWER_WINDOW_MS };

/** A group without premium hears the offer at most once per window. */
const PREMIUM_OFFER_WINDOW_MS = 10 * 60 * 1000;

/** Sign-in attempts per account per window. */
const LOGIN_LIMIT = 5;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;

/** How long the bot waits for YES after `login <code>`. */
export const LOGIN_ANSWER_WINDOW_MS = 3 * 60 * 1000;

/**
 * The answer to "sign in with this account?": true for yes, false for no,
 * null for anything else (which is then not an answer at all).
 */
export function parseLoginAnswer(text: unknown): boolean | null {
  const s = String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[.!\s]+$/, '');
  if (/^(yes|y|si|sì|sí|ok|okay)$/.test(s)) return true;
  if (/^(no|n|nope)$/.test(s)) return false;
  return null;
}

function idsOf(p: ChatParticipant): string[] {
  return [p.id, ...(p.aliases ?? [])];
}

export class ChatSandbox {
  private readonly synced = new Set<string>();
  private readonly creating = new Map<string, Promise<ChatBinding | null>>();
  /** Unbound groups already told how to get linked (once per process). */
  private readonly toldUnbound = new Set<string>();
  /** Recent sign-in attempts per account (rate limit). */
  private readonly logins = new Map<string, number[]>();
  /** The sign-in each account was asked to confirm, until it answers. */
  private readonly loginAsked = new Map<
    string,
    { code: string; until: number }
  >();
  /** When each group was last told about premium (one offer per window). */
  private readonly offered = new Map<string, number>();
  /** What members said without addressing the bot, per group (memory only). */
  private readonly recent: RecentChatter;
  /** When the bot last spoke in each group, and whether a plain message continues it. */
  private readonly attention: GroupAttention;
  private readonly b: (s: string) => string;
  private readonly policy: AutoFoundPolicy;
  private readonly now: () => number;

  constructor(private readonly deps: ChatSandboxDeps) {
    this.recent = deps.recent ?? new RecentChatter();
    this.b = deps.bold ?? (s => s);
    this.policy = deps.autoFound ?? { enabled: deps.autoCreate ?? false };
    this.now = deps.now ?? Date.now;
    this.attention = new GroupAttention({
      names: deps.names ?? [],
      ...(deps.judge ? { judge: deps.judge } : {}),
      now: () => this.now(),
    });
  }

  private refusal(r: LinkRefusal): string {
    switch (r) {
      case 'not-chat-admin':
        return 'Only a group admin can link this group to a holon.';
      case 'not-holon-admin':
        return `You need to be an admin of that holon to link it here (your ${this.deps.surface} key is not seated as admin there). If the holon already has a group on another app, ask its admin for a link code (${this.b('/linkcode')}).`;
      case 'bad-holon-id':
        return 'That does not look like a holon id.';
      case 'already-bound':
        return 'This group is already bound to that holon.';
    }
  }

  private issueRefusal(r: IssueRefusal): string {
    switch (r) {
      case 'not-bound':
        return 'This group is not bound to a holon yet, so there is nothing to link.';
      case 'not-chat-admin':
        return 'Only a group admin can issue a link code.';
      case 'not-holon-admin':
        return 'Only an admin of this holon can issue a link code.';
    }
  }

  private redeemRefusal(r: RedeemRefusal): string {
    const tg = this.telegramName();
    switch (r) {
      case 'unknown-code':
        return 'I do not know that link code. Check it, or ask for a new one.';
      case 'expired':
        return 'That link code has expired. Ask for a new one.';
      case 'used':
        return 'That link code was already used. Ask for a new one.';
      case 'wrong-scope':
        return 'That code is for another kind of link: a group code is used in a group (mention me with /linkcode <code>), a personal code in a private chat with me.';
      case 'same-chat':
        return 'That code is for linking ANOTHER group to this holon — use it there.';
      case 'not-chat-admin':
        return 'Only a group admin can use a link code here.';
      case 'already-bound':
        return 'This group is already bound to that holon.';
      case 'bound-elsewhere':
        return 'This group is already bound to another holon. Only the bot operator can move it.';
      case 'same-account':
        return 'That code came from this very account — use it from your other account.';
      case 'both-telegram':
        return 'Two Telegram accounts cannot be merged into one person.';
      case 'no-telegram-side':
        return `Your person lives on Telegram: link each chat account to your Telegram account (send /linkcode to ${tg} in a private chat and bring the code here). Linking ${this.deps.surface} to another chat app directly is not supported yet.`;
      case 'linked-elsewhere':
        return 'This account is already linked to another Telegram account. Its owner has to unlink it first (/key on Telegram).';
      case 'cannot-seat':
        return `I cannot sign into your Telegram person from this bot. Do it the other way round: send me /linkcode here, then send that code to ${tg} in a private chat.`;
    }
  }

  private telegramName(): string {
    const bot = this.deps.telegramBot?.replace(/^@/, '').trim();
    return bot ? `@${bot}` : 'the Holons Telegram bot';
  }

  groupHelp(): string {
    const b = this.b;
    return (
      'I am the Holons assistant for this group. Mention me (or just call me by name) and ask in plain words — ' +
      '"add a task to fix the gate", "what is on the shopping list?", "show the tasks". ' +
      'Send a photo with your request (or reply to one) to add it to something.\n' +
      `Commands: ${b('/holon')} shows this group's holon · ${b('/link <holon id>')} binds the group to an existing holon (group admin who is also an admin of that holon) · ` +
      `${b('/linkcode')} gives a one-time code to link this holon's group on another app, ${b('/linkcode <code>')} uses it there (group admin) · ` +
      `${b('/linkcode me')} sends you a private code that links your ${this.deps.surface} account to your Telegram account, so both count as you` +
      (this.deps.premium
        ? ` · ${b('/premium')} shows this group's AI premium and where to subscribe.`
        : '.')
    );
  }

  private unboundText(): string {
    return (
      `This group is not linked to a holon yet. The bot operator can set it up, or a group admin who is a holon admin can use ${this.b('/link <holon id>')}; ` +
      `if the community already has a group on another app, its admin can send ${this.b('/linkcode')} there and you reply here with ${this.b('/linkcode <code>')}.`
    );
  }

  /**
   * Whether a message is a command this bot runs: one the sandbox answers
   * (/help, /link …) or a tool command (/task …). Transports count it as
   * addressed to the bot, mention or not — a typed command is for the bot.
   */
  isCommand(text: string): boolean {
    const name = commandName(text);
    if (!name) return false;
    return (
      this.commands.has(name) || Boolean(this.deps.agent.knowsCommand?.(name))
    );
  }

  /** What an unknown command gets: no guessing by the assistant. */
  private unknownCommand(name: string): string {
    return `I do not know /${name}. Send ${this.b('/help')} for the commands.`;
  }

  /** /help in a private chat: the tool commands on the personal holon. */
  privateHelp(): string {
    const tools = this.deps.agent.commandHelp?.(true);
    return (
      'I am your Holons assistant: write in plain words and I act on your personal holon.' +
      (tools ? `\n${tools}` : '')
    );
  }

  /**
   * A group message that did not address the bot: kept briefly so a later
   * mention can be read against it. Commands are not conversation.
   */
  overhear(chatId: string, text: string, from?: string): void {
    if (/^[/!]\w/.test(text.trim())) return;
    this.recent.record(chatId, text, from);
    this.report(chatId, text, from);
  }

  /**
   * Tell a listening extension what was said, when the group is bound to a
   * holon. Never founds, never waits, never throws into the chat.
   */
  private report(chatId: string, text: string, from?: string): void {
    const observe = this.deps.observe;
    if (!observe || !text.trim()) return;
    const at = this.now();
    void this.deps.bindings
      .get(chatId)
      .then(binding => {
        if (!binding) return;
        observe({
          platform: this.deps.provider,
          chatId,
          holonId: binding.holonId,
          text,
          ...(from ? { senderName: from } : {}),
          at,
        });
      })
      .catch(() => undefined);
  }

  /**
   * Whether a group message is for the bot (rule: `addressing.ts`). Sure:
   * the transport saw it mention or quote the bot (`mentioned`), it is a
   * typed command, or the sender answers the question the bot just asked.
   * Maybe: it names the assistant in plain text, or follows shortly after
   * the bot spoke — then, in a bound group with premium, a small model
   * reads the conversation and decides. Unsure means silent.
   */
  async addressed(
    chatId: string,
    senderIds: readonly string[],
    text: string,
    mentioned: boolean,
    from?: string
  ): Promise<boolean> {
    if (mentioned || this.isCommand(text)) return true;
    const attention = this.attention.attention(chatId, senderIds, text);
    if (attention !== 'maybe') return attention === 'sure';
    try {
      const binding = await this.deps.bindings.get(chatId);
      if (!binding) return false;
      if (
        this.deps.premium &&
        !(await this.deps.premium.allowed(binding.holonId))
      )
        return false;
    } catch {
      return false;
    }
    return this.attention.decide(chatId, {
      text,
      ...(from ? { from } : {}),
      senderIds,
      recent: this.recent.get(chatId),
    });
  }

  /**
   * Whether a group message that neither mentions nor quotes the bot is
   * still meant for it: the sender is the member it just asked a question
   * (`senderIds`: any of their ids on this transport).
   */
  expectsAnswer(chatId: string, senderIds: readonly string[]): boolean {
    return this.attention.expectsAnswer(chatId, senderIds);
  }

  /**
   * Handle a group message. Returns what to answer, or null to stay silent.
   */
  async handleGroupMessage(turn: GroupTurn): Promise<ChatReply | null> {
    this.attention.reset(turn.chatId);
    const mark = this.markOf(turn);
    let reply: ChatReply | null;
    try {
      reply = await this.groupTurn(turn, mark);
    } catch (err) {
      await mark.clear();
      throw err;
    }
    // A plain answer from the assistant opens the exchange: a question back
    // ("Shall I?") waits for that member's answer, and for a little while a
    // follow-up may reach it without a mention.
    if (reply?.text && !this.isCommand(turn.text)) {
      this.attention.spoke(
        turn.chatId,
        [turn.participant.id, ...(turn.participant.aliases ?? [])],
        reply.text,
        {
          toName: turn.participant.name ?? turn.senderName,
          asked: /\?\s*$/.test(reply.text) || reply.text === BARE_MENTION_REPLY,
        }
      );
      // A mark is not something the assistant said.
      if (!reply.ack)
        this.report(
          turn.chatId,
          reply.text,
          this.deps.names?.[0] ?? 'Assistant'
        );
    }
    return reply ? mark.settle(reply) : null;
  }

  /** The mark on a turn's message: the app's reactions, unless switched off. */
  private markOf(turn: Pick<GroupTurn, 'react'>): TurnMark {
    return new TurnMark(this.deps.marks === false ? null : turn.react, {
      ...(this.deps.markEmoji ? { emoji: this.deps.markEmoji } : {}),
      ...(this.deps.log ? { log: this.deps.log } : {}),
    });
  }

  /**
   * The words of a turn: typed, or heard from its voice note; a wordless
   * reply or mention becomes the guess-and-confirm instruction. A reply
   * instead when there is nothing to work with (`talk`: the chat has recent
   * conversation a bare mention can point at).
   */
  private async whatWasSaid(
    turn: Pick<
      GroupTurn,
      'text' | 'voice' | 'pictures' | 'documents' | 'audio' | 'quoted'
    >,
    talk: boolean
  ): Promise<
    | { reply: ChatReply }
    | {
        text: string;
        audio: InboundAudio[];
        pictures: InboundPicture[];
        documents: InboundDocument[];
      }
  > {
    const audio = turn.audio ? await turn.audio() : [];
    let text = turn.text;
    const own = audio.find(a => !a.quoted);
    if (!text && own) {
      if ('failed' in own)
        return {
          reply: textReply(
            `I could not understand that voice note (${own.failed}) — please write it as text.`
          ),
        };
      text = own.transcript;
    } else if (!text && turn.voice) {
      const heard = await turn.voice();
      if (heard === null)
        return {
          reply: textReply(
            'I cannot listen to voice notes here yet — please write it as text.'
          ),
        };
      text = heard;
    }
    const pictures = turn.pictures ? await turn.pictures() : [];
    const documents = turn.documents ? await turn.documents() : [];
    if (!text && (audio.length || turn.quoted?.text || turn.quoted?.taskId))
      text = WORDLESS_REPLY_TEXT;
    if (!text && !pictures.length && !documents.length) {
      if (!talk) return { reply: textReply(BARE_MENTION_REPLY) };
      text = BARE_MENTION_TEXT;
    }
    return { text, audio, pictures, documents };
  }

  /**
   * A private message in plain words: the assistant, always, on the sender's
   * personal holon — the Telegram one their account is linked to, else the
   * one this bot founded for the account (founded on first contact). Free:
   * premium gates groups only. Null when this bot keeps no personal holons.
   */
  async privateMessage(turn: PrivateTurn): Promise<ChatReply | null> {
    if (!this.deps.personal) return null;
    const holonId = await this.personalHolon(
      turn.participant,
      turn.participant.name ?? turn.senderName
    );
    if (!holonId)
      return textReply(
        'I could not open your personal holon just now. Try again in a minute.'
      );
    const chatId = privateChatId(turn.participant);
    const actor = this.actorOf(turn, true);
    const name = commandName(turn.text);
    if (name && this.deps.agent.command) {
      if (name === 'help' || name === 'start')
        return textReply(this.privateHelp());
      return this.toolCommand(name, {
        chatId,
        holonId,
        holonName: 'your personal holon',
        actor,
        text: turn.text,
        pictures: await turn.pictures?.(),
      });
    }
    const mark = this.markOf(turn);
    mark.looking();
    try {
      const said = await this.whatWasSaid(turn, false);
      if ('reply' in said) return await mark.settle(said.reply);
      const { text, audio, pictures, documents } = said;
      const reply = await this.deps.agent.reply({
        chatId,
        holonId,
        holonName: 'your personal holon',
        actor,
        text,
        ...(pictures.length ? { pictures } : {}),
        ...(documents.length ? { documents } : {}),
        ...(audio.length ? { audio } : {}),
        ...(turn.quoted ? { quoted: turn.quoted } : {}),
        ...(this.linkCodesEnabled()
          ? {
              linkCode: (scope: LinkCodeScope) =>
                scope === 'person'
                  ? this.issuePersonCode(turn.participant, { inGroup: false })
                  : Promise.resolve(
                      'Group codes are made in the group itself: send /linkcode there.'
                    ),
            }
          : {}),
      });
      return await mark.settle(reply);
    } catch (err) {
      await mark.clear();
      throw err;
    }
  }

  /** In-flight founding of personal holons, per private chat. */
  private readonly foundingPersonal = new Map<string, Promise<string | null>>();

  /**
   * The account's personal holon: its linked Telegram person, else the one
   * founded for it here (founded now, the account seated as its admin).
   */
  async personalHolon(
    participant: ChatParticipant,
    name?: string
  ): Promise<string | null> {
    const key = this.deps.membership.memberKey(participant);
    if (this.deps.linkCodes) {
      try {
        const person = await personOfAccount(
          this.deps.linkCodes,
          this.deps.provider,
          key
        );
        if (person) return person;
      } catch {
        /* unreadable link: the account's own holon */
      }
    }
    const store = this.deps.personal;
    if (!store) return null;
    const chatId = privateChatId(participant);
    const owner: ChatParticipant = { ...participant, admin: true };
    const existing = await store.get(chatId);
    if (existing) {
      this.syncOnce(existing, [owner]);
      return existing.holonId;
    }
    const pending = this.foundingPersonal.get(chatId);
    if (pending) return pending;
    const run = (async () => {
      try {
        const holonName = name?.trim()
          ? `${name.trim()} (personal)`
          : `Personal holon (${this.deps.surface})`;
        const holonId = await this.deps.createHolon(holonName);
        const binding = makeChatBinding({
          provider: this.deps.provider,
          chatId,
          holonId,
          mode: 'created',
          chatName: holonName,
          now: this.now(),
        });
        await store.set(binding);
        this.syncOnce(binding, [owner]);
        this.deps.log?.info('Founded a personal holon', { holon: holonId });
        return holonId;
      } catch (err) {
        this.deps.log?.warn('Could not found a personal holon', {
          error: String(err),
        });
        return null;
      }
    })().finally(() => this.foundingPersonal.delete(chatId));
    this.foundingPersonal.set(chatId, run);
    return run;
  }

  private async groupTurn(
    turn: GroupTurn,
    mark: TurnMark
  ): Promise<ChatReply | null> {
    const command = splitCommand(turn.text);
    if (command) {
      const own = this.commands.get(command.name);
      if (own) return textReply(await own(turn, command.rest));
      if (this.deps.agent.command)
        return this.groupToolCommand(turn, command.name);
    }

    const binding = await this.ensureBinding(
      turn.chatId,
      turn.chatName,
      turn.participants
    );
    if (!binding) {
      if (this.toldUnbound.has(turn.chatId)) return null;
      this.toldUnbound.add(turn.chatId);
      return textReply(this.unboundText());
    }
    this.syncOnce(binding, turn.participants);
    this.report(
      turn.chatId,
      turn.text,
      turn.participant.name ?? turn.senderName ?? undefined
    );

    // Premium before any paid work (speech to text, the model).
    if (
      this.deps.premium &&
      !(await this.deps.premium.allowed(binding.holonId))
    ) {
      const last = this.offered.get(turn.chatId);
      if (last !== undefined && this.now() - last < PREMIUM_OFFER_WINDOW_MS)
        return null;
      this.offered.set(turn.chatId, this.now());
      return textReply(this.deps.premium.offer(binding.holonId));
    }

    // The assistant takes it: the member sees that at once, before the
    // voice note is heard or the photo fetched.
    mark.looking();
    const recent = this.recent.get(turn.chatId);
    const said = await this.whatWasSaid(turn, recent.length > 0);
    if ('reply' in said) return said.reply;
    const { text, audio, pictures, documents } = said;

    return this.deps.agent.reply({
      chatId: turn.chatId,
      holonId: binding.holonId,
      holonName: binding.chatName,
      actor: this.actorOf(turn, Boolean(turn.participant.admin)),
      text,
      ...(pictures.length ? { pictures } : {}),
      ...(documents.length ? { documents } : {}),
      ...(audio.length ? { audio } : {}),
      ...(turn.quoted ? { quoted: turn.quoted } : {}),
      ...(recent.length ? { recent } : {}),
      ...(turn.stillMember ? { stillMember: turn.stillMember } : {}),
      ...(this.linkCodesEnabled() && this.deps.sendPrivate
        ? {
            linkCode: (scope: LinkCodeScope) =>
              scope === 'group'
                ? this.issueGroupCode(turn, { privateOnly: true })
                : this.issuePersonCode(turn.participant, { inGroup: true }),
          }
        : {}),
    });
  }

  /** The person behind a message, as the agent's tools see them. */
  private actorOf(
    turn: Pick<GroupTurn, 'participant' | 'senderName'>,
    isAdmin: boolean
  ): SandboxActor {
    return {
      id: this.deps.membership.memberKey(turn.participant),
      name: turn.participant.name ?? turn.senderName ?? undefined,
      isAdmin,
    };
  }

  /**
   * A typed tool command (`/task Fix the gate`), run at once with no model in
   * between: unknown commands are answered, never guessed at.
   */
  private async toolCommand(
    name: string,
    input: CommandInput
  ): Promise<ChatReply> {
    const reply = await this.deps.agent.command?.(input);
    return reply ?? textReply(this.unknownCommand(name));
  }

  /** A tool command in a group: on the group's holon, free of AI premium. */
  private async groupToolCommand(
    turn: GroupTurn,
    name: string
  ): Promise<ChatReply> {
    const binding = await this.ensureBinding(
      turn.chatId,
      turn.chatName,
      turn.participants
    );
    if (!binding) return textReply(this.unboundText());
    this.syncOnce(binding, turn.participants);
    return this.toolCommand(name, {
      chatId: turn.chatId,
      holonId: binding.holonId,
      holonName: binding.chatName,
      actor: this.actorOf(turn, Boolean(turn.participant.admin)),
      text: turn.text,
      pictures: await turn.pictures?.(),
      stillMember: turn.stillMember,
    });
  }

  private helpInGroup(turn: GroupTurn): string {
    const tools = this.deps.agent.commandHelp?.(
      Boolean(turn.participant.admin)
    );
    return tools ? `${this.groupHelp()}\n${tools}` : this.groupHelp();
  }

  /**
   * The commands the sandbox answers itself in groups. `isCommand` and the
   * dispatch both read this table; anything else is a tool command.
   */
  private readonly commands = new Map<
    string,
    (turn: GroupTurn, arg: string) => string | Promise<string>
  >([
    ['help', turn => this.helpInGroup(turn)],
    ['start', turn => this.helpInGroup(turn)],
    [
      'holon',
      async turn => {
        const binding = await this.deps.bindings.get(turn.chatId);
        return binding
          ? `This group is bound to holon ${this.b(binding.holonId)}${binding.mode === 'created' ? ' (founded for this group)' : ' (linked)'}.`
          : 'This group is not bound to a holon yet.';
      },
    ],
    ['link', (turn, arg) => this.link(turn, arg)],
    [
      'premium',
      async turn => {
        const binding = await this.deps.bindings.get(turn.chatId);
        if (!binding) return this.unboundText();
        if (!this.deps.premium)
          return 'AI premium is not required here: mention me and ask in plain words.';
        return this.deps.premium.describe(binding.holonId);
      },
    ],
    [
      'linkcode',
      (turn, arg) => {
        if (!arg) return this.issueGroupCode(turn);
        if (/^me$/i.test(arg))
          return this.issuePersonCode(turn.participant, { inGroup: true });
        return this.redeemInGroup(turn, arg);
      },
    ],
    [
      'create',
      async turn => {
        if (!turn.isOperator)
          return 'Only the bot operator can found a holon for a group.';
        const current = await this.deps.bindings.get(turn.chatId);
        if (current)
          return `This group is already bound to holon ${this.b(current.holonId)}.`;
        const binding = await this.found(turn.chatId, turn.chatName);
        this.syncOnce(binding, turn.participants);
        return `Founded holon ${this.b(binding.holonId)} for this group.`;
      },
    ],
  ]);

  private async link(turn: GroupTurn, holonId: string): Promise<string> {
    const current = await this.deps.bindings.get(turn.chatId);
    const decision = canLinkHolon({
      holonId,
      actorIsChatAdmin: Boolean(turn.participant.admin),
      actorHolonRole: holonId
        ? await this.deps.membership.holonRole(holonId, turn.participant)
        : null,
      actorIsOperator: turn.isOperator,
      current,
    });
    if (!decision.ok) return this.refusal(decision.refused);
    await this.bind(
      turn.chatId,
      turn.chatName,
      holonId,
      turn.participants,
      this.deps.membership.memberKey(turn.participant)
    );
    return `Linked: this group now works on holon ${this.b(holonId)}.`;
  }

  private async bind(
    chatId: string,
    chatName: string,
    holonId: string,
    participants: ChatParticipant[],
    boundBy?: string
  ): Promise<ChatBinding> {
    const binding = makeChatBinding({
      provider: this.deps.provider,
      chatId,
      holonId,
      mode: 'linked',
      chatName,
      ...(boundBy ? { boundBy } : {}),
      now: this.now(),
    });
    await this.adopt(binding);
    this.syncOnce(binding, participants);
    return binding;
  }

  /** Store a group's new binding and drop what the chat knew of the old holon. */
  private async adopt(binding: ChatBinding): Promise<void> {
    await this.deps.bindings.set(binding);
    this.deps.histories.clear(binding.chatId);
    this.recent.clear(binding.chatId);
    this.synced.delete(binding.chatId);
    this.toldUnbound.delete(binding.chatId);
    this.deps.log?.info('Group linked to an existing holon', {
      holon: binding.holonId,
    });
  }

  private linkCodesEnabled(): boolean {
    return Boolean(this.deps.linkCodes && this.deps.linkSecret);
  }

  private minutes(ttl: { issuedAt: number; expiresAt: number }): number {
    return Math.round((ttl.expiresAt - ttl.issuedAt) / 60000);
  }

  /**
   * /linkcode in a bound group: a group code for its holon, sent privately
   * when possible. `privateOnly` (the agent's request) never shows it in
   * the group: the agent must not see a code.
   */
  private async issueGroupCode(
    turn: GroupTurn,
    opts: { privateOnly?: boolean } = {}
  ): Promise<string> {
    if (!this.linkCodesEnabled())
      return 'Cross-app link codes are not enabled on this bot.';
    const binding = await this.deps.bindings.get(turn.chatId);
    const decision = canIssueLinkCode({
      binding,
      actorIsChatAdmin: Boolean(turn.participant.admin),
      actorHolonRole: binding
        ? await this.deps.membership.holonRole(
            binding.holonId,
            turn.participant
          )
        : null,
      actorIsOperator: turn.isOperator,
    });
    if (!decision.ok || !binding)
      return this.issueRefusal(decision.ok ? 'not-bound' : decision.refused);
    const { code, record } = issueLinkCode({
      scope: 'group',
      binding,
      issuedBy: this.deps.membership.memberKey(turn.participant),
      secret: this.deps.linkSecret!,
      now: this.now(),
      ttlMs: this.deps.linkCodeTtlMs,
    });
    const howTo = `In the other group (WhatsApp, Signal or Telegram), a group admin mentions the bot with: /linkcode ${code} — it works once, for ${this.minutes(record)} minutes.`;
    const sent = this.deps.sendPrivate
      ? await this.deps
          .sendPrivate(
            turn.participant,
            `Link code for holon ${binding.holonId}: ${code}\n${howTo}`
          )
          .catch(() => false)
      : false;
    if (!sent && opts.privateOnly)
      return 'I could not send you a private message, so I did not make a code. Send me a direct message first, then ask again (or use /linkcode yourself).';
    await storeLinkCode(this.deps.linkCodes!, record);
    if (sent) return 'I sent you a one-time link code in a private message.';
    this.deps.log?.info('Link code shown in the group (no private channel)');
    return `One-time link code: ${this.b(code)}\n${howTo} Anyone who sees this code can use it, so use it soon.`;
  }

  /**
   * A personal code: this account, as a person, for a Telegram account to
   * join (or be joined by). From a group (`/linkcode me`, the agent) it goes
   * ONLY in a private message — never in the group, where anyone could
   * redeem it; in a private chat it is simply the answer.
   */
  async issuePersonCode(
    participant: ChatParticipant,
    opts: { inGroup: boolean }
  ): Promise<string> {
    if (!this.linkCodesEnabled())
      return 'Linking accounts is not enabled on this bot.';
    if (opts.inGroup && !this.deps.sendPrivate)
      return 'Send me /linkcode in a private chat to get your personal link code.';
    let issued: ReturnType<typeof issueLinkCode>;
    try {
      issued = issueLinkCode({
        scope: 'person',
        provider: this.deps.provider,
        key: this.deps.membership.memberKey(participant),
        secret: this.deps.linkSecret!,
        now: this.now(),
        ttlMs: this.deps.linkCodeTtlMs,
      });
    } catch (err) {
      this.deps.log?.warn('No personal link code: member has no derived key', {
        error: String(err),
      });
      return 'I cannot link your account: this bot has no key for you yet.';
    }
    const { code, record } = issued;
    const tg = this.telegramName();
    const bot = this.deps.telegramBot?.replace(/^@/, '').trim();
    const where = bot ? `${tg} (https://t.me/${bot})` : tg;
    const text =
      `Your one-time code to link this ${this.deps.surface} account to your Telegram account: ${code}\n` +
      `In Telegram, open a private chat with ${where} and send: /linkcode ${code}\n` +
      `It works once, for ${this.minutes(record)} minutes. Do not share it: whoever sends it links your ${this.deps.surface} account to theirs.\n` +
      `(Started on Telegram instead? Send /linkcode there and send me the code it gives you.)`;
    if (!opts.inGroup) {
      await storeLinkCode(this.deps.linkCodes!, record);
      return text;
    }
    const sent = await this.deps.sendPrivate!(participant, text).catch(
      () => false
    );
    if (!sent) {
      // Never fall back to the group: anyone there could redeem the code.
      this.deps.log?.info(
        'Personal link code not delivered (no private channel)'
      );
      return 'I could not send you a private message, so I did not make a code. Send me a direct message with /linkcode instead.';
    }
    await storeLinkCode(this.deps.linkCodes!, record);
    return `I sent you a private message with a one-time code. Send /linkcode <code> to ${tg} in a private chat on Telegram to link your accounts.`;
  }

  /** /linkcode <code> in a group: a group code binds this group to its holon. */
  private async redeemInGroup(turn: GroupTurn, code: string): Promise<string> {
    if (!this.linkCodesEnabled())
      return 'Cross-app link codes are not enabled on this bot.';
    const result = await redeemHolonLink(this.deps.linkCodes!, {
      code,
      secret: this.deps.linkSecret!,
      presence: {
        scope: 'group',
        provider: this.deps.provider,
        chatId: turn.chatId,
        chatName: turn.chatName,
        actorKey: this.deps.membership.memberKey(turn.participant),
        actorIsChatAdmin: Boolean(turn.participant.admin),
        actorIsOperator: turn.isOperator,
        current: await this.deps.bindings.get(turn.chatId),
      },
      bind: binding => this.adopt(binding),
      seat: async binding => {
        this.syncOnce(binding, turn.participants);
        return turn.participants.map(p => this.deps.membership.memberKey(p));
      },
      now: this.now(),
    });
    if (!result.ok) return this.redeemRefusal(result.refused);
    const seated = await this.deps.membership.botIsAdmin(result.holonId);
    const other =
      result.source === this.deps.provider
        ? 'other group'
        : `${result.source === TELEGRAM_PROVIDER ? 'Telegram' : result.source} group`;
    return (
      `Linked: this group now shares holon ${this.b(result.holonId)} with its ${other}.` +
      (seated
        ? ''
        : " I am not an admin of that holon, so I cannot seat this group's members yet — the operator should run both bots with the same key, or a holon admin can seat this bot.")
    );
  }

  /**
   * A private message from anyone: only `/linkcode` (a personal code, or
   * redeeming one: this account joins a Telegram person), `login <code>`
   * (sign in on the web) and the YES or NO that answers it are answered.
   * Null when it is none of them (the transport decides what else a DM may
   * do).
   */
  async directMessage(turn: DirectTurn): Promise<string | null> {
    const login = parseChatLoginCommand(turn.text);
    if (login !== null) return this.askLogin(turn.participant, login);
    if (this.isLoginAnswer(turn.participant, turn.text))
      return this.answerLogin(turn.participant, turn.text);
    if (!isLinkCodeCommand(turn.text)) return null;
    const arg = turn.text
      .trim()
      .replace(/^[/!]linkcode/i, '')
      .trim();
    if (!arg || /^me$/i.test(arg))
      return this.issuePersonCode(turn.participant, { inGroup: false });
    if (!this.linkCodesEnabled())
      return 'Linking accounts is not enabled on this bot.';
    const membership = this.deps.membership;
    const result = await redeemHolonLink(this.deps.linkCodes!, {
      code: arg,
      secret: this.deps.linkSecret!,
      presence: {
        scope: 'person',
        account: {
          provider: this.deps.provider,
          key: membership.memberKey(turn.participant),
        },
      },
      // Only a bot that is an ambassador of the person's holon can seat there.
      maySeat: holonId => membership.botIsAdmin(holonId),
      seat: (binding, keys) => membership.seatKeys(binding.holonId, keys),
      now: this.now(),
    });
    if (!result.ok) return this.redeemRefusal(result.refused);
    return result.person?.alreadyLinked
      ? `This ${this.deps.surface} account is already linked to your Telegram account.`
      : `Linked: this ${this.deps.surface} account and your Telegram account are now one person — what you do here counts as you on every board. Unlink it any time with /key on Telegram.`;
  }

  /**
   * `login <code>`: this account sent the code a sign-in page showed. The
   * bot asks before it vouches: only a YES from the same account writes the
   * confirmation (sealed: it names the account to nobody but the
   * deployment's servers, and the account is the one its groups know, the
   * same id its member key derives from).
   */
  private async askLogin(
    participant: ChatParticipant,
    code: string
  ): Promise<string> {
    const provider = this.deps.provider;
    if (
      !isChatSurface(provider) ||
      !this.deps.linkCodes ||
      !this.deps.linkSecret ||
      !this.deps.loginSealKey
    )
      return `Signing in with ${this.deps.surface} is not enabled on this bot.`;
    if (!code)
      return 'Send the code your sign-in page shows, like: login K7QM-3XRA';
    const shown = normalizeLinkCode(code);
    if (!shown)
      return 'That is not a sign-in code. Start again on the sign-in page.';
    const now = this.now();
    const recent = (this.logins.get(participant.id) ?? []).filter(
      t => now - t < LOGIN_WINDOW_MS
    );
    if (recent.length >= LOGIN_LIMIT)
      return 'Too many sign-in attempts. Wait a few minutes and start again.';
    recent.push(now);
    this.logins.set(participant.id, recent);
    this.loginAsked.set(participant.id, {
      code: shown,
      until: now + LOGIN_ANSWER_WINDOW_MS,
    });
    // Asked before anything is confirmed: whoever shows that page gets into
    // this account, and a code passed on by someone else is how an account
    // is taken. The person answers with the page in front of them.
    return (
      `Sign in with this ${this.deps.surface} account?\n` +
      `A sign-in page showing the code ${shown} will open your account.\n` +
      `Reply YES only if that page is on your own screen, in front of you now.\n` +
      `If someone else gave you this code, reply NO: they are trying to get into your account.` +
      (this.deps.publishesProfiles
        ? `\nSigning in also makes your ${this.deps.surface} name and photo public on your Holons profile.`
        : '')
    );
  }

  /**
   * Is this private message the answer to a sign-in the bot asked this
   * account to confirm? The transports route it here when it is.
   */
  isLoginAnswer(participant: ChatParticipant, text: string): boolean {
    const asked = this.loginAsked.get(participant.id);
    if (!asked) return false;
    if (this.now() >= asked.until) {
      this.loginAsked.delete(participant.id);
      return false;
    }
    return parseLoginAnswer(text) !== null;
  }

  private async answerLogin(
    participant: ChatParticipant,
    text: string
  ): Promise<string> {
    const asked = this.loginAsked.get(participant.id);
    this.loginAsked.delete(participant.id);
    if (!asked)
      return 'There is no sign-in waiting. Start again on the sign-in page.';
    if (parseLoginAnswer(text) !== true)
      return (
        'Cancelled: nobody was signed in.\n' +
        'Never send a code that someone else gives you.'
      );
    return this.confirmLogin(participant, asked.code);
  }

  /** YES was given: write the sealed confirmation the sign-in page waits for. */
  private async confirmLogin(
    participant: ChatParticipant,
    code: string
  ): Promise<string> {
    const provider = this.deps.provider;
    const db = this.deps.linkCodes;
    const secret = this.deps.linkSecret;
    const sealKey = this.deps.loginSealKey;
    if (!isChatSurface(provider) || !db || !secret || !sealKey)
      return `Signing in with ${this.deps.surface} is not enabled on this bot.`;
    const now = this.now();

    let person: string | null = null;
    try {
      person = await personOfAccount(
        db,
        provider,
        this.deps.membership.memberKey(participant)
      );
    } catch {
      person = null; // signs in as the chat account itself
    }
    const record = await confirmChatLogin({
      code,
      idSecret: secret,
      sealKey,
      grant: {
        ...chatMemberSubject(provider, participant.id),
        ...(person ? { person } : {}),
      },
      now: Math.floor(now / 1000),
    });
    if (!record)
      return 'That is not a sign-in code. Start again on the sign-in page.';
    try {
      await storeChatLogin(db, record);
    } catch (err) {
      this.deps.log?.warn('Sign-in confirmation not stored', {
        error: String(err),
      });
      return 'I could not confirm your sign-in just now. Try again in a minute.';
    }
    this.deps.log?.info('Sign-in confirmed');
    // From here on their chat name and photo may be public (membership.ts).
    const membership = this.deps.membership;
    let shown = false;
    if (this.deps.publishesProfiles) {
      try {
        await markSignedIn(db, secret, membership.memberKey(participant));
        membership.profilesDue();
        shown = true;
      } catch (err) {
        this.deps.log?.warn('Signed-in mark not stored', {
          error: String(err),
        });
      }
    }
    return (
      `Done: go back to the sign-in page, it continues by itself` +
      (person
        ? ' (as your Telegram account, which this one is linked to).'
        : '.') +
      (shown
        ? ` Your ${this.deps.surface} name and photo will show on your public Holons profile.`
        : '')
    );
  }

  private async found(chatId: string, chatName: string): Promise<ChatBinding> {
    const name = holonNameForChat(chatName, `${this.deps.surface} group`);
    const holonId = await this.deps.createHolon(name);
    const binding = makeChatBinding({
      provider: this.deps.provider,
      chatId,
      holonId,
      mode: 'created',
      chatName: name,
      now: this.now(),
    });
    await this.deps.bindings.set(binding);
    this.toldUnbound.delete(chatId);
    this.deps.log?.info('Founded a holon for a group', { holon: holonId });
    return binding;
  }

  /**
   * The group's binding, founding a holon for it on first contact when the
   * automatic founding policy allows (off by default).
   */
  async ensureBinding(
    chatId: string,
    chatName: string,
    participants: ChatParticipant[] = []
  ): Promise<ChatBinding | null> {
    const existing = await this.deps.bindings.get(chatId);
    if (existing) return existing;
    if (!this.policy.enabled) return null;
    const pending = this.creating.get(chatId);
    if (pending) return pending;
    const run = (async () => {
      const decision = autoFoundDecision({
        policy: this.policy,
        adminIds: participants.filter(p => p.admin).flatMap(idsOf),
        foundedLastDay: foundedSince(
          await this.deps.bindings.list(),
          this.now()
        ),
      });
      if (!decision.ok) {
        this.deps.log?.info('Not founding a holon for a new group', {
          reason: decision.refused,
        });
        return null;
      }
      return this.found(chatId, chatName);
    })().finally(() => this.creating.delete(chatId));
    this.creating.set(chatId, run);
    return run;
  }

  /** Sync the roster into the holon once per group (per process). */
  syncOnce(binding: ChatBinding, participants: ChatParticipant[]): void {
    if (this.synced.has(binding.chatId)) return;
    this.synced.add(binding.chatId);
    void this.deps.membership.syncGroup(binding, participants).catch(err => {
      this.synced.delete(binding.chatId);
      this.deps.log?.warn('Membership sync failed', { error: String(err) });
    });
  }

  /** The bot was added to a group: bind it (when allowed) and sync. */
  async groupJoined(
    chatId: string,
    chatName: string,
    participants: ChatParticipant[]
  ): Promise<void> {
    try {
      const binding = await this.ensureBinding(chatId, chatName, participants);
      if (binding) this.syncOnce(binding, participants);
    } catch (err) {
      this.deps.log?.warn('Could not set up a newly joined group', {
        error: String(err),
      });
    }
  }

  /** Participants joined or changed role: re-sync the whole roster. */
  async resync(chatId: string, participants: ChatParticipant[]): Promise<void> {
    const binding = await this.deps.bindings.get(chatId);
    if (!binding) return;
    await this.deps.membership
      .syncGroup(binding, participants)
      .catch(err =>
        this.deps.log?.warn('Membership sync failed', { error: String(err) })
      );
  }

  /** Participants left (or were removed): unseat them one by one. */
  async participantsLeft(
    chatId: string,
    left: ChatParticipant[]
  ): Promise<void> {
    if (!left.length) return;
    const binding = await this.deps.bindings.get(chatId);
    if (!binding) return;
    await this.deps.membership
      .removeParticipants(binding, left)
      .catch(err =>
        this.deps.log?.warn('Could not unseat leavers', { error: String(err) })
      );
  }

  /** The bot left a group: forget its state (the binding stays). */
  forgetChat(chatId: string): void {
    this.deps.histories.clear(chatId);
    this.recent.clear(chatId);
    this.synced.delete(chatId);
    this.toldUnbound.delete(chatId);
  }

  /** Known groups, numbered the same way on every call. */
  private async chats(): Promise<
    Array<KnownChat & { binding: ChatBinding | null }>
  > {
    const bindings = await this.deps.bindings.list();
    const byChat = new Map(bindings.map(b => [b.chatId, b]));
    const known = new Map<string, KnownChat>();
    for (const c of (await this.deps.listChats?.().catch(() => [])) ?? [])
      known.set(c.chatId, c);
    for (const b of bindings)
      if (!known.has(b.chatId))
        known.set(b.chatId, {
          chatId: b.chatId,
          chatName: b.chatName ?? '',
          participants: [],
        });
    return [...known.values()]
      .sort(
        (a, b) =>
          (a.chatName || '').localeCompare(b.chatName || '') ||
          a.chatId.localeCompare(b.chatId)
      )
      .map(c => ({ ...c, binding: byChat.get(c.chatId) ?? null }));
  }

  /** An operator's direct message: the admin surface. */
  async operatorMessage(raw: string): Promise<string> {
    const text = raw.replace(/^[/!]/, '').trim();
    const [verb = '', ...rest] = text.split(/\s+/);
    const cmd = verb.toLowerCase();
    if (cmd === 'groups' || cmd === 'holons' || cmd === 'list') {
      const chats = await this.chats();
      if (!chats.length) return 'I am not in any group yet.';
      const lines = chats.map(
        (c, i) =>
          `${i + 1}. ${c.chatName || 'Unnamed group'} → ${c.binding ? `${this.b(c.binding.holonId)} (${c.binding.mode})` : 'not linked'}`
      );
      return `Groups (${lines.length}):\n${lines.join('\n')}\nUse ${this.b('create <n>')} or ${this.b('link <n> <holon id>')}.`;
    }
    if (cmd === 'premium' || cmd === 'unpremium') {
      const premium = this.deps.premium;
      if (!premium?.grant || !premium.revoke)
        return 'Premium cannot be granted from this bot (no billing key: NOSTR_DERIVATION_SECRET).';
      const chats = await this.chats();
      const n = Number(rest[0]);
      const chat = Number.isInteger(n) && n >= 1 ? chats[n - 1] : undefined;
      if (!chat?.binding)
        return `Which linked group? Send ${this.b('groups')} for the numbers.`;
      const holonId = chat.binding.holonId;
      if (cmd === 'unpremium') {
        const ended = await premium.revoke(
          holonId,
          `operator:${this.deps.provider}`
        );
        return ended
          ? `Ended AI premium for ${chat.chatName || 'that group'}.`
          : `${chat.chatName || 'That group'} had no premium to end.`;
      }
      const arg = (rest[1] ?? 'forever').toLowerCase();
      const days = arg === 'forever' ? null : Number(arg);
      if (
        days !== null &&
        !(Number.isInteger(days) && days > 0 && days <= 3650)
      )
        return `Days must be a whole number (1–3650) or ${this.b('forever')}.`;
      const status = await premium.grant(
        holonId,
        days,
        `operator:${this.deps.provider}`
      );
      return status.active
        ? `${chat.chatName || 'That group'} has AI premium ${status.until ? `until ${new Date(status.until).toISOString().slice(0, 10)}` : 'with no end date'}.`
        : 'Granted, but I cannot read it back yet. Check again in a minute.';
    }
    if (cmd === 'create' || cmd === 'link') {
      const chats = await this.chats();
      const n = Number(rest[0]);
      const chat = Number.isInteger(n) && n >= 1 ? chats[n - 1] : undefined;
      if (!chat)
        return `Which group? Send ${this.b('groups')} for the numbers.`;
      if (cmd === 'create') {
        if (chat.binding)
          return `That group is already bound to ${this.b(chat.binding.holonId)}.`;
        const binding = await this.found(chat.chatId, chat.chatName);
        if (chat.participants.length) this.syncOnce(binding, chat.participants);
        return `Founded holon ${this.b(binding.holonId)} for ${chat.chatName || 'that group'}.`;
      }
      const holonId = rest[1] ?? '';
      const decision = canLinkHolon({
        holonId,
        actorIsChatAdmin: false,
        actorHolonRole: null,
        actorIsOperator: true,
        current: chat.binding,
      });
      if (!decision.ok) return this.refusal(decision.refused);
      await this.bind(chat.chatId, chat.chatName, holonId, chat.participants);
      return `Linked ${chat.chatName || 'that group'} to holon ${this.b(holonId)}.`;
    }
    return (
      `Holons bot admin. Commands: ${this.b('groups')} — groups and their holons · ` +
      `${this.b('create <n>')} — found a holon for group n · ${this.b('link <n> <holon id>')} — bind group n to an existing holon` +
      (this.deps.premium?.grant
        ? ` · ${this.b('premium <n> [days|forever]')} — comp AI premium · ${this.b('unpremium <n>')} — end it.`
        : '.')
    );
  }
}

/**
 * Participants of `before` no longer in `after` (by canonical id or alias).
 */
export function leavers(
  before: ChatParticipant[],
  after: ChatParticipant[]
): ChatParticipant[] {
  const now = new Set(after.flatMap(p => [p.id, ...(p.aliases ?? [])]));
  return before.filter(
    p => ![p.id, ...(p.aliases ?? [])].some(id => now.has(id))
  );
}
