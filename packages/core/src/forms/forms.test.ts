// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Forms as data: conditions, answer parsing, required fields and summaries,
// on a small form and on the real definitions the bot ships.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  answerText,
  conditionHolds,
  describeAnswers,
  missingFields,
  parseAnswers,
  validateDefinition,
  visibleQuestions,
  type FormDefinition,
} from './index.js';

const form: FormDefinition = {
  id: 'join',
  revision: 1,
  sections: [
    { id: 's1', type: 'section', title: 'You' },
    { id: 'name', type: 'text', label: 'Name', required: true },
    {
      id: 'email',
      type: 'text',
      inputType: 'email',
      label: 'Email',
      required: true,
      validation: { pattern: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$' },
    },
    { id: 's2', type: 'section', title: 'Visit' },
    {
      id: 'kind',
      type: 'single_select',
      label: 'Kind',
      required: true,
      options: [
        { value: 'company', label: 'Company' },
        { value: 'forming', label: 'Still forming' },
      ],
    },
    { id: 'teams', type: 'text', inputType: 'number', label: 'Teams', validation: { min: 0 }, showIf: { field: 'kind', notIn: ['forming'] } },
    { id: 'members', type: 'text', inputType: 'number', label: 'Members', required: true, validation: { min: 1, max: 100000 } },
    { id: 'partners', type: 'text', inputType: 'number', label: 'Partners' },
    { id: 'partner_names', type: 'textarea', label: 'Partners named', showIf: { field: 'partners', gte: 1 } },
    {
      id: 'needs',
      type: 'multi_select',
      label: 'Needs',
      required: true,
      allowOther: true,
      options: [
        { value: 'tools', label: 'Too many tools' },
        { value: 'decisions', label: 'Slow decisions' },
      ],
    },
  ],
};

const fixture = (rel: string) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')) as FormDefinition;

describe('conditionHolds', () => {
  it('reads in, notIn, gte, allEmpty, anyFilled and lists', () => {
    expect(conditionHolds({ field: 'a', in: ['x'] }, { a: ['y', 'x'] })).toBe(true);
    expect(conditionHolds({ field: 'a', notIn: ['x'] }, { a: 'x' })).toBe(false);
    expect(conditionHolds({ field: 'n', gte: 1 }, { n: '2' })).toBe(true);
    expect(conditionHolds({ field: 'n', gte: 1 }, { n: '0' })).toBe(false);
    expect(conditionHolds({ field: 'n', gte: 1 }, {})).toBe(false);
    expect(conditionHolds({ allEmpty: ['a', 'b'] }, { a: '', b: [] })).toBe(true);
    expect(conditionHolds({ anyFilled: ['a', 'b'] }, { b: 'x' })).toBe(true);
    expect(conditionHolds([{ field: 'a', in: ['x'] }, { anyFilled: ['b'] }], { a: 'x' })).toBe(false);
  });

  it('asks a question rather than losing it when the condition is unknown', () => {
    expect(conditionHolds({ weird: true } as never, {})).toBe(true);
  });
});

describe('parseAnswers', () => {
  it('keeps the asked answers in their stored shape and drops the rest', () => {
    const { data, errors } = parseAnswers(form, {
      name: '  Ada ',
      email: 'ada@example.org',
      kind: 'forming',
      teams: '4',
      members: 12,
      needs: ['tools', 'other', 'tools'],
      needs_other: ' Room bookings ',
      secret: 'nope',
    });
    expect(errors).toEqual([]);
    expect(data).toEqual({
      name: 'Ada',
      email: 'ada@example.org',
      kind: 'forming',
      members: '12',
      needs: ['tools', 'other'],
      needs_other: 'Room bookings',
    });
  });

  it('refuses choices a question does not offer, and wrong shapes', () => {
    const { errors } = parseAnswers(form, { kind: 'castle', needs: 'tools', name: { a: 1 } });
    expect(errors.map((e) => e.key).sort()).toEqual(['kind', 'name', 'needs']);
  });

  it('drops an Other text when Other was not chosen', () => {
    const { data } = parseAnswers(form, { needs: ['tools'], needs_other: 'x' });
    expect(data.needs_other).toBeUndefined();
  });
});

describe('hidden answers', () => {
  it('are kept as text and summarized, but never required', () => {
    const def: FormDefinition = {
      sections: [
        { id: 'name', type: 'text', label: 'Name', required: true },
        { id: 'event', type: 'hidden', label: 'Event' },
      ],
    };
    const { data } = parseAnswers(def, { name: 'Ada', event: ' New moon gathering ' });
    expect(data).toEqual({ name: 'Ada', event: 'New moon gathering' });
    expect(missingFields(def, { name: 'Ada' })).toEqual([]);
    expect(describeAnswers(def, data)).toBe('Name: Ada\nEvent: New moon gathering');
  });
});

describe('missingFields', () => {
  const ok = { name: 'Ada', email: 'ada@example.org', kind: 'company', members: '3', needs: ['tools'] };

  it('is empty for a complete form', () => {
    expect(missingFields(form, ok)).toEqual([]);
  });

  it('names required, malformed and out-of-range answers in order', () => {
    expect(missingFields(form, { ...ok, name: ' ', email: 'ada', members: '0', teams: 'many' })).toEqual([
      'name',
      'email',
      'teams',
      'members',
    ]);
  });

  it('does not count Other without its text as an answer', () => {
    expect(missingFields(form, { ...ok, needs: ['other'] })).toEqual(['needs']);
    expect(missingFields(form, { ...ok, needs: ['other'], needs_other: 'Rooms' })).toEqual([]);
  });

  it('skips questions that are not asked', () => {
    expect(visibleQuestions(form, { kind: 'forming' }).map((f) => f.id)).not.toContain('teams');
    expect(missingFields(form, { ...ok, kind: 'forming', teams: 'many' })).toEqual([]);
  });
});

describe('describeAnswers', () => {
  it('writes labels and option labels, a block per section', () => {
    const text = describeAnswers(form, {
      name: 'Ada',
      email: 'ada@example.org',
      kind: 'company',
      members: '3',
      needs: ['decisions', 'other'],
      needs_other: 'Rooms',
    });
    expect(text).toBe(
      'Name: Ada\nEmail: ada@example.org\n\nKind: Company\nMembers: 3\nNeeds: Slow decisions, Other: Rooms',
    );
    expect(answerText(form, { kind: 'forming', teams: '2' }, 'teams')).toBe('');
  });
});

describe('validateDefinition', () => {
  it('accepts a good form and names what is wrong with a bad one', () => {
    expect(validateDefinition(form)).toEqual([]);
    expect(
      validateDefinition({
        sections: [
          { id: 'a', type: 'text' },
          { id: 'a', type: 'dropdown' },
          { id: 'b', type: 'single_select' },
          { id: 'c', type: 'text', showIf: { field: 'zzz', in: ['1'] } },
        ],
      }),
    ).toEqual([
      'duplicate id a',
      'a: unknown type dropdown',
      'duplicate storage key a',
      'b: a select needs options',
      'c: showIf names unknown zzz',
    ]);
  });

  it('accepts the forms the bot ships', () => {
    expect(validateDefinition(fixture('../../../telegram-ui/data/forms/-1003864542239/apply.json'))).toEqual([]);
    expect(validateDefinition(fixture('../../../telegram-ui/data/forms/-1003841848650/pilot.json'))).toEqual([]);
  });
});
