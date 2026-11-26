// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { DEFAULT_RELAYS, isRelayUrl, parseRelayList, resolveEnforce, resolveRelays } from './relays.js';

describe('resolveRelays', () => {
  it('a community deployment keeps the shared relays as its default', () => {
    expect(resolveRelays(undefined)).toEqual([...DEFAULT_RELAYS]);
    expect(resolveRelays('')).toEqual([...DEFAULT_RELAYS]);
    expect(resolveRelays([])).toEqual([...DEFAULT_RELAYS]);
    expect(resolveRelays(' wss://a.example , wss://b.example ')).toEqual(['wss://a.example', 'wss://b.example']);
  });

  it('an organisation tenant never falls back to the community relays', () => {
    expect(() => resolveRelays(undefined, { edition: 'org' })).toThrow(/its own relay/);
    expect(resolveRelays('wss://relay.acme.example', { edition: 'org' })).toEqual(['wss://relay.acme.example']);
    expect(() => resolveRelays('https://relay.acme.example', { edition: 'org' })).toThrow(/not a ws/);
  });

  it('explicit defaults win over the edition default', () => {
    expect(resolveRelays(null, { edition: 'org', defaults: ['ws://127.0.0.1:7777'] })).toEqual(['ws://127.0.0.1:7777']);
  });

  it('parses lists and URLs', () => {
    expect(parseRelayList('a,,b ,')).toEqual(['a', 'b']);
    expect(isRelayUrl('wss://x.example/path')).toBe(true);
    expect(isRelayUrl('ws://127.0.0.1:7777')).toBe(true);
    expect(isRelayUrl('relay.example')).toBe(false);
  });

  it('resolveEnforce is on unless switched off', () => {
    expect(resolveEnforce(undefined)).toBe(true);
    expect(resolveEnforce('off')).toBe(false);
  });
});
