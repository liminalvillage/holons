// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { latLngToCell, getResolution } from 'h3-js';
import { applyChangeset } from '../actions/apply.js';
import type { Quest } from '../tasks/types.js';
import { isPublishedNeed } from '../needs/types.js';
import { isOfferRecord } from '../offers/types.js';
import { noteRecordId, candidateToRecord, disclosedHex, disclosedTags } from './record.js';
import { stageCandidates } from './stage.js';
import type { NoteCandidate } from './types.js';

const need: NoteCandidate = {
  kind: 'need',
  title: 'ladder',
  category: 'tools',
  quantity: 1,
  unit: 'one',
  description: 'Private: for the roof at Via Roma 12.',
  tags: ['home', 'tools'],
  noteRef: 'aaaaaaaaaaaaaaaaaaaa',
  origin: { ref: { source: 'vault', id: 'Roof.md' }, line: 3 },
};
const offer: NoteCandidate = {
  kind: 'offer',
  title: 'guitar lessons',
  quantity: 3,
  unit: 'hour',
  mode: 'give',
  tags: [],
  noteRef: 'bbbbbbbbbbbbbbbbbbbb',
  origin: { ref: { source: 'vault', id: 'Skills.md' } },
};
const ctx = { holonId: '235114395', initiator: { id: '235114395', username: 'me' }, now: 1_700_000_000_000 };

describe('candidateToRecord', () => {
  it('builds a need record with a deterministic id and nothing private', () => {
    const r = candidateToRecord(need, ctx);
    expect(isPublishedNeed(r)).toBe(true);
    expect(r.id).toBe(noteRecordId(need));
    expect(r).toMatchObject({ title: 'ladder', category: 'tools', demand: { quantity: 1, unit: 'one' } });
    expect(r.description ?? '').toBe('');
    expect(r.tags ?? []).toEqual([]);
    expect(JSON.stringify(r)).not.toContain('Roof.md');
    expect(JSON.stringify(r)).not.toContain('Via Roma');
  });

  it('builds an offer record with supply and mode', () => {
    const r = candidateToRecord(offer, ctx);
    expect(isOfferRecord(r)).toBe(true);
    expect(r).toMatchObject({ supply: { quantity: 3, unit: 'hour' }, mode: 'give' });
  });

  it('shares description and tags only when the policy says so', () => {
    const r = candidateToRecord(need, { ...ctx, policy: { shareDescription: true, shareTags: ['tools'] } });
    expect(r.description).toBe(need.description);
    expect(r.tags).toEqual(['tools']);
  });

  it('names the agent key to negotiate with, only when given one', () => {
    const key = 'AB'.repeat(32);
    expect(candidateToRecord(offer, { ...ctx, negotiate: key }).negotiate).toBe(key.toLowerCase());
    expect('negotiate' in candidateToRecord(offer, ctx)).toBe(false);
  });
});

describe('disclosure helpers', () => {
  it('filters tags by allowlist', () => {
    expect(disclosedTags(['a', 'B'], { shareTags: ['b'] })).toEqual(['B']);
    expect(disclosedTags(['a'], {})).toEqual([]);
    expect(disclosedTags(['a'], { shareTags: true })).toEqual(['a']);
  });

  it('coarsens a fine hex and drops an invalid one', () => {
    const fine = latLngToCell(45.07, 7.69, 12);
    expect(getResolution(disclosedHex(fine, { maxHexResolution: 7 })!)).toBe(7);
    expect(disclosedHex(fine, {})).toBe(fine);
    expect(disclosedHex('not-a-cell', {})).toBeUndefined();
  });
});

describe('stageCandidates', () => {
  it('stages one creation per candidate, already redacted', () => {
    const set = stageCandidates([need, offer], ctx);
    expect(set.changes.map((c) => [c.action, c.kind, c.lens, c.holon, c.title])).toEqual([
      ['note_need', 'create', 'quests', '235114395', 'Ask for ladder'],
      ['note_offer', 'create', 'quests', '235114395', 'Offer guitar lessons'],
    ]);
    expect(set.changes[0].after.description ?? '').toBe('');
  });

  it('skips records that exist and replaces a restaged preview', () => {
    const first = stageCandidates([need, offer], { ...ctx, existing: new Set([noteRecordId(offer)]) });
    expect(first.changes).toHaveLength(1);
    const again = stageCandidates([{ ...need, quantity: 2 }], ctx, first);
    expect(again.changes).toHaveLength(1);
    expect((again.changes[0].after as any).demand.quantity).toBe(2);
  });

  it('warns about what goes public', () => {
    const [c] = stageCandidates([{ ...offer }], { ...ctx, policy: { shareTags: true } }).changes;
    expect(c.warnings).toContain('No category: matching relies on the title alone.');
    const [n] = stageCandidates([need], { ...ctx, policy: { shareDescription: true, shareTags: true } }).changes;
    expect(n.warnings).toEqual(["The note's text will be public.", '2 tags will be public.']);
  });

  it('writes only what is approved, through applyChangeset', async () => {
    const set = stageCandidates([need, offer], ctx);
    const writes: Array<[string, string, Quest]> = [];
    const out = await applyChangeset(set, new Set([set.changes[1].id]), {
      get: async () => null,
      put: async (holon, lens, record) => {
        writes.push([holon, lens, record]);
        return true;
      },
    });
    expect(out).toEqual([expect.objectContaining({ ok: true })]);
    expect(writes.map(([h, l, r]) => [h, l, r.id])).toEqual([['235114395', 'quests', noteRecordId(offer)]]);
  });
});
