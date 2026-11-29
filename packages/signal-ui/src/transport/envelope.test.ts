// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import {
  MENTION_PLACEHOLDER,
  aciOf,
  isAddressedToBot,
  isAudio,
  isImage,
  parseAdminList,
  parseReceive,
  textWithoutBotMentions,
} from './envelope.js';

const BOT = {
  uuid: '99999999-9999-4999-8999-999999999999',
  number: '393510000000',
};
const ADA = '0b1f6e2a-5c3d-4e7f-9a8b-1c2d3e4f5a6b';

function frame(
  dataMessage: Record<string, unknown>,
  extra: Record<string, unknown> = {}
) {
  return {
    account: '+393510000000',
    envelope: {
      sourceUuid: ADA.toUpperCase(),
      sourceNumber: '+393331112223',
      sourceName: 'Ada',
      timestamp: 1,
      dataMessage,
      ...extra,
    },
  };
}

describe('parseReceive', () => {
  it('normalises a group message with mentions, quote and attachments', () => {
    const m = parseReceive(
      frame({
        timestamp: 1700000000000,
        message: `${MENTION_PLACEHOLDER} add a task`,
        groupInfo: { groupId: 'raw==', groupName: 'Orto', type: 'DELIVER' },
        mentions: [
          { uuid: BOT.uuid, number: '+393510000000', start: 0, length: 1 },
        ],
        quote: { id: 5, authorUuid: BOT.uuid },
        attachments: [
          { id: 'a1.jpg', contentType: 'image/jpeg', size: 10 },
          { contentType: 'image/png' },
        ],
      })
    )!;
    expect(m).toMatchObject({
      sourceUuid: ADA,
      sourceNumber: '+393331112223',
      sourceName: 'Ada',
      timestamp: 1700000000000,
      groupId: 'raw==',
      groupUpdate: false,
      quote: { authorUuid: BOT.uuid, authorNumber: null },
      attachments: [
        {
          id: 'a1.jpg',
          contentType: 'image/jpeg',
          size: 10,
          isVoiceNote: false,
        },
      ],
    });
  });

  it('drops receipts, typing, reactions, and senders without an ACI', () => {
    expect(
      parseReceive({ envelope: { sourceUuid: ADA, receiptMessage: {} } })
    ).toBeNull();
    expect(parseReceive(frame({ reaction: { emoji: '👍' } }))).toBeNull();
    expect(
      parseReceive({
        envelope: { sourceNumber: '+39333', dataMessage: { message: 'x' } },
      })
    ).toBeNull();
    expect(parseReceive(null)).toBeNull();
  });

  it('reads edits and group updates', () => {
    const edit = parseReceive({
      envelope: {
        sourceUuid: ADA,
        editMessage: { dataMessage: { message: 'fixed', timestamp: 9 } },
      },
    });
    expect(edit?.text).toBe('fixed');
    const upd = parseReceive(
      frame({ groupInfo: { groupId: 'g', type: 'UPDATE' } })
    );
    expect(upd?.groupUpdate).toBe(true);
  });
});

describe('addressing', () => {
  const base = parseReceive(
    frame({ message: 'hi', groupInfo: { groupId: 'g' } })
  )!;
  it('is addressed by a mention (ACI or number) or a reply to the bot', () => {
    expect(isAddressedToBot(base, BOT)).toBe(false);
    expect(
      isAddressedToBot(
        {
          ...base,
          mentions: [{ uuid: BOT.uuid, number: null, start: 0, length: 1 }],
        },
        BOT
      )
    ).toBe(true);
    expect(
      isAddressedToBot(
        {
          ...base,
          mentions: [
            { uuid: null, number: '+39 351 000 0000', start: 0, length: 1 },
          ],
        },
        { uuid: null, number: BOT.number }
      )
    ).toBe(true);
    expect(
      isAddressedToBot(
        { ...base, quote: { authorUuid: BOT.uuid, authorNumber: null } },
        BOT
      )
    ).toBe(true);
    expect(
      isAddressedToBot(
        {
          ...base,
          mentions: [{ uuid: ADA, number: null, start: 0, length: 1 }],
        },
        BOT
      )
    ).toBe(false);
  });

  it('strips the bot mention and names other mentions', () => {
    const m = {
      ...base,
      text: `${MENTION_PLACEHOLDER} give the gate to ${MENTION_PLACEHOLDER}`,
      mentions: [
        { uuid: BOT.uuid, number: null, start: 0, length: 1 },
        { uuid: ADA, number: null, start: 19, length: 1 },
      ],
    };
    expect(
      textWithoutBotMentions(m, BOT, u => (u === ADA ? 'Ada' : undefined))
    ).toBe('give the gate to @Ada');
  });
});

describe('helpers', () => {
  it('normalises ACIs and the operator list (numbers or ACIs)', () => {
    expect(aciOf(ADA.toUpperCase())).toBe(ADA);
    expect(aciOf('+39333')).toBeNull();
    expect([
      ...parseAdminList(`+39 333 111 2223, ${ADA.toUpperCase()}, nonsense`),
    ]).toEqual(['393331112223', ADA]);
  });
  it('classifies attachments', () => {
    expect(
      isImage({
        id: 'a',
        contentType: 'image/png',
        size: 1,
        isVoiceNote: false,
      })
    ).toBe(true);
    expect(
      isImage({
        id: 'a',
        contentType: 'image/svg+xml',
        size: 1,
        isVoiceNote: false,
      })
    ).toBe(false);
    expect(
      isAudio({ id: 'a', contentType: 'audio/aac', size: 1, isVoiceNote: true })
    ).toBe(true);
  });
});
