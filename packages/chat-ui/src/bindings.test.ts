// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { makeChatBinding } from '@holons/core/sandbox';
import { HolosphereChatBindings } from './bindings.js';
import { memoryStore } from './testing.js';

const PROVIDER = 'whatsapp';
const BINDING_NAMESPACE = '__whatsapp__';

const G1 = '120363000000000001@g.us';
const G2 = '120363000000000002@g.us';

describe('group -> holon binding', () => {
  it('persists bindings in holosphere and reads them back after a restart', async () => {
    const store = memoryStore();
    const a = new HolosphereChatBindings(store, PROVIDER);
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
    const b = new HolosphereChatBindings(store, PROVIDER); // fresh cache
    expect((await b.get(G1))?.holonId).toBe('holon_one');
    expect(await b.get(G2)).toBeNull();
  });

  it('binds each group to exactly one holon (rebinding replaces)', async () => {
    const bindings = new HolosphereChatBindings(memoryStore(), PROVIDER);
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
    const bindings = new HolosphereChatBindings(store, PROVIDER);
    expect(await bindings.get(G1)).toBeNull();
    await expect(bindings.set({ id: 'x' } as never)).rejects.toThrow();
  });

  it('keeps each transport in its own namespace', async () => {
    const store = memoryStore();
    const wa = new HolosphereChatBindings(store, 'whatsapp');
    const sig = new HolosphereChatBindings(store, 'signal');
    await sig.set(
      makeChatBinding({
        provider: 'signal',
        chatId: 'grp',
        holonId: 'holon_sig',
        mode: 'created',
        now: 1,
      })
    );
    expect(store.data.has('__signal__/chatBindings')).toBe(true);
    expect(await wa.get('grp')).toBeNull();
    expect(await wa.list()).toEqual([]);
    await expect(
      wa.set(
        makeChatBinding({
          provider: 'signal',
          chatId: 'x',
          holonId: 'holon_x',
          mode: 'created',
        })
      )
    ).rejects.toThrow();
  });
});
