// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { createMarkdownSource } from '@holons/core/notes';
import type { Quest } from '@holons/core/tasks';
import { createBridge, type BridgePorts } from './bridge.js';
import { freshState, type BridgeState } from './state.js';

function vault(files: Record<string, { text: string; mtime: number }>) {
  return createMarkdownSource({
    list: async () => Object.entries(files).map(([path, f]) => ({ path, mtime: f.mtime })),
    read: async (path) => files[path].text,
  });
}

function setup(files: Record<string, { text: string; mtime: number }>, opts: { failPublish?: boolean } = {}) {
  const published: Array<[string, Quest]> = [];
  const saves: BridgeState[] = [];
  let clock = 100;
  const ports: BridgePorts = {
    existingIds: async () => new Set(published.map(([, r]) => String(r.id))),
    publish: async (holon, record) => {
      if (opts.failPublish) return false;
      published.push([holon, record]);
      return true;
    },
  };
  const state = freshState();
  const bridge = createBridge({
    source: vault(files),
    state,
    save: async (s) => void saves.push(structuredClone(s)),
    ports,
    record: { holonId: 'h1', initiator: { id: 'u1' } },
    now: () => clock,
  });
  return { bridge, state, published, saves, files, tick: (t: number) => (clock = t) };
}

describe('createBridge', () => {
  it('proposes what notes declare and publishes nothing on its own', async () => {
    const { bridge, published, saves } = setup({ 'a.md': { text: '- #need 2 kg flour\n- #offer jam\n', mtime: 50 } });
    const r = await bridge.scan();
    expect(r).toEqual({ notes: 1, proposed: 2, dropped: 0 });
    expect(bridge.pending().map((c) => c.title)).toEqual(['Ask for flour', 'Offer jam']);
    expect(published).toEqual([]);
    expect(saves.at(-1)!.pending.changes).toHaveLength(2);
  });

  it('publishes only what is approved, and forgets it from pending', async () => {
    const { bridge, published } = setup({ 'a.md': { text: '- #need flour\n- #offer jam\n', mtime: 50 } });
    await bridge.scan();
    const [need] = bridge.pending();
    const out = await bridge.approve([need.id]);
    expect(out).toEqual([expect.objectContaining({ id: need.id, ok: true })]);
    expect(published.map(([h, r]) => [h, r.title])).toEqual([['h1', 'flour']]);
    expect(bridge.pending().map((c) => c.title)).toEqual(['Offer jam']);
  });

  it('keeps a proposal whose publish failed', async () => {
    const { bridge } = setup({ 'a.md': { text: '- #need flour\n', mtime: 50 } }, { failPublish: true });
    await bridge.scan();
    const out = await bridge.approve(bridge.pending().map((c) => c.id));
    expect(out[0].ok).toBe(false);
    expect(bridge.pending()).toHaveLength(1);
  });

  it('never proposes a dismissed item again', async () => {
    const { bridge, files, tick } = setup({ 'a.md': { text: '- #need flour\n', mtime: 50 } });
    await bridge.scan();
    expect(await bridge.dismiss(bridge.pending().map((c) => c.id))).toBe(1);
    files['a.md'] = { text: '- #need flour\n- #need eggs\n', mtime: 150 };
    tick(200);
    await bridge.scan();
    expect(bridge.pending().map((c) => c.title)).toEqual(['Ask for eggs']);
  });

  it('does not propose again what is already published', async () => {
    const { bridge, files, tick } = setup({ 'a.md': { text: '- #need flour\n', mtime: 50 } });
    await bridge.scan();
    await bridge.approve(bridge.pending().map((c) => c.id));
    files['a.md'] = { text: '- #need flour\n', mtime: 150 };
    tick(200);
    await bridge.scan();
    expect(bridge.pending()).toEqual([]);
  });

  it('rescans only changed notes and drops what a changed note no longer says', async () => {
    const { bridge, files, tick } = setup({
      'a.md': { text: '- #need flour\n', mtime: 50 },
      'b.md': { text: '- #offer jam\n', mtime: 50 },
    });
    await bridge.scan();
    files['a.md'] = { text: '- #need sugar\n', mtime: 150 };
    tick(200);
    const r = await bridge.scan();
    expect(r).toEqual({ notes: 1, proposed: 1, dropped: 1 });
    expect(bridge.pending().map((c) => c.title).sort()).toEqual(['Ask for sugar', 'Offer jam']);
  });

  it('refreshes a proposal when its note changes the amount', async () => {
    const { bridge, files, tick } = setup({ 'a.md': { text: '- #need 1 kg flour\n', mtime: 50 } });
    await bridge.scan();
    files['a.md'] = { text: '- #need 3 kg flour\n', mtime: 150 };
    tick(200);
    const r = await bridge.scan();
    expect(r).toEqual({ notes: 1, proposed: 1, dropped: 0 });
    expect(bridge.pending()).toHaveLength(1);
    expect((bridge.pending()[0].after as any).demand.quantity).toBe(3);
  });
});
