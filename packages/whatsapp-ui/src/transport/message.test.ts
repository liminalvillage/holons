// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import {
  contextInfoOf,
  extractText,
  isVoiceNote,
  stripBotMentions,
} from './message.js';

describe('message reading', () => {
  it('reads text from plain, extended, captioned and wrapped messages', () => {
    expect(extractText({ conversation: ' hi ' })).toBe('hi');
    expect(extractText({ extendedTextMessage: { text: 'yo' } })).toBe('yo');
    expect(extractText({ imageMessage: { caption: 'look' } })).toBe('look');
    expect(
      extractText({
        ephemeralMessage: {
          message: { viewOnceMessage: { message: { conversation: 'deep' } } },
        },
      })
    ).toBe('deep');
    expect(extractText(null)).toBe('');
  });

  it('finds context info and voice notes', () => {
    const ctx = { mentionedJid: ['1@lid'] };
    expect(
      contextInfoOf({ extendedTextMessage: { text: 'x', contextInfo: ctx } })
    ).toBe(ctx);
    expect(isVoiceNote({ audioMessage: { ptt: true } })).toBe(true);
    expect(isVoiceNote({ conversation: 'x' })).toBe(false);
  });

  it('strips the bot mention tokens', () => {
    expect(
      stripBotMentions('@393515758241 add milk', ['393515758241', '777'])
    ).toBe('add milk');
    expect(stripBotMentions('hey @777, tasks?', ['777'])).toBe('hey , tasks?');
  });
});
