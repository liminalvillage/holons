// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it, vi } from 'vitest';
import {
  SignalGroupDirectory,
  botAciFrom,
  toSignalGroup,
} from './groupDirectory.js';

const ADA = '0b1f6e2a-5c3d-4e7f-9a8b-1c2d3e4f5a6b';
const BO = '1b1f6e2a-5c3d-4e7f-9a8b-1c2d3e4f5a6b';
const BOT = '99999999-9999-4999-8999-999999999999';

const raw = {
  id: 'group.abc',
  internal_id: 'abc',
  name: 'Orto',
  member: true,
  members: [
    { number: '+393331112223', uuid: ADA.toUpperCase() },
    { number: null, uuid: BO },
    { number: '+393510000000', uuid: BOT },
    { number: '+39333000000', uuid: null },
  ],
  admins: [{ number: '+393331112223', uuid: ADA }],
};

describe('Signal groups', () => {
  it('keys participants by ACI, never by phone number', () => {
    const g = toSignalGroup(raw, u => (u === BO ? 'Bo' : undefined));
    expect(g).toEqual({
      id: 'abc',
      apiId: 'group.abc',
      name: 'Orto',
      joined: true,
      participants: [
        { id: ADA, admin: true },
        { id: BO, name: 'Bo' },
        { id: BOT },
      ],
    });
    expect(JSON.stringify(g)).not.toMatch(/39333/);
  });

  it('accepts plain-string members (older API) and finds the bot ACI', () => {
    const g = toSignalGroup({
      id: 'group.x',
      internal_id: 'x',
      members: [ADA, '+39333'],
      member: false,
    });
    expect(g.participants).toEqual([{ id: ADA }]);
    expect(g.joined).toBe(false);
    expect(botAciFrom([raw], '393510000000')).toBe(BOT);
    expect(botAciFrom([raw], null)).toBeNull();
  });

  it('caches, throttles refreshes, and skips blocked groups', async () => {
    let now = 0;
    const listGroups = vi.fn(async () => [
      raw,
      { ...raw, internal_id: 'blocked', blocked: true },
    ]);
    const d = new SignalGroupDirectory({ listGroups }, undefined, () => now);
    expect((await d.get('abc'))?.name).toBe('Orto');
    expect(d.peek('blocked')).toBeNull();
    await d.get('abc');
    await d.refresh();
    expect(listGroups).toHaveBeenCalledTimes(1);
    now = 10_000;
    await d.refresh();
    await d.refresh(true);
    expect(listGroups).toHaveBeenCalledTimes(3);
  });
});
