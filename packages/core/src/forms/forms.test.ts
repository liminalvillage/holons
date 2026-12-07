// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  checkAnswers,
  describeAnswers,
  isShown,
  notifyTargets,
  parseFormDefinition,
  publicForm,
} from './index.js';
import { FORM } from './testing.js';

const good = () => ({
  name: ' Ada ',
  email: 'ada@example.org',
  org_type: 'company',
  members: '12',
  teams: '3',
  challenges: ['tools', 'other'],
  challenges_other: 'Suppliers',
  partners: '2',
  partner_names: 'Fablab',
  consent: 'yes',
});

describe('parseFormDefinition', () => {
  it('accepts a form and refuses broken ones', () => {
    expect(parseFormDefinition(FORM).ok).toBe(true);
    expect(parseFormDefinition({ ...FORM, id: '../x' }).ok).toBe(false);
    expect(parseFormDefinition({ ...FORM, sections: [] }).ok).toBe(false);
    expect(parseFormDefinition({ ...FORM, sections: [FORM.sections[1], FORM.sections[1]] }).ok).toBe(false);
    expect(parseFormDefinition({ ...FORM, sections: [{ id: 'a', type: 'slider' }] }).ok).toBe(false);
    expect(parseFormDefinition({ ...FORM, sections: [{ id: 'a', type: 'single_select' }] }).ok).toBe(false);
    expect(parseFormDefinition({ ...FORM, sections: [{ id: 'a', type: 'text', validation: { pattern: '(' } }] }).ok).toBe(false);
  });
});

describe('checkAnswers', () => {
  it('keeps the answers asked, trimmed, with the other text', () => {
    const r = checkAnswers(FORM, { ...good(), extra: 'dropped' });
    expect(r).toEqual({
      ok: true,
      data: {
        name: 'Ada',
        email: 'ada@example.org',
        org_type: 'company',
        members: '12',
        teams: '3',
        challenges: ['tools', 'other'],
        challenges_other: 'Suppliers',
        partners: '2',
        partner_names: 'Fablab',
        consent: 'yes',
      },
    });
  });

  it('drops answers to questions that are not shown', () => {
    const r = checkAnswers(FORM, { ...good(), org_type: 'forming', partners: '0' });
    expect(r.ok && r.data).not.toHaveProperty('teams');
    expect(r.ok && r.data).not.toHaveProperty('partner_names');
  });

  it.each([
    ['a missing required answer', { consent: undefined }, 'consent'],
    ['an unknown option', { org_type: 'empire' }, 'org_type'],
    ['an unknown choice in a list', { challenges: ['tools', 'weather'] }, 'challenges'],
    ['text where a list belongs', { challenges: 'tools' }, 'challenges'],
    ['other without its text', { challenges: ['other'], challenges_other: ' ' }, 'challenges'],
    ['a failed pattern', { email: 'nope' }, 'email'],
    ['a number under its minimum', { members: '0' }, 'members'],
  ])('refuses %s', (_label, over, id) => {
    const r = checkAnswers(FORM, { ...good(), ...over });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors.map((e) => e.id)).toContain(id);
  });

  it('uses the form’s error message', () => {
    const r = checkAnswers(FORM, { ...good(), members: '0' });
    expect(!r.ok && r.errors[0].message).toBe('People: At least 1.');
  });
});

describe('showIf', () => {
  it('reads in, notIn, gte, lte, allEmpty and lists of them', () => {
    const q = (showIf: any) => ({ id: 'q', type: 'text' as const, showIf });
    expect(isShown(q({ field: 'a', in: ['x'] }), { a: ['y', 'x'] })).toBe(true);
    expect(isShown(q({ field: 'a', notIn: ['x'] }), { a: 'x' })).toBe(false);
    expect(isShown(q({ field: 'n', gte: 1 }), { n: '1' })).toBe(true);
    expect(isShown(q({ field: 'n', gte: 1 }), {})).toBe(false);
    expect(isShown(q({ field: 'n', lte: 1 }), { n: '2' })).toBe(false);
    expect(isShown(q({ allEmpty: ['a', 'b'] }), { a: '', b: [] })).toBe(true);
    expect(isShown(q([{ field: 'a', in: ['x'] }, { field: 'n', gte: 5 }]), { a: 'x', n: '4' })).toBe(false);
  });
});

describe('what the public and the team see', () => {
  it('hides who is notified from the public definition', () => {
    const pub = publicForm(FORM);
    expect(pub.metadata).not.toHaveProperty('adminNotification');
    expect(pub.metadata?.title).toBe('Join the pilot');
    expect(FORM.metadata?.adminNotification).toBeDefined();
  });

  it('tells chats then admins, unless switched off', () => {
    expect(notifyTargets(FORM)).toEqual(['-100777', '235114395']);
    expect(notifyTargets({ ...FORM, metadata: { adminNotification: { enabled: false, adminIds: ['1'] } } })).toEqual([]);
    expect(notifyTargets({ ...FORM, metadata: {} })).toEqual([]);
  });

  it('describes answers by section with option labels', () => {
    const r = checkAnswers(FORM, good());
    if (!r.ok) throw new Error('bad fixture');
    expect(describeAnswers(FORM, r.data)).toBe(
      [
        'You\nName: Ada\nEmail: ada@example.org',
        'Organization\nKind: Company\nPeople: 12\nTeams: 3\nSlows them down: Too many tools, Other: Suppliers\nPartners: 2\nWho: Fablab\nConsent: Yes',
      ].join('\n\n'),
    );
  });
});
