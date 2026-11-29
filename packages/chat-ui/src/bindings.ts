// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Group -> holon binding. A WhatsApp group is bound to exactly one holon;
 * everything the bot does in that group operates on the bound holon. The
 * record shape and rules are `@holons/core/sandbox`'s; this class persists
 * them in holosphere (so they survive restarts and redeploys) with an
 * in-memory cache for hot reads — the same pattern as discord-ui.
 */
import {
  CHAT_BINDINGS_LENS,
  bindingNamespace,
  chatBindingId,
  isChatBinding,
  type ChatBinding,
} from '@holons/core/sandbox';
import type { HoloStore } from '../types.js';
import type { Log } from '../utils/logger.js';

export const PROVIDER = 'whatsapp';
export const BINDING_NAMESPACE = bindingNamespace(PROVIDER);

export interface ChatBindingStore {
  get(chatId: string): Promise<ChatBinding | null>;
  set(binding: ChatBinding): Promise<void>;
  list(): Promise<ChatBinding[]>;
}

export class HolosphereChatBindings implements ChatBindingStore {
  private cache = new Map<string, ChatBinding>();

  constructor(
    private readonly holosphere: HoloStore,
    private readonly log?: Log
  ) {}

  async get(chatId: string): Promise<ChatBinding | null> {
    const cached = this.cache.get(chatId);
    if (cached) return cached;
    try {
      const record = await this.holosphere.get(
        BINDING_NAMESPACE,
        CHAT_BINDINGS_LENS,
        chatBindingId(PROVIDER, chatId)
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
    if (!isChatBinding(binding)) throw new Error('invalid chat binding');
    await this.holosphere.put(BINDING_NAMESPACE, CHAT_BINDINGS_LENS, binding);
    this.cache.set(binding.chatId, binding);
  }

  async list(): Promise<ChatBinding[]> {
    let records: unknown[] = [];
    try {
      records = await this.holosphere.getAll(
        BINDING_NAMESPACE,
        CHAT_BINDINGS_LENS
      );
    } catch (err) {
      this.log?.warn('Failed to list group bindings', { error: String(err) });
    }
    const out = new Map<string, ChatBinding>();
    for (const r of [...records, ...this.cache.values()]) {
      if (isChatBinding(r) && r.provider === PROVIDER) out.set(r.chatId, r);
    }
    return [...out.values()].sort((a, b) => a.boundAt - b.boundAt);
  }
}
