// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, expect, it } from 'vitest';
import {
  clearDigestItems,
  digestDue,
  dispatch,
  emailChannel,
  listDigestItems,
  loadPreferences,
  normalizePreferences,
  planDeliveries,
  planDigest,
  queueDigestItems,
  renderDigest,
  renderEvent,
  savePreferences,
  type Contact,
  type EmailMessage,
  type NotificationDB,
  type NotificationEvent,
  type NotificationPreferences,
} from './index.js';

const ev = (over: Partial<NotificationEvent> = {}): NotificationEvent => ({
  id: 'e1',
  kind: 'task_assigned',
  holonId: 'h1',
  holonName: 'Acme Coop',
  actor: { id: 'a', name: 'Ann' },
  recipients: ['a', 'b'],
  data: {
    title: 'Ship <it>',
    url: 'https://x.test/t/1',
    due: '2026-12-01T10:00:00Z',
  },
  at: '2026-11-26T09:00:00Z',
  ...over,
});

const contacts: Record<string, Contact> = {
  a: { userId: 'a', email: 'a@x.test' },
  b: { userId: 'b', email: 'b@x.test', telegramId: '42' },
  c: { userId: 'c' },
};
function deps(
  prefs: Record<string, Partial<NotificationPreferences>> = {},
  now?: Date,
) {
  return {
    contact: async (id: string) => contacts[id] ?? null,
    preferences: async (id: string) =>
      (prefs[id] as NotificationPreferences) ?? null,
    now,
  };
}

describe('planDeliveries', () => {
  it('skips the actor and fans out to enabled, reachable channels', async () => {
    const plan = await planDeliveries(ev(), deps());
    expect(
      plan.deliveries.map((d) => [d.userId, d.channel, d.address]),
    ).toEqual([
      ['b', 'email', 'b@x.test'],
      ['b', 'telegram', '42'],
    ]);
    expect(plan.skipped).toContainEqual({ userId: 'a', reason: 'actor' });
  });

  it('respects channel toggles, mute, kind and holon mutes', async () => {
    const p1 = await planDeliveries(
      ev(),
      deps({ b: { channels: { email: false, telegram: true } } }),
    );
    expect(p1.deliveries.map((d) => d.channel)).toEqual(['telegram']);
    const now = new Date('2026-11-26T10:00:00Z');
    const p2 = await planDeliveries(
      ev(),
      deps({ b: { mutedUntil: '2026-11-27T00:00:00Z' } }, now),
    );
    expect(p2.skipped).toContainEqual({ userId: 'b', reason: 'muted' });
    const p3 = await planDeliveries(
      ev(),
      deps({ b: { mutedKinds: ['task_assigned'] } }),
    );
    expect(p3.skipped).toContainEqual({ userId: 'b', reason: 'kind-muted' });
    const p4 = await planDeliveries(ev(), deps({ b: { mutedHolons: ['h1'] } }));
    expect(p4.skipped).toContainEqual({ userId: 'b', reason: 'holon-muted' });
  });

  it('reports unknown contacts and users with no reachable channel', async () => {
    const plan = await planDeliveries(
      ev({ recipients: ['c', 'zz'], actor: undefined }),
      deps(),
    );
    expect(plan.skipped.map((s) => s.reason).sort()).toEqual([
      'no-channel',
      'no-contact',
    ]);
  });

  it('queues non-urgent kinds for digest users, but not urgent ones', async () => {
    const d = deps({ b: { digest: 'daily' } });
    const a = await planDeliveries(ev(), d);
    expect(a.deliveries).toHaveLength(0);
    expect(a.digestQueue).toMatchObject([
      { id: 'e1:b', userId: 'b', title: 'Ship <it>' },
    ]);
    const u = await planDeliveries(ev({ kind: 'due_soon' }), d);
    expect(u.deliveries).toHaveLength(2);
    expect(u.digestQueue).toHaveLength(0);
  });
});

describe('templates', () => {
  it('escapes html and drops non-http urls', () => {
    const m = renderEvent(
      ev({ data: { title: '<b>x</b>', url: 'javascript:alert(1)' } }),
    );
    expect(m.html).not.toContain('<b>x</b>');
    expect(m.html).not.toContain('javascript:');
    expect(m.url).toBeUndefined();
  });

  it('renders every event kind with a subject', () => {
    for (const kind of [
      'invite',
      'task_assigned',
      'due_soon',
      'mention',
    ] as const) {
      const m = renderEvent(
        ev({ kind, data: { title: 't', excerpt: 'hey', role: 'member' } }),
      );
      expect(m.kind).toBe(kind);
      expect(m.subject).toContain('Acme Coop');
    }
  });

  it('renders a grouped digest, null when empty', () => {
    expect(renderDigest([], 'daily')).toBeNull();
    const m = renderDigest(
      [
        {
          id: '1',
          userId: 'b',
          kind: 'mention',
          holonId: 'h1',
          title: 'T',
          at: '2026-01-01',
        },
      ],
      'weekly',
    )!;
    expect(m.kind).toBe('digest');
    expect(m.subject).toContain('weekly');
    expect(m.text).toContain('Mentions:');
  });
});

