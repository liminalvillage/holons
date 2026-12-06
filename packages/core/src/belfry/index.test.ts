// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { verifyEvent, type Event } from 'nostr-tools/pure';
import { signerFromSecretKey } from '../holosphere/signers.js';
import {
  BelfryError,
  belfryAgentSeat,
  belfryAuthorization,
  belfryAuthorizeUrl,
  belfryDomainOf,
  belfryHolonsEnv,
  belfryJsonUrl,
  belfryLogoutUrl,
  createBelfryPkce,
  discoverBelfry,
  exchangeBelfryCode,
  parseBelfryJson,
  readBelfryCallback,
  requestBelfryAgentSeat,
} from './index.js';

const KEY = 'dc66576be7f25a3fee11e1c0921e7bdd8ffe3805669e1455b013adc65a56d2c9';
const ADMIN = '346c86b47f83ec1a230a1bb5815306bccad61064a2b326ab91d618cb84bd09c7';

/** The parts of a belfry.json Holons reads, as openbelfry.org served them on 2026-12-05. */
const DOC = {
  belfry: 1,
  domain: 'openbelfry.org',
  name: 'Belfry',
  admins: [ADMIN, 'not-a-key'],
  nostr: { pubkey: KEY },
  relays: {
    community: 'wss://relay.openbelfry.org',
    groups: 'wss://groups-relay.openbelfry.org',
    signer: ['wss://bunker.openbelfry.org'],
  },
  blossom: 'https://blossom.openbelfry.org',
  api: { base: 'https://belfry.openbelfry.org/api/v1' },
  sign_in: {
    connect: {
      authorize: 'https://belfry.openbelfry.org/connect/authorize',
      token: 'https://belfry.openbelfry.org/connect/token',
      logout: 'https://belfry.openbelfry.org/connect/logout',
    },
  },
  agents_join: {
    api: 'https://belfry.openbelfry.org/api/v1/agent-requests',
    instructions: 'https://belfry.openbelfry.org/agents.md',
  },
};

