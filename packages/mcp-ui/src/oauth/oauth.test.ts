// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The whole OAuth path over real HTTP: discovery, registration, the connect
// page, a signer answering, the code exchange with PKCE, MCP sessions acting
// as the user, refresh and revoke. The signer is a fake; core's own tests
// cover the NIP-46 wire.
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { remoteSignerFromSecretKey } from '@holons/core/holosphere';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { annotateTools } from '../annotations.js';
import { createHttpHandler } from '../http.js';
import type { SessionIdentity } from '../server.js';
import { IdentityPool } from './identities.js';
import { HolonsOAuthProvider, type ConnectedSigner, type SignerConnector } from './provider.js';
import { fileStore, OAuthStore, openState, sealState, stateKey } from './store.js';

const userSk = randomBytes(32);
const user = remoteSignerFromSecretKey(userSk);
const signerPubkey = remoteSignerFromSecretKey(randomBytes(32)).pubkey;
const RELAYS = ['wss://relay.example'];

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** A signer that answers the latest nostrconnect URI when the test says so. */
function fakeConnector() {
  let answered = deferred<ConnectedSigner>();
  const keys: { nostrconnect?: Uint8Array; bunker?: Uint8Array; bunkerUrl?: string } = {};
  const connected: ConnectedSigner = {
    pubkey: user.pubkey,
    bunker: { pubkey: signerPubkey, relays: RELAYS, secret: null },
    signEvent: user.signEvent,
    close: async () => {},
  };
  const connector: SignerConnector = {
    nostrConnect() {
      const clientSecretKey = randomBytes(32);
      keys.nostrconnect = clientSecretKey;
      answered = deferred<ConnectedSigner>();
      return { uri: `nostrconnect://${remoteSignerFromSecretKey(clientSecretKey).pubkey}?relay=wss%3A%2F%2Frelay.example&secret=s`, clientSecretKey, connected: answered.promise };
    },
    async bunker(url, clientSecretKey) {
      keys.bunker = clientSecretKey;
      keys.bunkerUrl = url;
      return connected;
    },
  };
  return { connector, keys, answer: () => answered.resolve(connected) };
}

/** Holons ID, as this server meets it at /token: answers what the test says, and remembers what it was sent. */
const ID = new URL('https://id.example');
const idSeen: Record<string, unknown>[] = [];
let idAnswer: { status: number; body: Record<string, unknown> } = { status: 200, body: {} };
const fakeIdFetch = (async (url: URL | string, init?: RequestInit) => {
  expect(String(url)).toBe(new URL('/token', ID).href);
  idSeen.push(JSON.parse(String(init?.body)));
  return new Response(JSON.stringify(idAnswer.body), { status: idAnswer.status });
}) as unknown as typeof fetch;
const bunkerOn = (relay: string, secret: string) =>
  `bunker://${signerPubkey}?relay=${encodeURIComponent(relay)}&secret=${secret}`;
const signerAnswer = (bunker: string, extra: Record<string, unknown> = {}) => ({
  status: 200,
  body: { custody: 'signer', bunker, pubkey: user.pubkey, ...extra },
});

const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const REDIRECT = 'http://localhost:9999/callback';

