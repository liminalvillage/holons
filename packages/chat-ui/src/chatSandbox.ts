// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * One group = one holon sandbox: the orchestration every chat transport
 * shares once it knows who spoke, in which group, and that they are a
 * current participant.
 *
 * - commands: /help, /holon, /link <holon id>, /linkcode [code], /create
 *   (rules: `@holons/core/sandbox`)
 * - the group's binding. Founding a holon automatically is off by default
 *   (CHAT_AUTO_CREATE_HOLONS); an unbound group gets one short answer saying
 *   an operator or holon admin has to link it. When automatic founding is
 *   on, the core policy (allowlist, daily cap) decides.
 * - cross-app links: a one-time code issued in a bound group binds a group
 *   on another app to the same holon
 * - one roster sync per group, re-synced on membership changes, leavers unseated
 * - voice notes transcribed (or the member asked for text), photos hosted
 * - the agent turn as the sender, pinned to the bound holon, with a
 *   membership re-check before any write
 * - the operator DM surface: list groups, found or link a holon for one
 *
 * Transports keep what is theirs: ids, gating (what "addressed" means),
 * participant lookup, downloading, sending.
 */
import {
  autoFoundDecision,
  canIssueLinkCode,
  canLinkHolon,
  foundedSince,
  holonNameForChat,
  issueLinkCode,
  linkCodeId,
  makeChatBinding,
  markLinkCodeUsed,
  normalizeLinkCode,
  redeemLinkCode,
  type AutoFoundPolicy,
  type ChatBinding,
  type ChatParticipant,
  type IssueRefusal,
  type LinkRefusal,
  type RedeemRefusal,
} from '@holons/core/sandbox';
import type {
  InboundAudio,
  InboundPicture,
  QuotedContext,
  ReplyInput,
} from './agent.js';
import type { ChatBindingStore } from './bindings.js';
import type { GroupHistories } from './history.js';
import type { LinkCodeStore } from './linkCodes.js';
import { textReply, type ChatReply } from './media/reply.js';
import type { MembershipSync } from './membership.js';
import type { Log, SandboxActor } from './types.js';

/** A group the bot is in, as the operator surface lists it. */
export interface KnownChat {
  chatId: string;
  chatName: string;
  participants: ChatParticipant[];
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
  agent: { reply(input: ReplyInput): Promise<ChatReply> };
  /** Found a holon for a group; returns its id. */
  createHolon(name: string): Promise<string>;
  /** Cross-app link codes (shared store) and the secret their hash is keyed with. */
  linkCodes?: LinkCodeStore;
  linkSecret?: string | null;
  linkCodeTtlMs?: number;
  /** Send a participant a private message; false when it could not go. */
  sendPrivate?: (
    participant: ChatParticipant,
    text: string
  ) => Promise<boolean>;
  /** The groups the bot is in (for the operator surface). */
  listChats?: () => Promise<KnownChat[]>;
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
  /**
   * Voice notes sent with (or quoted by) the message: transcribed and hosted.
   * Supersedes `voice` for the member's own voice note when present.
   */
  audio?: () => Promise<InboundAudio[]>;
  /** The message this one replies to. */
  quoted?: QuotedContext;
  /** Re-check (fresh roster) that the sender is still in the group. */
  stillMember?: () => Promise<boolean>;
}

function idsOf(p: ChatParticipant): string[] {
  return [p.id, ...(p.aliases ?? [])];
}

export class ChatSandbox {
  private readonly synced = new Set<string>();
  private readonly creating = new Map<string, Promise<ChatBinding | null>>();
  /** Unbound groups already told how to get linked (once per process). */
  private readonly toldUnbound = new Set<string>();
  private readonly b: (s: string) => string;
  private readonly policy: AutoFoundPolicy;
  private readonly now: () => number;

