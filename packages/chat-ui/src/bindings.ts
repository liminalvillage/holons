// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Group -> holon binding. A chat group is bound to exactly one holon;
 * everything the bot does in that group operates on the bound holon. The
 * record shape and rules are `@holons/core/sandbox`'s; this class persists
 * them in holosphere (so they survive restarts and redeploys) with an
 * in-memory cache for hot reads — the same pattern as discord-ui. One store
 * per transport (`provider`: 'whatsapp' → `__whatsapp__`, 'signal' →
 * `__signal__`).
 */
import {
  CHAT_BINDINGS_LENS,
  bindingNamespace,
  chatBindingId,
  isChatBinding,
  type ChatBinding,
} from '@holons/core/sandbox';
import type { HoloStore, Log } from './types.js';

/**
 * Lens (in the transport's namespace) of private chats: an account bound to
 * the personal holon the bot founded for it. Kept apart from the groups' lens
 * so nothing that walks the groups (reminders, the operator's list, the
 * founding cap) ever sees a private chat.
 */
export const PERSONAL_HOLONS_LENS = 'personalHolons';

export interface ChatBindingStore {
  get(chatId: string): Promise<ChatBinding | null>;
  set(binding: ChatBinding): Promise<void>;
  list(): Promise<ChatBinding[]>;
}

export class HolosphereChatBindings implements ChatBindingStore {
  private cache = new Map<string, ChatBinding>();
  private readonly namespace: string;

  constructor(
    private readonly holosphere: HoloStore,
    /** Transport id, e.g. 'whatsapp' or 'signal'. */
    readonly provider: string,
    private readonly log?: Log,
    /** Lens of the records: groups by default, `PERSONAL_HOLONS_LENS` for private chats. */
    private readonly lens: string = CHAT_BINDINGS_LENS
  ) {
    this.namespace = bindingNamespace(provider);
  }

  async get(chatId: string): Promise<ChatBinding | null> {
    const cached = this.cache.get(chatId);
    if (cached) return cached;
    try {
      const record = await this.holosphere.get(
        this.namespace,
        this.lens,
        chatBindingId(this.provider, chatId)
      );
      if (isChatBinding(record) && record.chatId === chatId) {
        this.cache.set(chatId, record);
        return record;
      }
    } catch (err) {
      this.log?.warn('Failed to read group binding', { error: String(err) });
    }
    return null;
  }

  async set(binding: ChatBinding): Promise<void> {
    if (!isChatBinding(binding) || binding.provider !== this.provider)
      throw new Error('invalid chat binding');
    await this.holosphere.put(this.namespace, this.lens, binding);
    this.cache.set(binding.chatId, binding);
  }

  async list(): Promise<ChatBinding[]> {
    let records: unknown[] = [];
    try {
      records = await this.holosphere.getAll(this.namespace, this.lens);
    } catch (err) {
      this.log?.warn('Failed to list group bindings', { error: String(err) });
    }
    const out = new Map<string, ChatBinding>();
    for (const r of [...records, ...this.cache.values()]) {
      if (isChatBinding(r) && r.provider === this.provider)
        out.set(r.chatId, r);
    }
    return [...out.values()].sort((a, b) => a.boundAt - b.boundAt);
  }
}