describe('OAuth in front of /mcp', () => {
  const fake = fakeConnector();
  const seen: SessionIdentity[] = [];
  const closed: string[] = [];
  let base: URL;
  let provider: HolonsOAuthProvider;
  let pool: IdentityPool;
  let handler: ReturnType<typeof createHttpHandler>;
  const server = http.createServer((req, res) => handler(req, res));
  let clientId: string;
  let tokens: { access_token: string; refresh_token: string };

  async function makeServer(identity?: SessionIdentity) {
    if (identity) seen.push(identity);
    const s = new McpServer({ name: 'oauth-test', version: '0.0.0' });
    annotateTools(s);
    s.registerTool('task_get', { description: 'Fetch a task', inputSchema: { id: z.string() } }, async ({ id }) => ({
      content: [{ type: 'text', text: `task ${id} as ${identity?.pubkey ?? 'nobody'}` }],
    }));
    return s;
  }

  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = new URL(`http://localhost:${(server.address() as AddressInfo).port}`);
    provider = new HolonsOAuthProvider({
      store: new OAuthStore(),
      publicUrl: base,
      connectRelays: RELAYS,
      holonsId: { url: ID, clientId: 'mcp' },
      fetch: fakeIdFetch,
      connector: fake.connector,
    });
    pool = new IdentityPool({
      resume: async (grant) => ({ ...remoteSignerFromSecretKey(userSk), close: async () => void closed.push(grant.id) }),
      build: async (signer) => ({ signer }),
    });
    handler = createHttpHandler(makeServer, { oauth: { provider, identities: pool, publicUrl: base } });
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const at = (path: string) => new URL(path, base);

  it('publishes resource and authorization server metadata', async () => {
    const prm = await (await fetch(at('/.well-known/oauth-protected-resource/mcp'))).json();
    expect(prm).toMatchObject({ resource: at('/mcp').href, authorization_servers: [base.href], scopes_supported: ['holons'] });
    const as = await (await fetch(at('/.well-known/oauth-authorization-server'))).json();
    expect(as).toMatchObject({
      authorization_endpoint: at('/authorize').href,
      token_endpoint: at('/token').href,
      registration_endpoint: at('/register').href,
      revocation_endpoint: at('/revoke').href,
      code_challenge_methods_supported: ['S256'],
    });
  });

  it('refuses /mcp without a token and points to the metadata', async () => {
    const res = await fetch(at('/mcp'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain(at('/.well-known/oauth-protected-resource/mcp').href);
  });

  it('registers a client, shows the connect page, and issues a code once the signer answers', async () => {
    const reg = await fetch(at('/register'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'Test Client', token_endpoint_auth_method: 'none' }),
    });
    expect(reg.status).toBe(201);
    clientId = (await reg.json()).client_id;

    const q = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz',
      scope: 'holons',
    });
    const auth = await fetch(at(`/authorize?${q}`), { redirect: 'manual' });
    expect(auth.status).toBe(302);
    const pageUrl = new URL(auth.headers.get('location')!);
    expect(pageUrl.pathname).toMatch(/^\/oauth\/connect\/[\w-]+$/);

    const html = await (await fetch(pageUrl)).text();
    expect(html).toContain('Test Client');
    expect(html).toContain('localhost:9999');
    expect(html).toContain('nostrconnect://');
    expect(html).toContain('<svg');
    expect(html).toContain('Sign in with Holons');

    const status = () => fetch(`${pageUrl.href}/status`).then((r) => r.json());
    expect((await status()).state).toBe('waiting');
    fake.answer();
    await new Promise((r) => setTimeout(r, 10));
    const done = await status();
    expect(done.state).toBe('connected');
    const back = new URL(done.redirect);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('xyz');

    // A wrong verifier is refused; the right one gets tokens.
    const exchange = (code_verifier: string) =>
      fetch(at('/token'), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: back.searchParams.get('code')!, code_verifier, client_id: clientId, redirect_uri: REDIRECT }),
      });
    expect((await exchange('wrong-verifier-wrong-verifier-wrong-verifier')).status).toBe(400);
    const ok = await exchange(verifier);
    expect(ok.status).toBe(200);
    tokens = await ok.json();
    expect(tokens).toMatchObject({ token_type: 'bearer', scope: 'holons' });
    expect(tokens.refresh_token).toBeTruthy();
  });

  it('opens MCP sessions that act as the user who granted them', async () => {
    const client = new Client({ name: 'c', version: '0.0.0' });
    const transport = new StreamableHTTPClientTransport(at('/mcp'), {
      requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } },
    });
    await client.connect(transport);
    const r = await client.callTool({ name: 'task_get', arguments: { id: 'q1' } });
    expect(r.content).toEqual([{ type: 'text', text: `task q1 as ${user.pubkey}` }]);
    expect(seen.at(-1)?.pubkey).toBe(user.pubkey);

    // The session id alone, with another token or none, gets nothing.
    const stray = await fetch(at('/mcp'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-session-id': transport.sessionId! },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(stray.status).toBe(401);
    await client.close();
  });

  const refresh = (refresh_token: string) =>
    fetch(at('/token'), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token, client_id: clientId }),
    });
  const mcpStatus = (access: string) =>
    fetch(at('/mcp'), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${access}` }, body: '{}' }).then((r) => r.status);

  /** A fresh grant for the test client, through the connect page. */
  async function newGrant(): Promise<{ access_token: string; refresh_token: string }> {
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256' });
    const pageUrl = new URL((await fetch(at(`/authorize?${q}`), { redirect: 'manual' })).headers.get('location')!);
    fake.answer();
    await new Promise((r) => setTimeout(r, 20));
    const { redirect } = await (await fetch(`${pageUrl.href}/status`)).json();
    const code = new URL(redirect).searchParams.get('code')!;
    const res = await fetch(at('/token'), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT }),
    });
    return res.json();
  }

  it('rotates refresh tokens, and a reused one ends the grant', async () => {
    const r1 = await refresh(tokens.refresh_token);
    expect(r1.status).toBe(200);
    const next = await r1.json();
    expect(await mcpStatus(next.access_token)).not.toBe(401);
    // The spent token comes back: someone copied it. Both holders lose the grant.
    const before = closed.length;
    expect((await refresh(tokens.refresh_token)).status).toBe(400);
    await new Promise((r) => setTimeout(r, 10));
    expect(await mcpStatus(next.access_token)).toBe(401);
    expect((await refresh(next.refresh_token)).status).toBe(400);
    expect(closed.length).toBeGreaterThanOrEqual(before);
  });

  it('ends the grant when its refresh token is revoked', async () => {
    const g = await newGrant();
    // Open a session so the grant has a live identity to close.
    const client = new Client({ name: 'r', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(at('/mcp'), { requestInit: { headers: { Authorization: `Bearer ${g.access_token}` } } }));
    const before = closed.length;
    const rv = await fetch(at('/revoke'), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: g.refresh_token, client_id: clientId }),
    });
    expect(rv.status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(closed.length).toBe(before + 1);
    expect(await mcpStatus(g.access_token)).toBe(401);
    await client.close().catch(() => {});
  });

  /** Leave the connect page for Holons ID: the state it was given. */
  async function toHolonsId(pageUrl: URL): Promise<URL> {
    const res = await fetch(`${pageUrl.href}/holons`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    return new URL(res.headers.get('location')!);
  }
  const callback = (state: string, extra = 'code=c1') =>
    fetch(at(`/oauth/connect/callback?${extra}&state=${encodeURIComponent(state)}`), { redirect: 'manual' });

  it('signs in with Holons ID: PKCE there, the code exchanged here for a signer on its own client key', async () => {
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'abc',
    });
    const pageUrl = new URL((await fetch(at(`/authorize?${q}`), { redirect: 'manual' })).headers.get('location')!);
    const page = await (await fetch(pageUrl)).text();
    expect(page).toContain('Sign in with Holons ID');
    const id = await toHolonsId(pageUrl);
    expect(id.origin + id.pathname).toBe(`${ID.origin}/authorize`);
    expect(id.searchParams.get('client_id')).toBe('mcp');
    expect(id.searchParams.get('redirect_uri')).toBe(at('/oauth/connect/callback').href);
    expect(id.searchParams.get('response_type')).toBe('code');
    expect(id.searchParams.get('code_challenge_method')).toBe('S256');

    const bunker = bunkerOn('wss://relay.example', 'once');
    // The signer's authorization ends in two minutes: so must the grant.
    idAnswer = signerAnswer(bunker, { expires_at: Math.floor(Date.now() / 1000) + 120 });
    idSeen.length = 0;
    const back = await callback(id.searchParams.get('state')!);
    expect(back.status).toBe(302);
    const code = new URL(back.headers.get('location')!);
    expect(code.searchParams.get('state')).toBe('abc');
    expect(code.searchParams.get('code')).toBeTruthy();
    // Server to server: the verifier behind the challenge, and the client key held here.
    const sent = idSeen[0]!;
    expect(sent).toMatchObject({ client_id: 'mcp', redirect_uri: at('/oauth/connect/callback').href, code: 'c1' });
    expect(createHash('sha256').update(String(sent.code_verifier)).digest('base64url')).toBe(id.searchParams.get('code_challenge'));
    expect(sent.client_pubkey).toBe(remoteSignerFromSecretKey(fake.keys.nostrconnect!).pubkey);
    expect(fake.keys.bunkerUrl).toBe(bunker);
    expect(Buffer.from(fake.keys.bunker!).equals(Buffer.from(fake.keys.nostrconnect!))).toBe(true);
    // Done: the same return again only finds the finished sign-in.
    expect((await callback(id.searchParams.get('state')!)).status).toBe(302);
    const t = await (
      await fetch(at('/token'), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: code.searchParams.get('code')!, code_verifier: verifier, client_id: clientId, redirect_uri: REDIRECT }),
      })
    ).json();
    expect(t.expires_in).toBeLessThanOrEqual(120);
    expect(t.expires_in).toBeGreaterThan(100);
  });

  async function startSignIn(): Promise<URL> {
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256' });
    return new URL((await fetch(at(`/authorize?${q}`), { redirect: 'manual' })).headers.get('location')!);
  }

  it('takes one return per sign-in, with a signer only on its own relays', async () => {
    const state = (await toHolonsId(await startSignIn())).searchParams.get('state')!;
    idAnswer = signerAnswer(bunkerOn('ws://10.0.0.1:7777', 'x'));
    const r1 = await callback(state);
    expect(r1.status).toBe(400);
    expect(await r1.text()).toContain('relay this server does not use');
    idAnswer = signerAnswer(bunkerOn('wss://relay.example', 'y'));
    expect((await callback(state)).status).toBe(409);
  });

  it('knows only the states it sent, and says so when Holons ID refused', async () => {
    expect((await callback('never-sent')).status).toBe(404);
    const state = (await toHolonsId(await startSignIn())).searchParams.get('state')!;
    const res = await callback(state, 'error=access_denied');
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('did not sign you in');
  });

  it('refuses a refusal or a malformed answer at /token', async () => {
    const state = (await toHolonsId(await startSignIn())).searchParams.get('state')!;
    idAnswer = { status: 400, body: { error: 'invalid_grant' } };
    const res = await callback(state);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('did not connect a signer');
  });

  it('refuses a signer that answers for another key than Holons ID named', async () => {
    const state = (await toHolonsId(await startSignIn())).searchParams.get('state')!;
    idAnswer = signerAnswer(bunkerOn('wss://relay.example', 'w'), { pubkey: signerPubkey });
    const res = await callback(state);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('another key');
  });

  it('refuses a signer that cannot prove the key it claims', async () => {
    const state = (await toHolonsId(await startSignIn())).searchParams.get('state')!;
    const liar = remoteSignerFromSecretKey(randomBytes(32));
    const original = fake.connector.bunker;
    fake.connector.bunker = async () => ({
      pubkey: user.pubkey, // claims the user's key…
      bunker: { pubkey: signerPubkey, relays: RELAYS, secret: null },
      signEvent: liar.signEvent, // …but signs with another
      close: async () => {},
    });
    try {
      idAnswer = signerAnswer(bunkerOn('wss://relay.example', 'z'));
      const res = await callback(state);
      expect(res.status).toBe(400);
      expect(await res.text()).toContain('prove');
    } finally {
      fake.connector.bunker = original;
    }
  });

  it('sends no-framing headers on the connect pages', async () => {
    const res = await fetch(await startSignIn());
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });

  it('answers an unknown connect request with an expiry page', async () => {
    const res = await fetch(at('/oauth/connect/nope'));
    expect(res.status).toBe(404);
    expect(await res.text()).toContain('expired');
  });
});

describe('OAuth state at rest', () => {
  const key = stateKey('a test secret, long enough');

  it('round-trips sealed state and refuses another key', () => {
    const sealed = sealState({ a: 1 }, key);
    expect(openState(sealed, key)).toEqual({ a: 1 });
    expect(() => openState(sealed, stateKey('another secret, long enough'))).toThrow();
  });

  it('keeps grants across restarts, encrypted, with tokens only as hashes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-oauth-'));
    const a = fileStore(dir, key);
    a.putGrant({ id: 'g1', clientId: 'c', pubkey: user.pubkey, signerPubkey, relays: RELAYS, clientSecretKey: 'ab'.repeat(32), scopes: ['holons'], createdAt: 1, expiresAt: 4_000_000_000 });
    a.putTokens({ 'secret-access-token': { kind: 'access', grantId: 'g1', expiresAt: 4_000_000_000 } });
    const raw = readFileSync(join(dir, 'mcp-oauth-state.json'), 'utf8');
    expect(raw).not.toContain('ab'.repeat(32));
    expect(raw).not.toContain(user.pubkey);
    const inside = JSON.stringify(openState(raw, key));
    expect(inside).not.toContain('secret-access-token');

    const b = fileStore(dir, key);
    expect(b.getGrant('g1')?.pubkey).toBe(user.pubkey);
    expect(b.getToken('secret-access-token')?.grantId).toBe('g1');
    expect(() => fileStore(dir, stateKey('the wrong secret entirely'))).toThrow(/HOLONS_MCP_STATE_KEY/);
  });

  it('stores several tokens in one write', () => {
    let writes = 0;
    const s = new OAuthStore(() => void writes++);
    s.putTokens({
      a: { kind: 'access', grantId: 'g', expiresAt: 10 },
      r: { kind: 'refresh', grantId: 'g', expiresAt: 10 },
    });
    expect(writes).toBe(1);
    expect([s.getToken('a')?.kind, s.getToken('r')?.kind]).toEqual(['access', 'refresh']);
  });

  it('sweeps expired grants with their tokens', () => {
    const s = new OAuthStore();
    s.putGrant({ id: 'old', clientId: 'c', pubkey: user.pubkey, signerPubkey, relays: RELAYS, clientSecretKey: 'cd'.repeat(32), scopes: ['holons'], createdAt: 1, expiresAt: 10 });
    s.putTokens({ t: { kind: 'refresh', grantId: 'old', expiresAt: 10 } });
    s.sweep(11);
    expect(s.getGrant('old')).toBeUndefined();
    expect(s.getToken('t')).toBeUndefined();
  });
});
