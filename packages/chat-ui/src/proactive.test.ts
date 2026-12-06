// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import { makeChatBinding, type ChatBinding } from '@holons/core/sandbox';
import type { ChatNotice, Reminder } from '@holons/core/scheduler';
import type { JoinRequest } from '@holons/core/holons';
import type { Quest } from '@holons/core/tasks';
import {
  PROACTIVE_HISTORY_PROMPT,
  ProactiveRunner,
  type ProactiveOps,
} from './proactive.js';
import type { ChatReply } from './media/reply.js';
import { loadChatConfig } from './runtime/chatConfig.js';

const NOW = Date.parse('2026-03-10T09:00:30.000Z');
const PK = 'a'.repeat(64);

const bind = (chatId: string, holonId: string): ChatBinding =>
  makeChatBinding({ provider: 'whatsapp', chatId, holonId, mode: 'linked' });

/** One shared in-memory holon store: two runners over it are two bots. */
function world() {
  const reminders = new Map<string, Map<string, Reminder>>();
  const notices = new Map<string, Map<string, ChatNotice>>();
  const quests = new Map<string, Quest[]>();
  const joins = new Map<string, JoinRequest[]>();
  const failing = new Set<string>();
  const of = <T>(m: Map<string, Map<string, T>>, h: string) => {
    if (!m.has(h)) m.set(h, new Map());
    return m.get(h)!;
  };
  const ops: ProactiveOps = {
    botPubkey: 'bot',
    async reminders(h) {
      if (failing.has(h)) throw new Error('relay down');
      return [...of(reminders, h).values()];
    },
    async saveReminder(r) {
      of(reminders, r.holonId).set(r.id, r);
    },
    async quests(h) {
      if (failing.has(h)) throw new Error('relay down');
      return quests.get(h) ?? [];
    },
    async notices(h) {
      if (failing.has(h)) throw new Error('relay down');
      return new Map(of(notices, h));
    },
    async saveNotice(h, n) {
      of(notices, h).set(n.id, n);
    },
    async deleteNotice(h, id) {
      of(notices, h).delete(id);
    },
    async joinRequests(h) {
      return joins.get(h) ?? [];
    },
    async describeApplicant(_h, r) {
      return { name: r.reason || 'Someone', dna: 'acknowledged' };
    },
  };
  return { reminders, notices, quests, joins, failing, ops, of };
}

function runner(
  w: ReturnType<typeof world>,
  bindings: ChatBinding[],
  opts: {
    now?: () => number;
    send?: (c: string, r: ChatReply) => Promise<boolean>;
  } = {}
) {
  const sent: Array<{ chatId: string; reply: ChatReply }> = [];
  const record = vi.fn();
  const r = new ProactiveRunner({
    bindings: { list: async () => bindings },
    ops: w.ops,
    send:
      opts.send ??
      (async (chatId, reply) => {
        sent.push({ chatId, reply });
        return true;
      }),
    histories: { record },
    bold: t => `*${t}*`,
    timeZone: 'UTC',
    now: opts.now ?? (() => NOW),
  });
  return { r, sent, record };
}

