// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import {
  isAddressedToBot,
  isDirectMessageAllowed,
  shouldRespondInGroup,
} from './gating.js';

const bot = { ids: ['393515758241', '777@lid'] };

describe('mention gating', () => {
  it('is addressed when the bot is mentioned by number or by LID', () => {
    expect(
      isAddressedToBot({ mentionedJid: ['393515758241@s.whatsapp.net'] }, bot)
    ).toBe(true);
    expect(isAddressedToBot({ mentionedJid: ['777@lid'] }, bot)).toBe(true);
  });

  it('is addressed when replying to the bot', () => {
    expect(isAddressedToBot({ participant: '777:3@lid' }, bot)).toBe(true);
  });

  it('is not addressed otherwise', () => {
    expect(
      isAddressedToBot(
        { mentionedJid: ['111@lid'], participant: '222@lid' },
        bot
      )
    ).toBe(false);
    expect(isAddressedToBot(null, bot)).toBe(false);
    expect(isAddressedToBot({ mentionedJid: ['777@lid'] }, { ids: [] })).toBe(
      false
    );
  });

  it('answers in groups only when addressed, unless mentions are not required', () => {
    expect(
      shouldRespondInGroup({
        addressed: false,
        requireMention: true,
        fromMe: false,
      })
    ).toBe(false);
    expect(
      shouldRespondInGroup({
        addressed: true,
        requireMention: true,
        fromMe: false,
      })
    ).toBe(true);
    expect(
      shouldRespondInGroup({
        addressed: false,
        requireMention: false,
        fromMe: false,
      })
    ).toBe(true);
    expect(
      shouldRespondInGroup({
        addressed: true,
        requireMention: false,
        fromMe: true,
      })
    ).toBe(false);
  });
});

describe('DM gating', () => {
  const admins = new Set(['393331112223']);
  it('lets operators in by phone digits', () => {
    expect(isDirectMessageAllowed(['393331112223'], admins)).toBe(true);
    expect(isDirectMessageAllowed(['555@lid', '393331112223'], admins)).toBe(
      true
    );
  });
  it('ignores everyone else', () => {
    expect(isDirectMessageAllowed(['393339999999'], admins)).toBe(false);
    expect(isDirectMessageAllowed(['555@lid'], admins)).toBe(false);
    expect(isDirectMessageAllowed([], admins)).toBe(false);
    expect(isDirectMessageAllowed(['393331112223'], new Set())).toBe(false);
  });
});
