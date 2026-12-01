// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import { GroupDirectory, type RawGroupMetadata } from './groupDirectory.js';

const G = '1203630@g.us';
const meta = (): RawGroupMetadata => ({
  id: G,
  subject: 'Orto',
  participants: [
    { id: '393330000001@s.whatsapp.net', admin: 'admin' },
    { id: '222@lid', phoneNumber: '393330000002@s.whatsapp.net' },
    { id: '393330000003@s.whatsapp.net' },
  ],
});

describe('GroupDirectory', () => {
  it('gives phone-addressed participants their LID: one stable id per person', async () => {
    const lids: Record<string, string> = {
      '393330000001@s.whatsapp.net': '111@lid',
    };
    const dir = new GroupDirectory(
      async () => meta(),
      undefined,
      Date.now,
      async pn => lids[pn] ?? null
    );
    const g = await dir.get(G);
    expect(g?.participants).toEqual([
      { id: '111@lid', aliases: ['393330000001'], admin: true },
      { id: '222@lid', aliases: ['393330000002'], admin: false },
      // No mapping known yet: stays on the phone number until there is one.
      { id: '393330000003', admin: false },
    ]);
  });

  it('a failing mapping lookup leaves the participant as it was', async () => {
    const dir = new GroupDirectory(
      async () => meta(),
      undefined,
      Date.now,
      async () => {
        throw new Error('no session');
      }
    );
    expect((await dir.get(G))?.participants[0].id).toBe('393330000001');
  });

  it('re-reads a roster older than the allowed age', async () => {
    let now = 0;
    const fetch = vi.fn(async () => meta());
    const dir = new GroupDirectory(fetch, undefined, () => now);
    await dir.get(G);
    now = 30_000;
    await dir.fresh(G, 60_000);
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 61_000;
    await dir.fresh(G, 60_000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
