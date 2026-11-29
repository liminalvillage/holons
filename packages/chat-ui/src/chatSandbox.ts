// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * One group = one holon sandbox: the orchestration every chat transport
 * shares once it knows who spoke, in which group, and that they are a
 * current participant.
 *
 * - commands: /help, /holon, /link <holon id> (rules: `@holons/core/sandbox`)
 * - the group's binding — or a holon founded for it on first contact
 * - one roster sync per group, re-synced on membership changes, leavers unseated
 * - voice notes transcribed (or the member asked for text), photos hosted
 * - the agent turn as the sender, pinned to the bound holon
 * - the operator DM surface (which groups are bound to which holons)
 *
 * Transports keep what is theirs: ids, gating (what "addressed" means),
 * participant lookup, downloading, sending.
 */
import {
  canLinkHolon,
  holonNameForChat,
  makeChatBinding,
  type ChatBinding,
  type ChatParticipant,
  type LinkRefusal,
} from '@holons/core/sandbox';
import type { InboundPicture, ReplyInput } from './agent.js';
import type { ChatBindingStore } from './bindings.js';
import type { GroupHistories } from './history.js';
import { textReply, type ChatReply } from './media/reply.js';
import type { MembershipSync } from './membership.js';
import type { Log, SandboxActor } from './types.js';

export interface ChatSandboxDeps {
  /** Transport id in binding records ('whatsapp', 'signal'). */
  provider: string;
  /** Name people know the app by ("WhatsApp", "Signal"). */
  surface: string;
  /** How the transport emphasises a word (`*x*` on WhatsApp; plain on Signal). */
  bold?: (s: string) => string;
  autoCreate: boolean;
  bindings: ChatBindingStore;
  histories: GroupHistories;
  membership: MembershipSync;
  agent: { reply(input: ReplyInput): Promise<ChatReply> };
  /** Found a holon for a group; returns its id. */
  createHolon(name: string): Promise<string>;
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
  /** The sender is a bot operator (may /link any holon). */
  isOperator: boolean;
  /** The request, the bot's own mention removed. */
  text: string;
  /** Present for a voice note: its transcript, or null when it cannot be heard. */
  voice?: () => Promise<string | null>;
  /** Photos sent with (or quoted by) the message, hosted. */
  pictures?: () => Promise<InboundPicture[]>;
}

export class ChatSandbox {
  private readonly synced = new Set<string>();
  private readonly creating = new Map<string, Promise<ChatBinding | null>>();
  private readonly b: (s: string) => string;

  constructor(private readonly deps: ChatSandboxDeps) {
    this.b = deps.bold ?? (s => s);
  }

  private refusal(r: LinkRefusal): string {
    switch (r) {
      case 'not-chat-admin':
        return 'Only a group admin can link this group to a holon.';
      case 'not-holon-admin':
        return `You need to be an admin of that holon to link it here (your ${this.deps.surface} key is not seated as admin there). Ask a holon admin, or the bot operator.`;
      case 'bad-holon-id':
        return 'That does not look like a holon id.';
      case 'already-bound':
        return 'This group is already bound to that holon.';
    }
  }

  groupHelp(): string {
    const b = this.b;
    return (
      'I am the Holons assistant for this group. Mention me and ask in plain words — ' +
      '"add a task to fix the gate", "what is on the shopping list?", "who owes what?". ' +
      'Send a photo with your request to add it to something.\n' +
      `Commands: ${b('/holon')} shows this group's holon · ${b('/link <holon id>')} binds the group to an existing holon (group admin who is also an admin of that holon).`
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

    const binding = await this.ensureBinding(turn.chatId, turn.chatName);
    if (!binding)
      return textReply(
        `This group is not linked to a holon yet. A group admin can link one with ${this.b('/link <holon id>')}.`
      );
    this.syncOnce(binding, turn.participants);

    let text = turn.text;
    if (!text && turn.voice) {
      const heard = await turn.voice();
      if (heard === null)
        return textReply(
          'I cannot listen to voice notes here yet — please write it as text.'
        );
      text = heard;
    }
    const pictures = turn.pictures ? await turn.pictures() : [];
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
    if (name === 'link') {
      const current = await this.deps.bindings.get(turn.chatId);
      const decision = canLinkHolon({
        holonId: arg,
        actorIsChatAdmin: Boolean(turn.participant.admin),
        actorHolonRole: arg
          ? await this.deps.membership.holonRole(arg, turn.participant)
          : null,
        actorIsOperator: turn.isOperator,
        current,
      });
      if (!decision.ok) return this.refusal(decision.refused);
      const binding = makeChatBinding({
        provider: this.deps.provider,
        chatId: turn.chatId,
        holonId: arg,
        mode: 'linked',
        chatName: turn.chatName,
        boundBy: this.deps.membership.memberKey(turn.participant),
      });
      await this.deps.bindings.set(binding);
      this.deps.histories.clear(turn.chatId);
      this.synced.delete(turn.chatId);
      this.deps.log?.info('Group linked to an existing holon', { holon: arg });
      this.syncOnce(binding, turn.participants);
      return `Linked: this group now works on holon ${this.b(arg)}.`;
    }
    return null;
  }

  /** The group's binding, founding a holon for it on first contact. */
  async ensureBinding(
    chatId: string,
    chatName: string
  ): Promise<ChatBinding | null> {
    const existing = await this.deps.bindings.get(chatId);
    if (existing) return existing;
    if (!this.deps.autoCreate) return null;
    const pending = this.creating.get(chatId);
    if (pending) return pending;
    const run = (async () => {
      const name = holonNameForChat(chatName);
      const holonId = await this.deps.createHolon(name);
      const binding = makeChatBinding({
        provider: this.deps.provider,
        chatId,
        holonId,
        mode: 'created',
        chatName: name,
      });
      await this.deps.bindings.set(binding);
      this.deps.log?.info('Founded a holon for a new group', {
        holon: holonId,
      });
      return binding;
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

  /** The bot was added to a group: bind it (founding a holon) and sync. */
  async groupJoined(
    chatId: string,
    chatName: string,
    participants: ChatParticipant[]
  ): Promise<void> {
    try {
      const binding = await this.ensureBinding(chatId, chatName);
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
  }

  /** An operator's direct message: the admin surface. */
  async operatorMessage(raw: string): Promise<string> {
    const text = raw.toLowerCase().replace(/^[/!]/, '').trim();
    if (text === 'groups' || text === 'holons' || text === 'list') {
      const bindings = await this.deps.bindings.list();
      const lines = bindings.map(
        b =>
          `• ${b.chatName ?? 'Unnamed group'} → ${this.b(b.holonId)} (${b.mode})`
      );
      return lines.length
        ? `Bound groups (${lines.length}):\n${lines.join('\n')}`
        : 'No groups are bound yet.';
    }
    return `Holons bot admin. Commands: ${this.b('groups')} — groups and the holons they are bound to · ${this.b('help')}.`;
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
