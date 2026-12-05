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
    expect(card).toContain('participant-name');
    expect(card).toContain('Roberto');
  });
});
