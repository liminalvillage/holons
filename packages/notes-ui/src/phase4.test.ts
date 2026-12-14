// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createMarkdownSource, suggestCandidates, type Ask } from '@holons/core/notes';
import type { Quest } from '@holons/core/tasks';
import { createBridge } from './bridge.js';
import { nodeVaultFs } from './fs.js';
import { freshState } from './state.js';
import { createWriteBack } from './writeback.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'holons-notes-p4-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const DIARY = `---
holons: suggest
---
We ran out of flour, I need 2 kg before Friday.
- [ ] #offer 3 hours guitar lessons
`;

function setup(answer: unknown) {
  const fs = nodeVaultFs(dir);
  const state = freshState();
  const store = new Map<string, Quest>();
  let asked = 0;
  const ask: Ask = async () => (asked++, answer);
  const bridge = createBridge({
    source: createMarkdownSource(fs),
    state,
    save: async () => {},
    ports: {
      existingIds: async () => new Set(store.keys()),
      publish: async (_h, r) => (store.set(String(r.id), r), true),
    },
    record: { holonId: 'h', initiator: { id: 'u' } },
    suggest: (note, declared) => suggestCandidates(note, { salt: state.salt, ask, declared }),
    now: () => Date.now(),
  });
  const writeBack = createWriteBack({ fs, state, save: async () => {}, read: async (id) => store.get(id) ?? null });
  return { fs, state, store, bridge, writeBack, asked: () => asked };
}

const flour = { items: [{ kind: 'need', title: 'flour', quantity: 2, unit: 'kg', category: 'food', itemType: 'good', mode: '', urgent: false, quote: 'I need 2 kg before Friday' }] };

describe('AI suggestions in the bridge', () => {
  it('proposes what the model reads beside what the note declares, and asks once per text', async () => {
    await writeFile(join(dir, 'Diary.md'), DIARY);
    const s = setup(flour);
    await s.bridge.scan();
    expect(s.bridge.pending().map((c) => c.after.title).sort()).toEqual(['flour', 'guitar lessons']);
    expect(s.bridge.pending().find((c) => c.after.title === 'flour')!.warnings[0]).toMatch(/Suggested by AI/);
    expect(s.asked()).toBe(1);

    // Touched but not changed (a status written back): no second call.
    s.state.lastScan = 0;
    await writeFile(join(dir, 'Diary.md'), DIARY.replace('lessons', 'lessons [holons-status:: published]'));
    await s.bridge.scan();
    expect(s.asked()).toBe(1);
  });

  it('a failing model leaves the declared lines alone', async () => {
    await writeFile(join(dir, 'Diary.md'), DIARY);
    const s = setup(null);
    const failing = createBridge({
      source: createMarkdownSource(s.fs),
      state: s.state,
      save: async () => {},
      ports: { existingIds: async () => new Set(), publish: async () => true },
      record: { holonId: 'h', initiator: { id: 'u' } },
      suggest: async () => {
        throw new Error('rate limited');
      },
    });
    const report = await failing.scan();
    expect(report.suggestFailed).toBe(1);
    expect(failing.pending().map((c) => c.after.title)).toEqual(['guitar lessons']);
  });
});

describe('write-back', () => {
  it('writes each status where the record was declared, and only when it changed', async () => {
    await writeFile(join(dir, 'Diary.md'), DIARY);
    await writeFile(join(dir, 'Ladder.md'), '---\nholons: need\ncategory: tools\n---\nFor the roof.\n');
    const s = setup(flour);
    await s.bridge.scan();
    await s.bridge.approve(s.bridge.pending().map((c) => c.id));
    expect(Object.values(s.state.published).map((p) => [p.title, !!p.suggested]).sort()).toEqual([
      ['Ladder', false],
      ['flour', true],
      ['guitar lessons', false],
    ]);

    expect(await s.writeBack()).toEqual({ written: 2, busy: 0 });
    const diary = await readFile(join(dir, 'Diary.md'), 'utf8');
    expect(diary).toContain('- [ ] #offer 3 hours guitar lessons [holons-status:: published]');
    expect(diary).toContain('holons-status:\n  - "flour: published"');
    expect(await readFile(join(dir, 'Ladder.md'), 'utf8')).toContain('holons-status: "published"');
    expect(await s.writeBack()).toEqual({ written: 0, busy: 0 });

    // The offer is given away: its line is ticked.
    const id = Object.keys(s.state.published).find((k) => s.state.published[k].title === 'guitar lessons')!;
    s.store.set(id, { ...s.store.get(id)!, status: 'fulfilled' });
    await s.writeBack();
    expect(await readFile(join(dir, 'Diary.md'), 'utf8')).toContain('- [x] #offer 3 hours guitar lessons [holons-status:: fulfilled]');

    // Nothing new is proposed from the rewritten notes.
    await s.bridge.scan();
    expect(s.bridge.pending()).toEqual([]);
  });

  it('never overwrites a note edited in the meantime', async () => {
    await writeFile(join(dir, 'Ladder.md'), '---\nholons: need\n---\nx\n');
    const fs = nodeVaultFs(dir);
    expect(await fs.write('Ladder.md', 'new', 'not what is there')).toBe(false);
    expect(await readFile(join(dir, 'Ladder.md'), 'utf8')).toBe('---\nholons: need\n---\nx\n');
    await expect(fs.write('../escape.md', 'x', '')).rejects.toThrow(/outside/);
  });
});