const APP = { clientId: 'holons', redirectUri: 'https://app.holons.io/auth/belfry' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const code = async (p: Promise<unknown>) => p.then(() => 'resolved', (e) => (e as BelfryError).code);

describe('belfryDomainOf', () => {
  it('reads an address, a link or a bare domain', () => {
    expect(belfryDomainOf('xavier@belfry.sh')).toBe('belfry.sh');
    expect(belfryDomainOf(' Xavier@OpenBelfry.org ')).toBe('openbelfry.org');
    expect(belfryDomainOf('https://openbelfry.org/chat?x=1')).toBe('openbelfry.org');
    expect(belfryDomainOf('community.example.org/join')).toBe('community.example.org');
  });

  it('refuses what is not a public host name', () => {
    for (const bad of ['', 'localhost', 'me@localhost', '10.0.0.1', 'https://192.168.1.4/', 'server.local', 'x.internal', 'has space.org', 'a@b', 'http://[::1]/']) {
      expect(belfryDomainOf(bad), bad).toBeNull();
    }
  });
});

describe('parseBelfryJson', () => {
  it('reads what Holons needs', () => {
    expect(parseBelfryJson(DOC)).toEqual({
      domain: 'openbelfry.org',
      name: 'Belfry',
      pubkey: KEY,
      admins: [ADMIN],
      relays: { community: 'wss://relay.openbelfry.org', groups: 'wss://groups-relay.openbelfry.org', signer: ['wss://bunker.openbelfry.org'] },
      blossom: 'https://blossom.openbelfry.org',
      api: 'https://belfry.openbelfry.org/api/v1',
      signIn: {
        authorize: 'https://belfry.openbelfry.org/connect/authorize',
        token: 'https://belfry.openbelfry.org/connect/token',
        logout: 'https://belfry.openbelfry.org/connect/logout',
      },
      agentsJoin: { api: 'https://belfry.openbelfry.org/api/v1/agent-requests', instructions: 'https://belfry.openbelfry.org/agents.md' },
    });
  });

  it('drops addresses that are not https:// or wss://', () => {
    const b = parseBelfryJson({
      ...DOC,
      relays: { community: 'ws://relay.openbelfry.org', groups: 'https://groups.openbelfry.org', signer: ['wss://ok.example.org', 'javascript:alert(1)', 7] },
      blossom: 'http://blossom.openbelfry.org',
      sign_in: { connect: { authorize: 'javascript:alert(1)', token: DOC.sign_in.connect.token } },
      agents_join: { api: 'ftp://x.example.org' },
    });
    expect(b.relays).toEqual({ community: null, groups: null, signer: ['wss://ok.example.org'] });
    expect(b.blossom).toBeNull();
    expect(b.signIn).toBeNull();
    expect(b.agentsJoin).toBeNull();
  });

  it('drops addresses that carry a user or password', () => {
    expect(parseBelfryJson({ ...DOC, blossom: 'https://openbelfry.org@evil.example.org' }).blossom).toBeNull();
  });

  it('takes the domain that was asked when the document names none', () => {
    const { domain, ...rest } = DOC;
    void domain;
    expect(parseBelfryJson({ ...rest, name: ' ' }, 'community.org')).toMatchObject({ domain: 'community.org', name: 'community.org' });
  });

  it('refuses a document that is not a belfry’s', () => {
    for (const bad of [null, [], 'x', {}, { domain: 'openbelfry.org' }, { belfry: 1 }, { belfry: '1', domain: 'openbelfry.org' }]) {
      expect(() => parseBelfryJson(bad)).toThrowError(BelfryError);
    }
  });
});

describe('discoverBelfry', () => {
  it('asks the address’s domain for its belfry.json', async () => {
    const asked: string[] = [];
    const belfry = await discoverBelfry('xavier@openbelfry.org', {
      fetch: async (url) => {
        asked.push(url);
        return json(DOC);
      },
    });
    expect(asked).toEqual([belfryJsonUrl('openbelfry.org')]);
    expect(asked[0]).toBe('https://openbelfry.org/.well-known/belfry.json');
    expect(belfry.relays.community).toBe('wss://relay.openbelfry.org');
  });

  it('says why it failed', async () => {
    expect(await code(discoverBelfry('nonsense'))).toBe('bad_domain');
    expect(await code(discoverBelfry('a.org', { fetch: async () => Promise.reject(new Error('offline')) }))).toBe('unreachable');
    expect(await code(discoverBelfry('a.org', { fetch: async () => json({}, 404) }))).toBe('not_a_belfry');
    expect(await code(discoverBelfry('a.org', { fetch: async () => new Response('<html>') }))).toBe('not_a_belfry');
    expect(await code(discoverBelfry('a.org', { fetch: async () => json({ hello: 1 }) }))).toBe('not_a_belfry');
  });
});

describe('belfryHolonsEnv', () => {
  it('points records at the community relay, with AUTH, and pictures at Blossom', () => {
    expect(belfryHolonsEnv(parseBelfryJson(DOC))).toEqual({
      HOLOSPHERE_RELAYS: 'wss://relay.openbelfry.org',
      VITE_HOLOSPHERE_RELAYS: 'wss://relay.openbelfry.org',
      HOLOSPHERE_RELAY_AUTH: 'wss://relay.openbelfry.org',
      MEDIA_SERVERS: 'https://blossom.openbelfry.org',
      VITE_MEDIA_SERVERS: 'https://blossom.openbelfry.org',
    });
  });

  it('leaves out what the belfry does not have', () => {
    expect(belfryHolonsEnv(parseBelfryJson({ belfry: 1, domain: 'a.org' }))).toEqual({});
  });
});

describe('sign in with a belfry address', () => {
  const belfry = parseBelfryJson(DOC);

  it('makes a verifier, its S256 challenge and a state', () => {
    const pkce = createBelfryPkce((n) => new Uint8Array(n).fill(7));
    expect(pkce.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pkce.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const digest = sha256(new TextEncoder().encode(pkce.verifier));
    expect(Buffer.from(pkce.challenge, 'base64url').toString('hex')).toBe(bytesToHex(digest));
    const a = createBelfryPkce();
    const b = createBelfryPkce();
    expect(a.verifier).not.toBe(b.verifier);
    expect(a.state).not.toBe(b.state);
  });

  it('builds the sign-in address', () => {
    const u = new URL(belfryAuthorizeUrl(belfry, APP, { challenge: 'c'.repeat(43), state: 's1' }));
    expect(u.origin + u.pathname).toBe('https://belfry.openbelfry.org/connect/authorize');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: 'holons',
      redirect_uri: 'https://app.holons.io/auth/belfry',
      state: 's1',
      code_challenge: 'c'.repeat(43),
      code_challenge_method: 'S256',
    });
    const silent = new URL(belfryAuthorizeUrl(belfry, APP, { challenge: 'c'.repeat(43), state: 's1' }, { silent: true }));
    expect(silent.searchParams.get('prompt')).toBe('none');
  });

  it('wants an https return address, or localhost while developing', () => {
    const pkce = { challenge: 'c'.repeat(43), state: 's' };
    expect(() => belfryAuthorizeUrl(belfry, { ...APP, redirectUri: 'http://app.holons.io/auth/belfry' }, pkce)).toThrowError(BelfryError);
    expect(() => belfryAuthorizeUrl(belfry, { ...APP, redirectUri: 'http://localhost:5173/auth/belfry' }, pkce)).not.toThrow();
    expect(() => belfryAuthorizeUrl({ ...belfry, signIn: null }, APP, pkce)).toThrowError(/no sign-in page/);
  });

  it('reads the answer only when the state is this tab’s', () => {
    expect(readBelfryCallback('?code=abc&state=s1', 's1')).toEqual({ code: 'abc' });
    expect(() => readBelfryCallback('?code=abc&state=other', 's1')).toThrowError(/not for a sign-in started here/);
    expect(() => readBelfryCallback('?code=abc', 's1')).toThrowError(BelfryError);
    expect(() => readBelfryCallback('?code=abc&state=', '')).toThrowError(BelfryError);
    expect(() => readBelfryCallback('?state=s1', 's1')).toThrowError(/no sign-in code/);
    try {
      readBelfryCallback('?error=login_required&state=s1', 's1');
      expect.unreachable();
    } catch (e) {
      expect(e).toMatchObject({ code: 'denied', detail: 'login_required' });
    }
  });

  it('exchanges the code for the member’s session', async () => {
    const bunkerUrl = `bunker://${ADMIN}?relay=wss%3A%2F%2Fbunker.openbelfry.org&secret=once`;
    let sent: { url: string; body: unknown } | null = null;
    const session = await exchangeBelfryCode(
      belfry,
      APP,
      { code: 'abc', verifier: 'v'.repeat(43) },
      {
        fetch: async (url, init) => {
          sent = { url, body: JSON.parse(String(init?.body)) };
          return json({ bunker_url: bunkerUrl, pubkey: KEY.toUpperCase(), npub: 'npub1…', token_type: 'bunker' });
        },
      },
    );
    expect(sent).toEqual({
      url: 'https://belfry.openbelfry.org/connect/token',
      body: { grant_type: 'authorization_code', code: 'abc', client_id: 'holons', redirect_uri: APP.redirectUri, code_verifier: 'v'.repeat(43) },
    });
    expect(session).toEqual({ bunkerUrl, pubkey: KEY });
  });

  it('refuses an answer without a usable session', async () => {
    const grant = { code: 'abc', verifier: 'v' };
    expect(await code(exchangeBelfryCode(belfry, APP, grant, { fetch: async () => json({ bunker_url: 'https://evil.example.org', pubkey: KEY }) }))).toBe('bad_answer');
    expect(await code(exchangeBelfryCode(belfry, APP, grant, { fetch: async () => json({ bunker_url: `bunker://${ADMIN}?relay=wss://r.example.org`, pubkey: 'nope' }) }))).toBe('bad_answer');
    expect(await code(exchangeBelfryCode(belfry, APP, grant, { fetch: async () => Promise.reject(new Error('offline')) }))).toBe('unreachable');
    await expect(exchangeBelfryCode(belfry, APP, grant, { fetch: async () => json({ error: 'invalid_grant' }, 400) })).rejects.toMatchObject({
      code: 'token_failed',
      detail: 'invalid_grant',
    });
  });

  it('builds the sign-out address', () => {
    expect(belfryLogoutUrl(belfry, 'https://app.holons.io/')).toBe('https://belfry.openbelfry.org/connect/logout?return_to=https%3A%2F%2Fapp.holons.io%2F');
    expect(belfryLogoutUrl({ ...belfry, signIn: null }, 'https://app.holons.io/')).toBeNull();
  });
});

