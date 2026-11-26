// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import {
  EVENT_ENVELOPE_OVERHEAD,
  EventTooLargeError,
  MAX_EVENT_BYTES,
  assertEventSize,
  assertRecordFitsEvent,
  jsonByteSize,
} from './eventGuard.js';
import { writeWithIdentity } from './write.js';

describe('eventGuard', () => {
  it('measures UTF-8 bytes, not characters', () => {
    expect(jsonByteSize('é')).toBe(4); // "é" = quotes + 2 bytes
  });

  it('accepts small records and rejects ones that cannot fit with the envelope', () => {
    expect(() => assertRecordFitsEvent({ id: '1', title: 'hi' })).not.toThrow();
    const edge = { t: 'x'.repeat(MAX_EVENT_BYTES - EVENT_ENVELOPE_OVERHEAD) }; // + JSON wrapper pushes it over
    expect(() => assertRecordFitsEvent(edge, 'h/quests')).toThrow(EventTooLargeError);
  });

  it('gives a clear, actionable message', () => {
    try {
      assertRecordFitsEvent({ t: 'x'.repeat(70_000) }, 'h/quests');
    } catch (e: any) {
      expect(e.message).toMatch(/too large to publish \(h\/quests\)/);
      expect(e.message).toMatch(/relay limit is 65536/);
      expect(e.message).toMatch(/Blossom/);
      expect(e.size).toBeGreaterThan(70_000);
    }
  });

  it('checks a serialized event directly', () => {
    expect(() => assertEventSize({ content: 'x'.repeat(MAX_EVENT_BYTES) })).toThrow(EventTooLargeError);
    expect(() => assertEventSize({ content: 'ok' })).not.toThrow();
  });

  it('writeWithIdentity refuses an oversized record before put() runs', async () => {
    const put = vi.fn();
    const hs: any = { put };
    await expect(
      writeWithIdentity(hs, 'holon1', 'quests', { id: 'a', description: 'x'.repeat(80_000) }),
    ).rejects.toBeInstanceOf(EventTooLargeError);
    expect(put).not.toHaveBeenCalled();
    await expect(writeWithIdentity(hs, 'holon1', 'quests', { id: 'a' })).resolves.toBe(true);
    expect(put).toHaveBeenCalledOnce();
  });
});
