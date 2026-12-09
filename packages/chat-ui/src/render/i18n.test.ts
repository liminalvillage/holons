// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { IMAGE_LANGUAGES, imageLanguage, imageText } from './i18n.js';
import { questCardElement } from './questCard.js';
import { boardElement } from './kit.js';

describe('image words', () => {
  it('maps locale tags and falls back to English', () => {
    expect(imageLanguage('it-IT')).toBe('it');
    expect(imageLanguage('pt')).toBe('en');
    expect(imageLanguage(undefined)).toBe('en');
    expect(imageText('xx')('done')).toBe('Done');
  });

  it('fills {vars} and translates every language', () => {
    expect(imageText('it')('completed_on', { date: '7 dic' })).toBe(
      'Completato il 7 dic'
    );
    for (const l of IMAGE_LANGUAGES) {
      const t = imageText(l);
      expect(t('done')).toBeTruthy();
      expect(t('more', { n: 3 })).toContain('3');
    }
  });

  it('translates the quest card', () => {
    const done = questCardElement(
      {
        id: 'q',
        title: 'Potare',
        type: 'task',
        status: 'completed',
        completed_at: '2026-12-07T10:00:00Z',
        initiator: { id: 'a', first_name: 'Ada' },
      },
      { language: 'it' }
    );
    expect(done).toContain('<strong>Fatto</strong>');
    expect(done).toContain('Completato il');
    expect(done).toContain('Compito');
    expect(done).toContain('di <b>Ada</b>');
    const open = questCardElement(
      { id: 'q', title: 'x', status: 'ongoing' },
      { language: 'de' }
    );
    expect(open).toContain('>Offen</span>');
  });

  it('draws a board with rows, escaping text', () => {
    const el = boardElement({
      rootClass: 'status-table-container',
      title: 'Roles <x>',
      rows: [{ title: 'Cook & co', done: true }],
    });
    expect(el).toContain('status-table-container hx');
    expect(el).toContain('Roles &lt;x&gt;');
    expect(el).toContain('hx-row done');
    expect(
      boardElement({ rootClass: 'r', title: 't', rows: [], empty: 'None' })
    ).toContain('class="hx-empty">None<');
  });
});
