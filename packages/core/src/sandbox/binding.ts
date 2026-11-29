// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Chat → holon bindings. Every group chat a Holons bot sits in is bound to
// exactly one holon: either a holon the bot founded for it (named after the
// chat) or an existing holon an admin linked explicitly. The record shape,
// its id and the rules for who may (re)bind live here; persisting it is the
// UI's job (it holds the HoloSphere instance).

/** How a chat came to be bound. */
export type BindingMode = 'created' | 'linked';

export interface ChatBinding {
  /** Record id: `<provider>:<chatId>` (see `chatBindingId`). */
  id: string;
  /** Transport, e.g. `whatsapp`. */
  provider: string;
  /** The transport's chat id (a WhatsApp group JID, say). */
  chatId: string;
  holonId: string;
  mode: BindingMode;
  /** The chat's name when it was bound. */
  chatName?: string;
  /** Pubkey of the member who linked it (linked bindings). */
  boundBy?: string;
  /** Epoch ms. */
  boundAt: number;
}

/** Namespace (holon slot) under which a provider's bindings are stored. */
export function bindingNamespace(provider: string): string {
  return `__${slug(provider)}__`;
}

/** Lens holding the bindings inside `bindingNamespace(provider)`. */
export const CHAT_BINDINGS_LENS = 'chatBindings';

function slug(s: string): string {
  return String(s ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_') || 'chat';
}

/** Stable record id for a chat's binding. Never contains `/` (an address separator). */
export function chatBindingId(provider: string, chatId: string): string {
  const id = String(chatId ?? '').trim();
  if (!id) throw new Error('chatBindingId: a chat id is required');
  return `${slug(provider)}:${id.replace(/\//g, '_')}`;
}

/** A holon id a chat may be bound to: non-empty, one token, not an address. */
export function isBindableHolonId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const v = value.trim();
  return v.length > 0 && v.length <= 128 && v === value && !/[\s/]/.test(v) && !v.startsWith('__');
}

export function isChatBinding(value: unknown): value is ChatBinding {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<ChatBinding>;
  return (
    typeof v.id === 'string' &&
    typeof v.provider === 'string' &&
    typeof v.chatId === 'string' &&
    isBindableHolonId(v.holonId) &&
    (v.mode === 'created' || v.mode === 'linked') &&
    typeof v.boundAt === 'number'
  );
}

export function makeChatBinding(input: {
  provider: string;
  chatId: string;
  holonId: string;
  mode: BindingMode;
  chatName?: string;
  boundBy?: string;
  now?: number;
}): ChatBinding {
  if (!isBindableHolonId(input.holonId)) throw new Error(`not a holon id: '${input.holonId}'`);
  const binding: ChatBinding = {
    id: chatBindingId(input.provider, input.chatId),
    provider: slug(input.provider),
    chatId: input.chatId,
    holonId: input.holonId,
    mode: input.mode,
    boundAt: input.now ?? Date.now(),
  };
  const name = holonNameForChat(input.chatName ?? '', '');
  if (name) binding.chatName = name;
  if (input.boundBy) binding.boundBy = input.boundBy;
  return binding;
}

/** Name for a holon founded for a chat: the chat's subject, tidied, or a fallback. */
export function holonNameForChat(subject: string, fallback = 'WhatsApp group'): string {
  const name = String(subject ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return name || fallback;
}

export type LinkRefusal = 'not-chat-admin' | 'not-holon-admin' | 'bad-holon-id' | 'already-bound';

/**
 * Whether a chat member may link this chat to an existing holon. Linking
 * hands the whole chat the run of that holon, so it takes BOTH: being an
 * admin of the chat, and being an admin of the target holon (their derived
 * key seated as admin there) — or being one of the bot's operators. Without
 * the second condition any stranger could add the bot to a group and link
 * someone else's holon id.
 */
export function canLinkHolon(input: {
  holonId: unknown;
  actorIsChatAdmin: boolean;
  actorHolonRole: 'admin' | 'member' | null;
  actorIsOperator: boolean;
  current?: ChatBinding | null;
}): { ok: true } | { ok: false; refused: LinkRefusal } {
  if (!isBindableHolonId(input.holonId)) return { ok: false, refused: 'bad-holon-id' };
  if (input.current && input.current.holonId === input.holonId) return { ok: false, refused: 'already-bound' };
  if (!input.actorIsChatAdmin && !input.actorIsOperator) return { ok: false, refused: 'not-chat-admin' };
  if (input.actorHolonRole !== 'admin' && !input.actorIsOperator) return { ok: false, refused: 'not-holon-admin' };
  return { ok: true };
}
