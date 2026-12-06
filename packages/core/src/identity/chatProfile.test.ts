// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import {
  CHAT_NAME_SOURCE,
  chatNameParts,
  chatProfileContent,
  chatProfileDue,
  chatProfileEvent,
  chatProfileFingerprint,
  planChatProfile,
} from './chatProfile.js';
import type { ProfileMeta } from './profiles.js';

const PK = 'a'.repeat(64);
const PIC = 'https://blossom.example/abc.jpg';

describe('chatNameParts', () => {
  it('splits at the first whitespace and trims', () => {
    expect(chatNameParts('  Ada   Lovelace King ')).toEqual({ first_name: 'Ada', last_name: 'Lovelace King' });
    expect(chatNameParts('Bo')).toEqual({ first_name: 'Bo' });
  });

  it('drops symbol-only words at the edges', () => {
    expect(chatNameParts('🌻 Maria Rossi 🌻')).toEqual({ first_name: 'Maria', last_name: 'Rossi' });
  });

  it('has no name for empty, emoji-only, or a phone number', () => {
    expect(chatNameParts('')).toBeNull();
    expect(chatNameParts(undefined)).toBeNull();
    expect(chatNameParts('🌻🌻 ✨')).toBeNull();
    expect(chatNameParts('+39 333 111 2223')).toBeNull();
  });
});

describe('chatProfileContent', () => {
  it('names the whole name, and carries an https picture', () => {
    expect(chatProfileContent({ first_name: 'Ada', last_name: 'L', picture: PIC })).toEqual({
      name: 'Ada L',
      display_name: 'Ada L',
      picture: PIC,
    });
    expect(chatProfileContent({ first_name: 'Ada', picture: 'javascript:x' })).toEqual({ name: 'Ada', display_name: 'Ada' });
    expect(chatProfileContent({ picture: PIC })).toBeNull();
  });
});

describe('planChatProfile', () => {
  it('writes a new record with the split name, marked as the chat’s', () => {
    const plan = planChatProfile({ pubkey: PK, chatName: 'Ada Lovelace', picture: PIC });
    expect(plan.record).toEqual({
      id: PK,
      first_name: 'Ada',
      last_name: 'Lovelace',
      nameSource: CHAT_NAME_SOURCE,
      chatName: 'Ada Lovelace',
      picture: PIC,
      chatPicture: PIC,
    });
    expect(plan.content).toEqual({ name: 'Ada Lovelace', display_name: 'Ada Lovelace', picture: PIC });
  });

  it('follows a renamed chat name when the bot wrote the old one', () => {
    const record = { id: PK, first_name: 'Ada', nameSource: 'chat', chatName: 'Ada' };
    const plan = planChatProfile({ pubkey: PK, chatName: 'Ada King', record });
    expect(plan.record).toMatchObject({ first_name: 'Ada', last_name: 'King', chatName: 'Ada King' });
  });

  it('adopts a pre-marker bot record (whole chat name in first_name)', () => {
    const record = { id: PK, first_name: 'Ada Lovelace' };
    const plan = planChatProfile({ pubkey: PK, chatName: 'Ada Lovelace', record });
    expect(plan.record).toMatchObject({ first_name: 'Ada', last_name: 'Lovelace', nameSource: 'chat' });
  });

  it('never overwrites a name the member set (or edited since)', () => {
    const own = { id: PK, first_name: 'Augusta', last_name: 'King' };
    expect(planChatProfile({ pubkey: PK, chatName: 'Ada', record: own }).record).toBeNull();
    const edited = { id: PK, first_name: 'Augusta', nameSource: 'chat', chatName: 'Ada' };
    expect(planChatProfile({ pubkey: PK, chatName: 'Ada L', record: edited }).record).toBeNull();
    expect(planChatProfile({ pubkey: PK, chatName: 'Ada L', record: edited }).content?.display_name).toBe('Augusta');
  });

  it('is a no-op when nothing changed, and never creates an empty record', () => {
    const first = planChatProfile({ pubkey: PK, chatName: 'Bo', picture: PIC }).record;
    expect(planChatProfile({ pubkey: PK, chatName: 'Bo', picture: PIC, record: first }).record).toBeNull();
    expect(planChatProfile({ pubkey: PK, chatName: '🌻' }).record).toBeNull();
  });

  it('sets, replaces and removes only the picture the bot set', () => {
    const mine = { id: PK, first_name: 'Bo', picture: PIC, chatPicture: PIC };
    const next = planChatProfile({ pubkey: PK, picture: 'https://b.example/new.jpg', record: mine }).record;
    expect(next).toMatchObject({ picture: 'https://b.example/new.jpg', chatPicture: 'https://b.example/new.jpg' });
    const hidden = planChatProfile({ pubkey: PK, picture: null, record: mine }).record;
    expect(hidden?.picture).toBeUndefined();
    expect(hidden?.chatPicture).toBeUndefined();
    const theirs = { id: PK, first_name: 'Bo', picture: 'https://own.example/me.png' };
    expect(planChatProfile({ pubkey: PK, picture: PIC, record: theirs }).record).toBeNull();
    expect(planChatProfile({ pubkey: PK, picture: undefined, record: mine }).record).toBeNull();
  });
});

describe('chatProfileDue', () => {
  it('is due when never checked, changed, or stale', () => {
    expect(chatProfileDue(undefined, 'a|', 0)).toBe(true);
    expect(chatProfileDue({ fingerprint: 'a|', at: 0 }, 'b|', 10)).toBe(true);
    expect(chatProfileDue({ fingerprint: 'a|', at: 0 }, 'a|', 10, 100)).toBe(false);
    expect(chatProfileDue({ fingerprint: 'a|', at: 0 }, 'a|', 100, 100)).toBe(true);
  });

  it('fingerprints name and picture', () => {
    expect(chatProfileFingerprint({ name: 'A', display_name: 'A', picture: PIC })).toBe(`A|${PIC}`);
  });
});

describe('chatProfileEvent', () => {
  const content = { name: 'Ada L', display_name: 'Ada L', picture: PIC };
  const meta = (raw: Record<string, unknown>): ProfileMeta => ({ pubkey: PK, createdAt: 1, raw });

  it('publishes a fresh kind 0 when the key has none', () => {
    const ev = chatProfileEvent(undefined, content, 42);
    expect(ev).toMatchObject({ kind: 0, created_at: 42, tags: [] });
    expect(JSON.parse(ev!.content)).toEqual(content);
  });

  it('keeps fields another client set, and an existing handle', () => {
    const ev = chatProfileEvent(meta({ name: 'ada', lud16: 'ada@pay', display_name: 'Old' }), content, 5);
    expect(JSON.parse(ev!.content)).toEqual({ name: 'ada', lud16: 'ada@pay', display_name: 'Ada L', picture: PIC });
  });

  it('is null when the relays already say it', () => {
    expect(chatProfileEvent(meta({ name: 'x', display_name: 'Ada L', picture: PIC }), content, 5)).toBeNull();
  });

  it('never removes a picture when the chat gives none', () => {
    const ev = chatProfileEvent(meta({ display_name: 'Old', picture: 'https://o/p.png' }), { name: 'Ada L', display_name: 'Ada L' }, 5);
    expect(JSON.parse(ev!.content).picture).toBe('https://o/p.png');
  });
});
