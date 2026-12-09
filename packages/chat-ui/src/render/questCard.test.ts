// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { questCardElement } from './questCard.js';

const base = { id: 'q1', title: 'Throw the garbage', status: 'ongoing' };

describe('questCardElement', () => {
  it('shows a date-only `when` as the day, with no time', () => {
    const card = questCardElement({ ...base, when: '2026-12-06' });
    expect(card).toContain('Dec 6<');
    expect(card).not.toMatch(/Dec \d+, \d/);
  });

  it('keeps the time for a timestamped `when`', () => {
    const card = questCardElement({ ...base, when: '2026-12-07T21:00:00' });
    expect(card).toMatch(/Dec 7, 0?9:00\sPM/);
  });

  it('lists participants by name and escapes text', () => {
    const card = questCardElement({
      ...base,
      title: '<b>x</b>',
      participants: [{ id: 'a', first_name: 'Roberto', last_name: 'Valenti' }],
    });
    expect(card).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(card).toContain('qc-person');
    expect(card).toContain('Roberto');
  });

  it('marks a completed task as done: banner, ticked title, completion day', () => {
    const card = questCardElement({
      ...base,
      status: 'completed',
      completed_at: '2026-12-08T16:20:00Z',
    });
    expect(card).toContain('tone-done');
    expect(card).toContain('class="qc-banner"');
    expect(card).toContain('<strong>Done</strong>');
    expect(card).toContain('Completed Dec 8');
    expect(card).not.toContain('class="qc-status"');
  });

  it('says Open without people and In progress with them', () => {
    expect(questCardElement(base)).toContain('>Open</span>');
    const taken = questCardElement({ ...base, participants: [{ id: 'a' }] });
    expect(taken).toContain('>In progress</span>');
    expect(taken).not.toContain('class="qc-banner"');
  });

  it('uses no emoji (chat bot images may lack an emoji font)', () => {
    const card = questCardElement({
      ...base,
      type: 'event',
      description: 'x',
      when: '2026-12-06',
      appreciation: [{ id: 'b', first_name: 'Ada' }],
    });
    expect(card).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