describe('ProactiveRunner — reminders', () => {
  it('delivers a due reminder once, even across a restart and a second bot', async () => {
    const w = world();
    w.of(w.reminders, 'H').set('r1', {
      id: 'r1',
      holonId: 'H',
      text: 'water the plants',
      fireAt: '2026-03-10T09:00:00.000Z',
    });
    const a = runner(w, [bind('g1', 'H')]);
    const rep = await a.r.tick();
    expect(rep.reminders).toBe(1);
    expect(a.sent.map(s => s.reply.text)).toEqual([
      '⏰ *Reminder:* water the plants',
    ]);
    expect(w.of(w.reminders, 'H').get('r1')?.deliveredAt).toBe(
      new Date(NOW).toISOString()
    );
    await a.r.tick();
    const b = runner(w, [bind('g1', 'H')]); // restart / second bot
    await b.r.tick();
    expect(a.sent).toHaveLength(1);
    expect(b.sent).toHaveLength(0);
    expect(a.record).toHaveBeenCalledWith(
      'g1',
      PROACTIVE_HISTORY_PROMPT,
      '⏰ *Reminder:* water the plants'
    );
  });

  it('records a reminder older than the grace as missed and stays silent', async () => {
    const w = world();
    w.of(w.reminders, 'H').set('old', {
      id: 'old',
      holonId: 'H',
      text: 'last week',
      fireAt: '2026-03-03T09:00:00.000Z',
    });
    const a = runner(w, [bind('g1', 'H')]);
    const rep = await a.r.tick();
    expect(rep).toMatchObject({ reminders: 0, missed: 1 });
    expect(a.sent).toHaveLength(0);
    expect(w.of(w.reminders, 'H').get('old')?.missedAt).toBeTruthy();
  });

  it('leaves a reminder aimed at another surface’s channel alone', async () => {
    const w = world();
    const r: Reminder = {
      id: 'd',
      holonId: 'H',
      text: 'discord one',
      fireAt: '2026-03-10T09:00:00.000Z',
      channelId: 'discord-channel',
    };
    w.of(w.reminders, 'H').set('d', r);
    const a = runner(w, [bind('g1', 'H')]);
    await a.r.tick();
    expect(a.sent).toHaveLength(0);
    expect(w.of(w.reminders, 'H').get('d')).toEqual(r);
  });

  it('advances a recurring reminder instead of marking it', async () => {
    const w = world();
    w.of(w.reminders, 'H').set('rr', {
      id: 'rr',
      holonId: 'H',
      text: 'daily',
      fireAt: '2026-03-10T09:00:00.000Z',
      frequency: 'daily',
    });
    const a = runner(w, [bind('g1', 'H')]);
    await a.r.tick();
    expect(a.sent).toHaveLength(1);
    expect(w.of(w.reminders, 'H').get('rr')?.fireAt).toBe(
      '2026-03-11T09:00:00.000Z'
    );
  });
});

describe('ProactiveRunner — starts', () => {
  it('announces a task starting now once, naming it, the time and who joins', async () => {
    const w = world();
    w.quests.set('H', [
      {
        id: 7,
        title: 'Harvest olives',
        status: 'ongoing',
        when: '2026-03-10T09:00:00.000Z',
        participants: [
          { id: 1, firstName: 'Ada', lastName: 'Lovelace' },
          'Bob',
        ],
      },
      {
        id: 8,
        title: 'All day',
        status: 'ongoing',
        when: '2026-03-10',
        participants: [],
      },
    ]);
    const a = runner(w, [bind('g1', 'H')]);
    expect((await a.r.tick()).starts).toBe(1);
    expect(a.sent[0].reply.cardOf).toBe('7');
    expect(a.sent[0].reply.text).toContain(
      '▶️ Task starting now: *Harvest olives* (09:00)'
    );
    expect(a.sent[0].reply.text).toContain('With: Ada L., Bob');
    await a.r.tick();
    await runner(w, [bind('g1', 'H')]).r.tick();
    expect(a.sent).toHaveLength(1);
    expect(w.of(w.notices, 'H').has('start_7_2026-03-10T090000000Z')).toBe(
      true
    );
  });

  it('announces each occurrence of a recurring series', async () => {
    const w = world();
    const series: Quest = {
      id: 's',
      title: 'Standup',
      status: 'ongoing',
      type: 'event',
      when: '2026-03-09T09:00:00.000Z',
      frequency: 'daily',
      participants: [],
    };
    w.quests.set('H', [series]);
    let now = NOW;
    const a = runner(w, [bind('g1', 'H')], { now: () => now });
    await a.r.tick();
    now += 24 * 3600_000;
    await a.r.tick();
    expect(a.sent.map(s => s.reply.text.split('\n')[0])).toEqual([
      '▶️ Event starting now: *Standup* (09:00)',
      '▶️ Event starting now: *Standup* (09:00)',
    ]);
  });
});