  constructor(private readonly deps: ChatSandboxDeps) {
    this.b = deps.bold ?? (s => s);
    this.policy = deps.autoFound ?? { enabled: deps.autoCreate ?? false };
    this.now = deps.now ?? Date.now;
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
    switch (r) {
      case 'unknown-code':
        return 'I do not know that link code. Check it, or ask for a new one.';
      case 'expired':
        return 'That link code has expired. Ask for a new one.';
      case 'used':
        return 'That link code was already used. Ask for a new one.';
      case 'same-chat':
        return 'That code is for linking ANOTHER group to this holon — use it there.';
      case 'not-chat-admin':
        return 'Only a group admin can use a link code here.';
      case 'already-bound':
        return 'This group is already bound to that holon.';
      case 'bound-elsewhere':
        return 'This group is already bound to another holon. Only the bot operator can move it.';
    }
  }

  groupHelp(): string {
    const b = this.b;
    return (
      'I am the Holons assistant for this group. Mention me and ask in plain words — ' +
      '"add a task to fix the gate", "what is on the shopping list?", "show the tasks". ' +
      'Send a photo with your request (or reply to one) to add it to something.\n' +
      `Commands: ${b('/holon')} shows this group's holon · ${b('/link <holon id>')} binds the group to an existing holon (group admin who is also an admin of that holon) · ` +
      `${b('/linkcode')} gives a one-time code to link this holon's group on another app, ${b('/linkcode <code>')} uses it there (group admin).`
    );
  }

  private unboundText(): string {
    return (
      `This group is not linked to a holon yet. The bot operator can set it up, or a group admin who is a holon admin can use ${this.b('/link <holon id>')}; ` +
      `if the community already has a group on another app, its admin can send ${this.b('/linkcode')} there and you reply here with ${this.b('/linkcode <code>')}.`
    );
  }

  /**
   * Handle a group message. Returns what to answer, or null to stay silent.
   */
  async handleGroupMessage(turn: GroupTurn): Promise<ChatReply | null> {
    const command = /^[/!](\w+)\s*(.*)$/s.exec(turn.text);
    if (command) {
      const out = await this.command(
        turn,
        command[1].toLowerCase(),
        command[2].trim()
      );
      if (out !== null) return textReply(out);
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

    const audio = turn.audio ? await turn.audio() : [];
    let text = turn.text;
    const own = audio.find(a => !a.quoted);
    if (!text && own) {
      if ('failed' in own)
        return textReply(
          `I could not understand that voice note (${own.failed}) — please write it as text.`
        );
      text = own.transcript;
    } else if (!text && turn.voice) {
      const heard = await turn.voice();
      if (heard === null)
        return textReply(
          'I cannot listen to voice notes here yet — please write it as text.'
        );
      text = heard;
    }
    const pictures = turn.pictures ? await turn.pictures() : [];
    if (!text && (audio.length || turn.quoted?.text || turn.quoted?.taskId))
      text = '(replied without words: act on what they replied to)';
    if (!text && !pictures.length) return null;

    const actor: SandboxActor = {
      id: this.deps.membership.memberKey(turn.participant),
      name: turn.participant.name ?? turn.senderName ?? undefined,
      isAdmin: Boolean(turn.participant.admin),
    };
    return this.deps.agent.reply({
      chatId: turn.chatId,
      holonId: binding.holonId,
      holonName: binding.chatName,
      actor,
      text,
      ...(pictures.length ? { pictures } : {}),
      ...(audio.length ? { audio } : {}),
      ...(turn.quoted ? { quoted: turn.quoted } : {}),
      ...(turn.stillMember ? { stillMember: turn.stillMember } : {}),
    });
  }

  /** A command's answer, or null when the text is not a command we own. */
  private async command(
    turn: GroupTurn,
    name: string,
    arg: string
  ): Promise<string | null> {
    if (name === 'help' || name === 'start') return this.groupHelp();
    if (name === 'holon') {
      const binding = await this.deps.bindings.get(turn.chatId);
      return binding
        ? `This group is bound to holon ${this.b(binding.holonId)}${binding.mode === 'created' ? ' (founded for this group)' : ' (linked)'}.`
        : 'This group is not bound to a holon yet.';
    }
    if (name === 'link') return this.link(turn, arg);
    if (name === 'linkcode') {
      return arg ? this.redeem(turn, arg) : this.issue(turn);
    }
    if (name === 'create') {
      if (!turn.isOperator)
        return 'Only the bot operator can found a holon for a group.';
      const current = await this.deps.bindings.get(turn.chatId);
      if (current)
        return `This group is already bound to holon ${this.b(current.holonId)}.`;
      const binding = await this.found(turn.chatId, turn.chatName);
      this.syncOnce(binding, turn.participants);
      return `Founded holon ${this.b(binding.holonId)} for this group.`;
    }
    return null;
  }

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
    await this.deps.bindings.set(binding);
    this.deps.histories.clear(chatId);
    this.synced.delete(chatId);
    this.toldUnbound.delete(chatId);
    this.deps.log?.info('Group linked to an existing holon', {
      holon: holonId,
    });
    this.syncOnce(binding, participants);
    return binding;
  }

