// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import { localize, localizeFor, packForEdition, term } from './index.js';

describe('term', () => {
  it('community is the current language', () => {
    expect(term('community', 'quest')).toBe('quest');
    expect(term('community', 'quest', { plural: true })).toBe('quests');
  });
  it('business renames the jargon', () => {
    expect(term('business', 'quest')).toBe('task');
    expect(term('business', 'hologram', { plural: true })).toBe('linked items');
    expect(term('business', 'lunation')).toBe('cycle');
    expect(term('business', 'ambassador')).toBe('admin');
    expect(term('business', 'flow', { plural: true })).toBe('budgets');
    expect(term('business', 'holon')).toBe('organization');
    expect(term('business', 'link', { capitalize: true })).toBe('Invite');
    expect(term('business', 'appreciation')).toBe('kudos');
  });
});

describe('localize', () => {
  it('is the identity for community', () => {
    const s = 'Create a quest in the holon.';
    expect(localize(s, 'community')).toBe(s);
  });
  it('rewrites whole words, plural and case aware', () => {
    expect(localize('Create a quest in the holon; list Quests and holons.', 'business')).toBe(
      'Create a task in the organization; list Tasks and organizations.',
    );
    expect(localize('Add appreciation to a hologram', 'business')).toBe('Add kudos to a linked item');
  });
  it('does not touch substrings or ordinary words like link', () => {
    expect(localize('questionnaire, holonic, click the link', 'business')).toBe(
      'questionnaire, holonic, click the link',
    );
  });
  it('leaves commands, handles and URL paths alone', () => {
    expect(localize('Use /quests or https://x.io/quests for quests', 'business')).toBe(
      'Use /quests or https://x.io/quests for tasks',
    );
  });
  it('fixes the article before introduced vowel sounds', () => {
    expect(localize('Join a holon as an ambassador, or a hologram', 'business')).toBe(
      'Join an organization as an admin, or a linked item',
    );
  });
  it('localizeFor maps editions to packs', () => {
    expect(packForEdition('org')).toBe('business');
    expect(packForEdition('community')).toBe('community');
    expect(localizeFor('quest', 'org')).toBe('task');
  });
});
