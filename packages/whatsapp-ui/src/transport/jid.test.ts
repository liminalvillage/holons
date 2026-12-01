// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import {
  idsOf,
  isGroupJid,
  parseJid,
  parsePhoneList,
  personId,
  phoneDigits,
  toChatParticipant,
} from './jid.js';

describe('jid helpers', () => {
  it('parses users, devices and servers', () => {
    expect(parseJid('393515758241:12@s.whatsapp.net')).toEqual({
      user: '393515758241',
      server: 's.whatsapp.net',
      device: 12,
    });
    expect(parseJid('1203630@g.us')).toEqual({
      user: '1203630',
      server: 'g.us',
    });
    expect(parseJid('nope')).toBeNull();
    expect(isGroupJid('1203630@g.us')).toBe(true);
    expect(isGroupJid('39351@s.whatsapp.net')).toBe(false);
  });

  it('folds phone JIDs to digits and LIDs to <id>@lid', () => {
    expect(personId('393515758241:3@s.whatsapp.net')).toBe('393515758241');
    expect(personId('987654321:4@lid')).toBe('987654321@lid');
    expect(personId('1203630@g.us')).toBeNull();
    expect(
      idsOf(
        '39333111222@s.whatsapp.net',
        null,
        '555@lid',
        '39333111222:2@s.whatsapp.net'
      )
    ).toEqual(['39333111222', '555@lid']);
  });

  it('normalizes E.164 numbers and admin lists', () => {
    expect(phoneDigits('+39 351 575 8241')).toBe('393515758241');
    expect(phoneDigits('0039 351 5758241')).toBe('393515758241');
    expect(phoneDigits('12')).toBeNull();
    expect([...parsePhoneList('+39 333 1112223, +44 7700 900123;bad')]).toEqual(
      ['393331112223', '447700900123']
    );
  });

  it('maps a Baileys participant to a core participant, LID first', () => {
    expect(
      toChatParticipant({
        id: '555@lid',
        phoneNumber: '39333111222@s.whatsapp.net',
        admin: 'superadmin',
        notify: 'Ada',
      })
    ).toEqual({
      id: '555@lid',
      aliases: ['39333111222'],
      admin: true,
      name: 'Ada',
    });
    expect(
      toChatParticipant({ id: '39333111222@s.whatsapp.net', admin: null })
    ).toEqual({ id: '39333111222', admin: false });
    expect(toChatParticipant({ id: 'garbage' })).toBeNull();
  });
});
