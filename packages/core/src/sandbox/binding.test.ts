// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import {
  bindingNamespace,
  canLinkHolon,
  chatBindingId,
  holonNameForChat,
  isBindableHolonId,
  isChatBinding,
  makeChatBinding,
} from './index.js';

const JID = '120363012345678901@g.us';

describe('chat bindings', () => {
  it('ids are stable, provider-scoped and never addresses', () => {
    expect(chatBindingId('whatsapp', JID)).toBe(`whatsapp:${JID}`);
    expect(chatBindingId('WhatsApp', 'a/b')).toBe('whatsapp:a_b');
    expect(() => chatBindingId('whatsapp', ' ')).toThrow();
    expect(bindingNamespace('whatsapp')).toBe('__whatsapp__');
  });

  it('builds a valid record and tidies the chat name', () => {
    const b = makeChatBinding({ provider: 'whatsapp', chatId: JID, holonId: 'holon_x', mode: 'created', chatName: '  Orto \n comune ', now: 5 });
    expect(b).toEqual({ id: `whatsapp:${JID}`, provider: 'whatsapp', chatId: JID, holonId: 'holon_x', mode: 'created', chatName: 'Orto comune', boundAt: 5 });
    expect(isChatBinding(b)).toBe(true);
    expect(isChatBinding({ ...b, holonId: 'a/b' })).toBe(false);
    expect(isChatBinding({ ...b, mode: 'stolen' })).toBe(false);
    expect(() => makeChatBinding({ provider: 'whatsapp', chatId: JID, holonId: '', mode: 'linked' })).toThrow();
  });

  it('only one-token, non-system ids are bindable', () => {
    expect(isBindableHolonId('holon_abc')).toBe(true);
    expect(isBindableHolonId('-1001234')).toBe(true);
    for (const bad of ['', ' holon', 'a b', 'a/b', '__whatsapp__', 42, null]) expect(isBindableHolonId(bad)).toBe(false);
  });

  it('names a founded holon after the chat, with a fallback', () => {
    expect(holonNameForChat('Casa  Comune')).toBe('Casa Comune');
    expect(holonNameForChat('')).toBe('WhatsApp group');
    expect(holonNameForChat('x'.repeat(200))).toHaveLength(80);
  });
});

describe('canLinkHolon', () => {
  const base = { holonId: 'holon_x', actorIsChatAdmin: true, actorHolonRole: 'admin' as const, actorIsOperator: false };

  it('takes a chat admin who is also an admin of the target holon', () => {
    expect(canLinkHolon(base)).toEqual({ ok: true });
  });

  it('refuses a chat admin who is not an admin of the target holon', () => {
    expect(canLinkHolon({ ...base, actorHolonRole: 'member' })).toEqual({ ok: false, refused: 'not-holon-admin' });
    expect(canLinkHolon({ ...base, actorHolonRole: null })).toEqual({ ok: false, refused: 'not-holon-admin' });
  });

  it('refuses a holon admin who is not a chat admin', () => {
    expect(canLinkHolon({ ...base, actorIsChatAdmin: false })).toEqual({ ok: false, refused: 'not-chat-admin' });
  });

  it('lets a bot operator link, and refuses bad or unchanged targets', () => {
    expect(canLinkHolon({ ...base, actorIsChatAdmin: false, actorHolonRole: null, actorIsOperator: true })).toEqual({ ok: true });
    expect(canLinkHolon({ ...base, holonId: 'a/b' })).toEqual({ ok: false, refused: 'bad-holon-id' });
    const current = makeChatBinding({ provider: 'whatsapp', chatId: JID, holonId: 'holon_x', mode: 'created' });
    expect(canLinkHolon({ ...base, current })).toEqual({ ok: false, refused: 'already-bound' });
  });
});
