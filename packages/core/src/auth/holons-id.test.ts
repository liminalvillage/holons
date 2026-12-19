// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import {
  beginHolonsIdTrip,
  finishHolonsIdTrip,
  holonsIdOrigin,
  HolonsIdError,
  HOLONS_ID_TRIP_TTL_MS,
  pkceChallenge,
  readHolonsIdConfig,
  readHolonsIdReturn,
  readHolonsIdToken,
  tripFor,
} from './holons-id.js';
import { openAdoptedKey, sealReleasedKey } from './signer.js';

const BASE = 'https://id.example.org';
const start = (extra = {}) =>
  beginHolonsIdTrip({ base: BASE, clientId: 'kiosk', redirectUri: 'https://hub.example.org/', back: '/x', ...extra });

/** What the vault answers for a trip: the person's key sealed to its client key. */
function answer(trip: { client: string }, person: Uint8Array) {
  return {
    pubkey: getPublicKey(person),
    sealed_key: sealReleasedKey(person, getPublicKey(hexToBytes(trip.client))),
    created: true,
    profile: { name: ' Ann ', email: 'ann@example.org' },
  };
}

describe('holonsIdOrigin', () => {
  it('takes https, or localhost in dev, and gives the origin', () => {
    expect(holonsIdOrigin('https://id.holons.io/some/path')).toBe('https://id.holons.io');
    expect(holonsIdOrigin('http://localhost:5180')).toBe('http://localhost:5180');
    expect(holonsIdOrigin('http://id.holons.io')).toBeNull();
    expect(holonsIdOrigin('')).toBeNull();
    expect(holonsIdOrigin('not a url')).toBeNull();
  });
});

describe('a trip', () => {
  it('sends the browser to /authorize with PKCE and the state it keeps', async () => {
    const { trip, url } = await start({ email: 'ann@example.org', lang: 'it' });
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe(`${BASE}/authorize`);
    expect(u.searchParams.get('client_id')).toBe('kiosk');
    expect(u.searchParams.get('redirect_uri')).toBe('https://hub.example.org/');
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('code_challenge')).toBe(await pkceChallenge(trip.verifier));
    expect(u.searchParams.get('state')).toBe(trip.state);
    expect(u.searchParams.get('login_hint')).toBe('ann@example.org');
    expect(u.searchParams.get('ui_locales')).toBe('it');
    expect(trip.back).toBe('/x');
    expect(trip.client).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is found again only by its own state, and only while it is fresh', async () => {
    const { trip } = await start({ now: 1_000 });
    expect(tripFor(trip, trip.state, 2_000)).toEqual(trip);
    expect(tripFor(trip, 'another', 2_000)).toBeNull();
    expect(tripFor(trip, trip.state, 1_000 + HOLONS_ID_TRIP_TTL_MS)).toBeNull();
    expect(tripFor(null, trip.state)).toBeNull();
    expect(tripFor({ ...trip, client: 'zz' }, trip.state, 2_000)).toBeNull();
  });

  it('seals a key the person brings to the vault, not to anyone else', async () => {
    const vault = generateSecretKey();
    const mine = generateSecretKey();
    const { trip } = await start({ bring: { secretKey: bytesToHex(mine), vaultPubkey: getPublicKey(vault) } });
    expect(trip.key?.pubkey).toBe(getPublicKey(mine));
    expect(openAdoptedKey(trip.key!, vault)).toBe(bytesToHex(mine));
  });
});

describe('readHolonsIdReturn', () => {
  it('reads a code or an error with its state, and nothing else', () => {
    expect(readHolonsIdReturn('https://a.org/?code=c&state=s')).toEqual({ code: 'c', error: null, state: 's' });
    expect(readHolonsIdReturn('https://a.org/?error=access_denied&state=s')).toEqual({
      code: null,
      error: 'access_denied',
      state: 's',
    });
    expect(readHolonsIdReturn('https://a.org/?code=c')).toBeNull();
    expect(readHolonsIdReturn('https://a.org/?foo=1')).toBeNull();
    expect(readHolonsIdReturn('nope')).toBeNull();
  });
});

