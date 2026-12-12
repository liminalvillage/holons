// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import {
  contextInfoOf,
  extractText,
  documentInfo,
  hasDocument,
  hasImage,
  quotedDocument,
  imageSize,
  isVoiceNote,
  quotedAudio,
  quotedImage,
  quotedInfo,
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

describe('documents', () => {
  it('spots a PDF, its name and size, its caption and mention, and a quoted one', () => {
    const pdf = {
      documentMessage: {
        mimetype: 'application/pdf',
        fileName: ' quote.pdf ',
        fileLength: 4096,
        caption: '@777 keep this',
        contextInfo: { mentionedJid: ['777@lid'] },
      },
    };
    expect(hasDocument(pdf)).toBe(true);
    expect(hasDocument({ documentWithCaptionMessage: { message: pdf } })).toBe(
      true
    );
    expect(documentInfo(pdf)).toEqual({ name: 'quote.pdf', size: 4096 });
    expect(extractText(pdf)).toBe('@777 keep this');
    expect(contextInfoOf(pdf)?.mentionedJid).toEqual(['777@lid']);
    // A spreadsheet is a document too, but not one the bot keeps.
    expect(
      hasDocument({ documentMessage: { mimetype: 'application/vnd.ms-excel' } })
    ).toBe(false);
    expect(documentInfo({ conversation: 'hi' })).toEqual({ size: 0 });

    const reply = {
      extendedTextMessage: {
        text: 'keep this',
        contextInfo: {
          stanzaId: 'abc',
          participant: '111@lid',
          quotedMessage: pdf,
        },
      },
    };
    expect(quotedDocument({ remoteJid: 'g@g.us' }, reply)?.key).toEqual({
      remoteJid: 'g@g.us',
      id: 'abc',
      participant: '111@lid',
      fromMe: false,
    });
    expect(
      quotedDocument({ remoteJid: 'g@g.us' }, { conversation: 'hi' })
    ).toBeNull();
  });
});

describe('photos', () => {
  it('spots a photo, its size, and a quoted photo', () => {
    const photo = { imageMessage: { caption: 'gate', fileLength: 2048 } };
    expect(hasImage(photo)).toBe(true);
    expect(hasImage({ ephemeralMessage: { message: photo } })).toBe(true);
    expect(imageSize(photo)).toBe(2048);
    expect(
      imageSize({ imageMessage: { fileLength: { toNumber: () => 7 } } })
    ).toBe(7);
    expect(hasImage({ conversation: 'hi' })).toBe(false);

    const reply = {
      extendedTextMessage: {
        text: 'add this picture to the task',
        contextInfo: {
          stanzaId: 'abc',
          participant: '111@lid',
          quotedMessage: photo,
        },
      },
    };
    expect(quotedImage({ remoteJid: 'g@g.us' }, reply)).toEqual({
      key: {
        remoteJid: 'g@g.us',
        id: 'abc',
        participant: '111@lid',
        fromMe: false,
      },
      message: photo,
    });
    expect(
      quotedImage({ remoteJid: 'g@g.us' }, { conversation: 'x' })
    ).toBeNull();
  });

  it('reads the replied-to voice note and the quoted text', () => {
    const voiceReply = {
      extendedTextMessage: {
        text: '@bot make a task from this',
        contextInfo: {
          stanzaId: 'V1',
          participant: '123@lid',
          quotedMessage: { audioMessage: { ptt: true, mimetype: 'audio/ogg' } },
        },
      },
    };
    expect(quotedAudio({ remoteJid: 'g@g.us' }, voiceReply)).toEqual({
      key: {
        remoteJid: 'g@g.us',
        id: 'V1',
        participant: '123@lid',
        fromMe: false,
      },
      message: { audioMessage: { ptt: true, mimetype: 'audio/ogg' } },
    });
    expect(quotedImage({ remoteJid: 'g@g.us' }, voiceReply)).toBeNull();

    const textReply = {
      extendedTextMessage: {
        text: '@bot add this',
        contextInfo: {
          stanzaId: 'T1',
          participant: '456@lid',
          quotedMessage: { conversation: 'We need more firewood' },
        },
      },
    };
    expect(quotedInfo(textReply)).toEqual({
      id: 'T1',
      participant: '456@lid',
      text: 'We need more firewood',
    });
    expect(quotedAudio({ remoteJid: 'g@g.us' }, textReply)).toBeNull();
    expect(quotedInfo({ conversation: 'no reply' })).toBeNull();
  });
});
