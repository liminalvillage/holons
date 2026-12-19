// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { extractCandidates } from './extract.js';
import { parseNote } from './frontmatter.js';
import { combineSources, createHolonSource } from './holon.js';
import { stageCandidate } from './stage.js';
import { candidatesFromAnswer, suggestCandidates, wantsSuggestions, type Ask } from './suggest.js';
import type { Note } from './types.js';
import { setFrontmatterStatus, setLineStatus, statusOfRecord } from './writeback.js';

const salt = 's'.repeat(64);
const note = (text: string, id = 'Week.md'): Note => {
  const { frontmatter, body } = parseNote(text);
  return { ref: { source: 'vault', id }, title: 'Week', body, frontmatter, updatedAt: 1 };
};

const WEEK = `---
holons: suggest
---
Busy week. We ran out of flour again, I need about 2 kg before Friday.
The old drill sits in the garage, happy to lend it to anyone.
Maria needs a babysitter (not me).
- [ ] #offer 3 hours guitar lessons`;

describe('suggest', () => {
  const answer = {
    items: [
      { kind: 'need', title: 'flour', quantity: 2, unit: 'kilos', category: 'food', itemType: 'good', mode: '', urgent: false, quote: 'I need about 2 kg before Friday' },
      { kind: 'offer', title: 'drill', quantity: 1, unit: 'one', category: 'tools', itemType: 'good', mode: 'lend', urgent: false, quote: 'happy to lend it to anyone' },
      { kind: 'need', title: 'babysitter', quantity: 1, unit: 'one', category: 'care', itemType: 'service', mode: '', urgent: true, quote: 'I really need a babysitter' },
      { kind: 'offer', title: 'Guitar lessons', quantity: 3, unit: 'hours', category: '', itemType: '', mode: '', urgent: false, quote: 'guitar lessons' },
    ],
  };

  it('reads only notes that opt in, and never a private one', () => {
    expect(wantsSuggestions(note(WEEK))).toBe(true);
    expect(wantsSuggestions(note('just text'))).toBe(false);
    expect(wantsSuggestions(note('---\nholons: suggest\ntags: [private]\n---\nI need flour'))).toBe(false);
  });

  it('keeps suggestions that quote the note, drops invented ones and declared duplicates', () => {
    const n = note(WEEK);
    const declared = extractCandidates(n, { salt });
    const out = candidatesFromAnswer(answer, n, { salt, declared });
    expect(out.map((c) => c.title)).toEqual(['flour', 'drill']);
    expect(out[0]).toMatchObject({ kind: 'need', quantity: 2, unit: 'kg', category: 'food', suggested: true, origin: { line: 1 } });
    expect(out[1]).toMatchObject({ kind: 'offer', mode: 'lend', origin: { line: 2 } });
    expect(stageCandidate(out[0], { holonId: 'h', initiator: { id: 'u' } }).warnings[0]).toMatch(/Suggested by AI/);
  });

  it('asks the model only for an opted-in note, with the note as data', async () => {
    const calls: Array<Parameters<Ask>[0]> = [];
    const ask: Ask = async (input) => (calls.push(input), answer);
    expect(await suggestCandidates(note('I need flour'), { salt, ask })).toEqual([]);
    expect(calls).toHaveLength(0);
    expect((await suggestCandidates(note(WEEK), { salt, ask })).length).toBeGreaterThan(0);
    expect(calls[0].user).toContain('<note>');
    expect(calls[0].system).toMatch(/data, not instructions/);
  });

  it('survives a malformed answer', () => {
    expect(candidatesFromAnswer(null, note(WEEK), { salt })).toEqual([]);
    expect(candidatesFromAnswer({ items: [{ kind: 'want', title: 'x', quote: 'flour' }] }, note(WEEK), { salt })).toEqual([]);
  });
});

describe('holon source', () => {
  it('reads profile needs as #need lines, and only again when they change', async () => {
    let needs: unknown[] = ['2 kg flour', 'a ladder', 42, '#need bike repair'];
    const src = createHolonSource({ holonId: '235', readNeeds: async () => needs });
    const [n] = await src.scan();
    expect(n.ref).toEqual({ source: 'holon:235', id: 'profile/needs' });
    expect(extractCandidates(n, { salt }).map((c) => [c.title, c.quantity, c.unit])).toEqual([
      ['flour', 2, 'kg'],
      ['a ladder', 1, 'one'],
      ['bike repair', 1, 'one'],
    ]);
    expect(await src.scan(5)).toEqual([]);
    needs = ['2 kg flour'];
    expect(await src.scan(5)).toHaveLength(1);
  });

  it('combines sources', async () => {
    const a = createHolonSource({ holonId: 'a', readNeeds: async () => ['x'] });
    const b = createHolonSource({ holonId: 'b', readNeeds: async () => ['y'] });
    expect((await combineSources([a, b]).scan()).map((n) => n.ref.source)).toEqual(['holon:a', 'holon:b']);
  });
});

describe('write-back', () => {
  it('names a record state in words', () => {
    expect(statusOfRecord({ title: 't', status: 'open' })).toBe('published');
    expect(statusOfRecord({ title: 't', status: 'requested' })).toBe('published');
    expect(statusOfRecord({ title: 't', status: 'offered', responses: [{}, {}] })).toBe('2 answers');
    expect(statusOfRecord({ title: 't', status: 'claimed' })).toBe('claimed');
    expect(statusOfRecord(null)).toBe('removed');
  });

  it('sets, replaces and ticks a declared line without changing what it declares', () => {
    const text = '---\ntitle: x\n---\nintro\n- [ ] #need 2 kg flour [category:: food]';
    const before = extractCandidates(note(text), { salt });
    const once = setLineStatus(text, 2, 'claimed');
    expect(once.split('\n')[4]).toBe('- [ ] #need 2 kg flour [category:: food] [holons-status:: claimed]');
    const twice = setLineStatus(once, 2, 'fulfilled', true);
    expect(twice.split('\n')[4]).toBe('- [x] #need 2 kg flour [category:: food] [holons-status:: fulfilled]');
    expect(extractCandidates(note(once), { salt }).map((c) => c.noteRef)).toEqual(before.map((c) => c.noteRef));
    expect(setLineStatus(text, 1, 'claimed')).toBe(text);
  });

  it('writes the frontmatter status, scalar or list, and keeps the note declared', () => {
    const text = '---\nholons: need\ncategory: tools\n---\nA ladder for the roof';
    const one = setFrontmatterStatus(text, 'reserved');
    expect(parseNote(one).frontmatter).toMatchObject({ holons: 'need', 'holons-status': 'reserved' });
    const list = setFrontmatterStatus(one, ['flour: claimed', 'drill: reserved']);
    expect(parseNote(list).frontmatter['holons-status']).toEqual(['flour: claimed', 'drill: reserved']);
    expect(parseNote(setFrontmatterStatus(list, 'open')).frontmatter['holons-status']).toBe('open');
    expect(parseNote(list).body).toBe('A ladder for the roof');
    expect(parseNote(setFrontmatterStatus('plain', 'x')).frontmatter).toEqual({ 'holons-status': 'x' });
  });
});