describe('digest + dispatch + prefs', () => {
  it('digestDue by frequency', () => {
    const now = new Date('2026-11-26T12:00:00Z');
    expect(digestDue('off', undefined, now)).toBe(false);
    expect(digestDue('daily', undefined, now)).toBe(true);
    expect(digestDue('daily', '2026-11-26T08:00:00Z', now)).toBe(false);
    expect(digestDue('weekly', '2026-11-18T00:00:00Z', now)).toBe(true);
  });

  it('planDigest honours mutes and channels', () => {
    const prefs = normalizePreferences('b', {
      digest: 'daily',
      mutedHolons: ['h2'],
      channels: { telegram: false },
    });
    const items = [
      { id: '1', userId: 'b', kind: 'mention' as const, holonId: 'h1', title: 'A', at: '1' },
      { id: '2', userId: 'b', kind: 'mention' as const, holonId: 'h2', title: 'B', at: '2' },
    ];
    const out = planDigest(contacts.b, prefs, items);
    expect(out).toHaveLength(1);
    expect(out[0].channel).toBe('email');
    expect(out[0].message.text).not.toContain('B (');
  });

  it('dispatch never throws and reports failures', async () => {
    const plan = await planDeliveries(ev(), deps());
    const sent: string[] = [];
    const res = await dispatch(plan.deliveries, [
      {
        channel: 'email',
        send: async (a) => {
          sent.push(a);
        },
      },
      {
        channel: 'telegram',
        send: async () => {
          throw new Error('boom');
        },
      },
    ]);
    expect(sent).toEqual(['b@x.test']);
    expect(res.map((r) => r.ok)).toEqual([true, false]);
    expect(res[1].error).toBe('boom');
    expect((await dispatch(plan.deliveries, []))[0].error).toMatch(
      /no transport/,
    );
  });

  it('normalizePreferences coerces garbage', () => {
    const p = normalizePreferences('u', {
      digest: 'hourly',
      mutedKinds: ['mention', 'x'],
      mutedUntil: 'nope',
      channels: { email: 'y' },
    });
    expect(p.digest).toBe('off');
    expect(p.mutedKinds).toEqual(['mention']);
    expect(p.mutedUntil).toBeUndefined();
    expect(p.channels.email).toBe(true);
  });

  it('keeps only valid emails, lowercased', () => {
    expect(normalizePreferences('u', { email: 'Ann@X.test' }).email).toBe('ann@x.test');
    expect(normalizePreferences('u', { email: 'a b@x' }).email).toBeUndefined();
    expect(normalizePreferences('u', { email: 'a@b>.c' }).email).toBeUndefined();
  });
});

function memDb(): NotificationDB {
  const m = new Map<string, any>();
  const k = (h: string, l: string, id: string) => `${h}|${l}|${id}`;
  return {
    get: async (h, l, id) => m.get(k(h, l, id)) ?? null,
    put: async (h, l, d: any) => {
      m.set(k(h, l, d.id), d);
    },
    delete: async (h, l, id) => m.delete(k(h, l, id)),
    getAll: async (h, l) =>
      [...m]
        .filter(([key]) => key.startsWith(`${h}|${l}|`))
        .map(([, v]) => v),
  };
}

describe('persistence', () => {
  it('round-trips preferences with defaults', async () => {
    const db = memDb();
    expect((await loadPreferences(db, 'u')).digest).toBe('off');
    await savePreferences(db, 'u', { digest: 'weekly' });
    expect((await loadPreferences(db, 'u')).digest).toBe('weekly');
  });

  it('queues and clears digest items', async () => {
    const db = memDb();
    const items = [
      { id: 'e:u', userId: 'u', kind: 'mention' as const, holonId: 'h', title: 't', at: '1' },
    ];
    await queueDigestItems(db, items);
    expect(await listDigestItems(db, 'u')).toHaveLength(1);
    await clearDigestItems(db, items);
    expect(await listDigestItems(db, 'u')).toHaveLength(0);
  });
});

describe('emailChannel', () => {
  it('adapts the one EmailTransport to the notifications email channel', async () => {
    const sent: EmailMessage[] = [];
    const ch = emailChannel({ async send(m) { sent.push(m); } });
    expect(ch.channel).toBe('email');
    await ch.send('a@example.org', { kind: 'mention', subject: 'S', text: 'T', html: '<p>T</p>' });
    expect(sent).toEqual([{ to: 'a@example.org', subject: 'S', text: 'T', html: '<p>T</p>' }]);
  });
});