describe('ProactiveRunner — join requests', () => {
  const req = (at: number, eventId: string): JoinRequest => ({
    pubkey: PK,
    at,
    reason: 'Carla',
    eventId,
    holon: 'H',
  });

  it('announces a waiting request once, and a newer ask again', async () => {
    const w = world();
    const nowSec = Math.floor(NOW / 1000);
    w.joins.set('H', [req(nowSec - 60, 'e1')]);
    const a = runner(w, [bind('g1', 'H')]);
    await a.r.tick();
    await a.r.tick();
    expect(a.sent).toHaveLength(1);
    expect(a.sent[0].reply.text).toBe(
      [
        '🔑 *Carla* asks to join this holon (key aaaaaaaa…).',
        'Their request agrees to the current DNA of this holon.',
        'An admin can answer by telling me to approve or decline them.',
      ].join('\n')
    );
    w.joins.set('H', [req(nowSec - 10, 'e2')]);
    await a.r.tick();
    expect(a.sent).toHaveLength(2);
  });

  it('does not raise a long-forgotten request', async () => {
    const w = world();
    w.joins.set('H', [req(Math.floor(NOW / 1000) - 30 * 86400, 'old')]);
    const a = runner(w, [bind('g1', 'H')]);
    await a.r.tick();
    expect(a.sent).toHaveLength(0);
  });
});

describe('ProactiveRunner — lifecycle', () => {
  it('a failing holon does not stop the others', async () => {
    const w = world();
    w.failing.add('BAD');
    w.of(w.reminders, 'OK').set('r', {
      id: 'r',
      holonId: 'OK',
      text: 'hi',
      fireAt: '2026-03-10T09:00:00.000Z',
    });
    const a = runner(w, [bind('g0', 'BAD'), bind('g1', 'OK')]);
    const rep = await a.r.tick();
    expect(rep.failed).toContain('BAD');
    expect(a.sent.map(s => s.chatId)).toEqual(['g1']);
  });

  it('never runs two ticks at once', async () => {
    const w = world();
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>(r => (release = r));
    const r = new ProactiveRunner({
      bindings: {
        list: async () => {
          calls++;
          await gate;
          return [];
        },
      },
      ops: w.ops,
      send: async () => true,
    });
    const one = r.tick();
    const two = r.tick();
    expect(two).toBe(one);
    release();
    await one;
    expect(calls).toBe(1);
  });

  it('start/stop manage one timer; interval 0 is off', () => {
    vi.useFakeTimers();
    try {
      const w = world();
      const list = vi.fn(async () => []);
      const r = new ProactiveRunner({
        bindings: { list },
        ops: w.ops,
        send: async () => true,
        intervalMs: 1000,
      });
      r.start();
      r.start();
      expect(r.running).toBe(true);
      r.stop();
      expect(r.running).toBe(false);
      const off = new ProactiveRunner({
        bindings: { list },
        ops: w.ops,
        send: async () => true,
        intervalMs: 0,
      });
      off.start();
      expect(off.running).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a group that cannot be posted to is not filed in history', async () => {
    const w = world();
    w.of(w.reminders, 'H').set('r', {
      id: 'r',
      holonId: 'H',
      text: 'hi',
      fireAt: '2026-03-10T09:00:00.000Z',
    });
    const a = runner(w, [bind('g1', 'H')], { send: async () => false });
    const rep = await a.r.tick();
    expect(rep.reminders).toBe(0);
    expect(a.record).not.toHaveBeenCalled();
    // at most once: the record is settled before the post
    expect(w.of(w.reminders, 'H').get('r')?.deliveredAt).toBeTruthy();
  });
});

describe('chat config', () => {
  it('reads the proactive knobs', () => {
    expect(loadChatConfig({})).toMatchObject({
      proactiveMs: 60_000,
      reminderGraceMs: 86_400_000,
    });
    expect(
      loadChatConfig({
        CHAT_PROACTIVE_SECONDS: '0',
        CHAT_REMINDER_GRACE_HOURS: '2',
      })
    ).toMatchObject({ proactiveMs: 0, reminderGraceMs: 7_200_000 });
  });
});