  /** /linkcode in a bound group: a one-time code, sent privately when possible. */
  private async issue(turn: GroupTurn): Promise<string> {
    if (!this.deps.linkCodes || !this.deps.linkSecret)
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
      binding,
      issuedBy: this.deps.membership.memberKey(turn.participant),
      secret: this.deps.linkSecret,
      now: this.now(),
      ttlMs: this.deps.linkCodeTtlMs,
    });
    await this.deps.linkCodes.put(record);
    const minutes = Math.round((record.expiresAt - record.issuedAt) / 60000);
    const howTo = `In the other group (WhatsApp or Signal), a group admin mentions the bot with: /linkcode ${code} — it works once, for ${minutes} minutes.`;
    if (this.deps.sendPrivate) {
      const sent = await this.deps
        .sendPrivate(
          turn.participant,
          `Link code for holon ${binding.holonId}: ${code}\n${howTo}`
        )
        .catch(() => false);
      if (sent) return 'I sent you a one-time link code in a private message.';
    }
    this.deps.log?.info('Link code shown in the group (no private channel)');
    return `One-time link code: ${this.b(code)}\n${howTo} Anyone who sees this code can use it, so use it soon.`;
  }

  /** /linkcode <code> in another group: bind it to the code's holon. */
  private async redeem(turn: GroupTurn, raw: string): Promise<string> {
    if (!this.deps.linkCodes || !this.deps.linkSecret)
      return 'Cross-app link codes are not enabled on this bot.';
    const code = normalizeLinkCode(raw);
    const record = code
      ? await this.deps.linkCodes.get(linkCodeId(code, this.deps.linkSecret))
      : null;
    const current = await this.deps.bindings.get(turn.chatId);
    const decision = redeemLinkCode({
      record,
      provider: this.deps.provider,
      chatId: turn.chatId,
      current,
      actorIsChatAdmin: Boolean(turn.participant.admin),
      actorIsOperator: turn.isOperator,
      now: this.now(),
    });
    if (!decision.ok || !record)
      return this.redeemRefusal(
        decision.ok ? 'unknown-code' : decision.refused
      );
    const binding = await this.bind(
      turn.chatId,
      turn.chatName,
      decision.holonId,
      turn.participants,
      this.deps.membership.memberKey(turn.participant)
    );
    await this.deps.linkCodes.put(
      markLinkCodeUsed(record, binding.id, this.now())
    );
    const seated = await this.deps.membership.botIsAdmin(decision.holonId);
    return (
      `Linked: this group now shares holon ${this.b(decision.holonId)} with its ${record.sourceProvider === this.deps.provider ? 'other group' : `${record.sourceProvider} group`}.` +
      (seated
        ? ''
        : " I am not an admin of that holon, so I cannot seat this group's members yet — the operator should run both bots with the same key, or a holon admin can seat this bot.")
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
      `${this.b('create <n>')} — found a holon for group n · ${this.b('link <n> <holon id>')} — bind group n to an existing holon.`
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
