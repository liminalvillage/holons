// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REMINDER_GRACE_MS,
  dueReminders,
  isReminderSettled,
  reminderVerdict,
  settleReminder,
} from './operations.js';
import {
  CHAT_NOTICES_LENS,
  deleteChatNotice,
  isChatNotice,
  joinNoticeId,
  listChatNotices,
  saveChatNotice,
  staleNotices,
  startNoticeId,
  type ChatNotice,
} from './notices.js';
import type { Reminder, SchedulerDB } from './types.js';

const NOW = '2026-03-10T12:00:00.000Z';
const r = (over: Partial<Reminder> = {}): Reminder => ({
  id: 'r1',
  holonId: 'H',
  text: 'water the plants',
  fireAt: '2026-03-10T11:59:00.000Z',
  ...over,
});

describe('reminder delivery', () => {
  it('delivers a due reminder within the grace', () => {
    expect(reminderVerdict(r(), NOW)).toBe('deliver');
    expect(reminderVerdict(r({ fireAt: '2026-03-10T12:01:00.000Z' }), NOW)).toBe('wait');
    expect(reminderVerdict(r({ fireAt: 'garbage' }), NOW)).toBe('wait');
  });

  it('marks a reminder missed past the grace (default 24 h)', () => {
    expect(DEFAULT_REMINDER_GRACE_MS).toBe(86_400_000);
    expect(reminderVerdict(r({ fireAt: '2026-03-09T11:59:00.000Z' }), NOW)).toBe('missed');
    expect(reminderVerdict(r({ fireAt: '2026-03-09T12:00:00.000Z' }), NOW)).toBe('deliver');
    expect(reminderVerdict(r({ fireAt: '2026-03-10T11:00:00.000Z' }), NOW, 30 * 60_000)).toBe('missed');
  });

  it('a settled one-shot is never due again', () => {
    const sent = settleReminder(r(), 'delivered', NOW, 'botpk');
    expect(sent).toMatchObject({ deliveredAt: NOW, deliveredBy: 'botpk', fireAt: r().fireAt });
    expect(isReminderSettled(sent)).toBe(true);
    expect(reminderVerdict(sent, NOW)).toBe('settled');
    expect(dueReminders([sent, r({ id: 'r2' })], NOW).map(x => x.id)).toEqual(['r2']);
    const missed = settleReminder(r(), 'missed', NOW);
    expect(missed.missedAt).toBe(NOW);
    expect(missed.deliveredAt).toBeUndefined();
    expect(reminderVerdict(missed, NOW)).toBe('settled');
  });

  it('a recurring reminder moves to its next future fire time instead', () => {
    const next = settleReminder(
      r({ frequency: 'daily', fireAt: '2026-03-01T09:00:00.000Z' }),
      'missed',
      NOW
    );
    expect(next.fireAt).toBe('2026-03-11T09:00:00.000Z');
    expect(next.deliveredAt).toBeUndefined();
    expect(next.missedAt).toBeUndefined();
    expect(reminderVerdict(next, NOW)).toBe('wait');
  });
});

describe('chat notices', () => {
  it('ids are stable and key-safe', () => {
    expect(startNoticeId(42, '2026-03-10T12:00:00.000Z')).toBe('start_42_2026-03-10T120000000Z');
    expect(startNoticeId('42', '2026-03-10T12:00:00.000Z')).toBe(startNoticeId(42, '2026-03-10T12:00:00.000Z'));
    expect(joinNoticeId('ABCDEF')).toBe('join_abcdef');
  });

  it('only old start notices are stale', () => {
    const now = Date.parse(NOW);
    const notices: ChatNotice[] = [
      { id: 'a', kind: 'start', at: '2026-03-01T00:00:00.000Z' },
      { id: 'b', kind: 'start', at: '2026-03-09T00:00:00.000Z' },
      { id: 'c', kind: 'join', at: '2025-01-01T00:00:00.000Z', asked: 1 },
    ];
    expect(staleNotices(notices, now)).toEqual(['a']);
  });

  it('persists in the chatnotices lens of the holon', async () => {
    const rows = new Map<string, unknown>();
    const db: SchedulerDB = {
      async get() {
        return null;
      },
      async getAll(holon, lens) {
        return [...rows.entries()]
          .filter(([k]) => k.startsWith(`${holon}/${lens}/`))
          .map(([, v]) => v);
      },
      async put(holon, lens, value) {
        rows.set(`${holon}/${lens}/${(value as { id: string }).id}`, value);
      },
      async delete(holon, lens, key) {
        rows.delete(`${holon}/${lens}/${key}`);
      },
    };
    await saveChatNotice(db, 'H', { id: 'x', kind: 'start', at: NOW, ref: '1' });
    rows.set(`H/${CHAT_NOTICES_LENS}/junk`, { id: 'junk' });
    rows.set(`H/${CHAT_NOTICES_LENS}/gone`, { id: 'gone', kind: 'join', at: NOW, _deleted: true });
    const read = await listChatNotices(db, 'H');
    expect([...read.keys()]).toEqual(['x']);
    expect(isChatNotice(read.get('x'))).toBe(true);
    await deleteChatNotice(db, 'H', 'x');
    expect((await listChatNotices(db, 'H')).size).toBe(0);
  });
});
