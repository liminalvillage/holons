// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { makeChatBinding } from '@holons/core/sandbox';
import { memoryStore } from '@holons/chat-ui/testing';
import {
  BINDING_NAMESPACE,
  HolosphereChatBindings,
  PROVIDER,
} from './holonBinding.js';

const G1 = '120363000000000001@g.us';
const G2 = '120363000000000002@g.us';

describe('group -> holon binding', () => {
  it('persists bindings in holosphere and reads them back after a restart', async () => {
    const store = memoryStore();
    const a = new HolosphereChatBindings(store);
    await a.set(
      makeChatBinding({
        provider: PROVIDER,
        chatId: G1,
        holonId: 'holon_one',
        mode: 'created',
        chatName: 'Orto',
        now: 1,
      })
    );
    expect(BINDING_NAMESPACE).toBe('__whatsapp__');
    const b = new HolosphereChatBindings(store); // fresh cache
    expect((await b.get(G1))?.holonId).toBe('holon_one');
    expect(await b.get(G2)).toBeNull();
  });

  it('binds each group to exactly one holon (rebinding replaces)', async () => {
    const bindings = new HolosphereChatBindings(memoryStore());
    await bindings.set(
      makeChatBinding({
        provider: PROVIDER,
        chatId: G1,
        holonId: 'holon_one',
        mode: 'created',
        now: 1,
      })
    );
    await bindings.set(
      makeChatBinding({
        provider: PROVIDER,
        chatId: G2,
        holonId: 'holon_two',
        mode: 'created',
        now: 2,
      })
    );
    await bindings.set(
      makeChatBinding({
        provider: PROVIDER,
        chatId: G1,
        holonId: 'holon_three',
        mode: 'linked',
        now: 3,
      })
    );
    const list = await bindings.list();
    expect(list.map(b => [b.chatId, b.holonId])).toEqual([
      [G2, 'holon_two'],
      [G1, 'holon_three'],
    ]);
  });

  it('ignores malformed or mismatched records', async () => {
    const store = memoryStore();
    await store.put(BINDING_NAMESPACE, 'chatBindings', {
      id: `whatsapp:${G1}`,
      chatId: G1,
      holonId: 'a/b',
    });
    const bindings = new HolosphereChatBindings(store);
    expect(await bindings.get(G1)).toBeNull();
    await expect(bindings.set({ id: 'x' } as never)).rejects.toThrow();
  });
});