describe('a service key asks to join', () => {
  const belfry = parseBelfryJson(DOC);
  const signer = signerFromSecretKey('11'.repeat(32));
  const eventOf = (authorization: string) => JSON.parse(Buffer.from(authorization.replace(/^Nostr /, ''), 'base64').toString('utf8')) as Event;

  it('signs a NIP-98 event bound to the URL, the method and the body', async () => {
    const header = await belfryAuthorization(signer.sign, { url: 'https://b.example.org/api', method: 'post', body: '{"name":"Holons — ø"}' }, 1_800_000_000);
    expect(header).toMatch(/^Nostr [A-Za-z0-9+/]+=*$/);
    const event = eventOf(header);
    expect(verifyEvent(event)).toBe(true);
    expect(event).toMatchObject({ kind: 27235, created_at: 1_800_000_000, content: '', pubkey: signer.pubkey });
    expect(event.tags).toEqual([
      ['u', 'https://b.example.org/api'],
      ['method', 'POST'],
      ['payload', bytesToHex(sha256(new TextEncoder().encode('{"name":"Holons — ø"}')))],
    ]);
    const get = eventOf(await belfryAuthorization(signer.sign, { url: 'https://b.example.org/api', method: 'GET' }));
    expect(get.tags.map((t) => t[0])).toEqual(['u', 'method']);
  });

  it('asks once, with the body it signed', async () => {
    const calls: { url: string; body: string; event: Event }[] = [];
    const seat = await requestBelfryAgentSeat(belfry, { name: ' Holons ', about: 'Tasks, events and offers', forAdmin: 'xavier@openbelfry.org' }, signer.sign, {
      fetch: async (url, init) => {
        const headers = init?.headers as Record<string, string>;
        calls.push({ url, body: String(init?.body), event: eventOf(headers.Authorization) });
        return json({ id: 12, state: 'pending' }, 202);
      },
    });
    expect(seat).toEqual({ id: '12', state: 'pending', owner: null });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://belfry.openbelfry.org/api/v1/agent-requests');
    expect(JSON.parse(calls[0].body)).toEqual({ name: 'Holons', about: 'Tasks, events and offers', for: 'xavier@openbelfry.org' });
    expect(calls[0].event.tags).toContainEqual(['payload', bytesToHex(sha256(new TextEncoder().encode(calls[0].body)))]);
    expect(calls[0].event.tags).toContainEqual(['u', calls[0].url]);
  });

  it('reads where the request stands', async () => {
    let asked = '';
    const seat = await belfryAgentSeat(belfry, signer.sign, {
      fetch: async (url) => {
        asked = url;
        return json({ id: 'r1', state: 'approved', owner: { pubkey: ADMIN, npub: 'npub1…', name: 'Xavier' } });
      },
    });
    expect(asked).toBe('https://belfry.openbelfry.org/api/v1/agent-requests/me');
    expect(seat).toEqual({ id: 'r1', state: 'approved', owner: { pubkey: ADMIN, name: 'Xavier' } });
  });

  it('passes on the belfry’s refusal', async () => {
    await expect(requestBelfryAgentSeat(belfry, { name: 'Holons' }, signer.sign, { fetch: async () => json({ error: 'in_already' }, 409) })).rejects.toMatchObject({
      code: 'request_failed',
      detail: 'in_already',
    });
    expect(await code(belfryAgentSeat(belfry, signer.sign, { fetch: async () => json({ state: 'who knows' }) }))).toBe('bad_answer');
    expect(await code(requestBelfryAgentSeat({ ...belfry, agentsJoin: null }, { name: 'Holons' }, signer.sign))).toBe('no_agents');
    expect(await code(requestBelfryAgentSeat(belfry, { name: '  ' }, signer.sign))).toBe('request_failed');
  });
});