describe('readHolonsIdToken', () => {
  it('opens the key sealed to the trip, with the name and address', async () => {
    const { trip } = await start();
    const person = generateSecretKey();
    const key = readHolonsIdToken(trip, 200, answer(trip, person));
    expect(key).toEqual({
      secretKey: bytesToHex(person),
      pubkey: getPublicKey(person),
      name: 'Ann',
      email: 'ann@example.org',
      created: true,
      brought: false,
    });
  });

  it('refuses a key sealed to another client, or one that is not the key named', async () => {
    const { trip } = await start();
    const { trip: other } = await start();
    const person = generateSecretKey();
    expect(() => readHolonsIdToken(trip, 200, answer(other, person))).toThrow(HolonsIdError);
    const lying = { ...answer(trip, person), pubkey: getPublicKey(generateSecretKey()) };
    expect(() => readHolonsIdToken(trip, 200, lying)).toThrow(HolonsIdError);
    expect(() => readHolonsIdToken(trip, 500, answer(trip, person))).toThrow(HolonsIdError);
  });

  it('names the two conflicts an app can explain', async () => {
    const { trip } = await start();
    try {
      readHolonsIdToken(trip, 409, { error: 'account_exists', pubkey: 'ab' });
      expect.unreachable();
    } catch (e) {
      expect((e as HolonsIdError).problem).toBe('has-identity');
      expect((e as HolonsIdError).pubkey).toBe('ab');
    }
    expect(() => readHolonsIdToken(trip, 409, { error: 'key_taken' })).toThrow('key-taken');
  });

  it('refuses another key than the one brought', async () => {
    const vault = generateSecretKey();
    const { trip } = await start({ bring: { secretKey: bytesToHex(generateSecretKey()), vaultPubkey: getPublicKey(vault) } });
    expect(() => readHolonsIdToken(trip, 200, answer(trip, generateSecretKey()))).toThrow(HolonsIdError);
  });
});

describe('finishHolonsIdTrip', () => {
  it('posts the code, verifier and client key to /token', async () => {
    const { trip } = await start();
    const person = generateSecretKey();
    let sent: { url: string; body: Record<string, unknown> } | null = null;
    const fake = (async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(String(init.body)) };
      return new Response(JSON.stringify(answer(trip, person)), { status: 200 });
    }) as unknown as typeof fetch;
    const key = await finishHolonsIdTrip({ base: BASE, clientId: 'kiosk', trip, returned: { code: 'c', error: null }, fetch: fake });
    expect(key.pubkey).toBe(getPublicKey(person));
    expect(sent!.url).toBe(`${BASE}/token`);
    expect(sent!.body).toEqual({
      client_id: 'kiosk',
      redirect_uri: trip.redirect,
      code: 'c',
      code_verifier: trip.verifier,
      client_pubkey: getPublicKey(hexToBytes(trip.client)),
    });
  });

  it('turns a refusal at the service into cancelled, anything else into failed', async () => {
    const { trip } = await start();
    await expect(
      finishHolonsIdTrip({ base: BASE, clientId: 'k', trip, returned: { code: null, error: 'access_denied' } }),
    ).rejects.toMatchObject({ problem: 'cancelled' });
    await expect(
      finishHolonsIdTrip({ base: BASE, clientId: 'k', trip, returned: { code: null, error: 'server_error' } }),
    ).rejects.toMatchObject({ problem: 'failed' });
    const down = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    await expect(
      finishHolonsIdTrip({ base: BASE, clientId: 'k', trip, returned: { code: 'c', error: null }, fetch: down }),
    ).rejects.toMatchObject({ problem: 'failed' });
  });
});

describe('readHolonsIdConfig', () => {
  it('keeps only well-formed parts', () => {
    const vault = getPublicKey(generateSecretKey());
    expect(
      readHolonsIdConfig({
        methods: ['email', 3, 'google'],
        providers: [{ id: 'google', label: 'Google' }, { id: 1 }],
        vault_pubkey: vault.toUpperCase(),
        passkey: true,
      }),
    ).toEqual({ methods: ['email', 'google'], providers: [{ id: 'google', label: 'Google' }], vaultPubkey: vault, passkey: true });
    expect(readHolonsIdConfig(null)).toEqual({ methods: [], providers: [], vaultPubkey: null, passkey: false });
  });
});
