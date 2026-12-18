// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The OAuth 2.1 authorization server for remote MCP clients. The MCP SDK's
// router speaks the protocol (metadata, dynamic client registration, PKCE,
// token, revoke); this provider decides what a grant IS: a NIP-46 signer
// that has accepted a client key this server holds for the grant. The
// user's own key never reaches this server.
//
// A user connects their signer at /oauth/connect/<request> in one of two ways:
//
//   1. Their own signer app (nsec.app, Amber, …) answers a nostrconnect://
//      URI shown as a link and a QR code.
//   2. "Sign in with Holons ID": the browser goes to Holons ID (`apps/id`,
//      client `custody: "signer"`) with PKCE, and comes back to
//      /oauth/connect/callback with a code. This server exchanges it, server
//      to server, for a bunker:// connection to the Holons ID signer that
//      only answers the client key held here.
//
// Either way the signer answers for the user's pubkey, an authorization code
// goes back to the client, and the code becomes a grant with tokens.
import { createHash, randomBytes } from 'node:crypto';
import express, { type Response, type Router } from 'express';
import QRCode from 'qrcode';
import type { OAuthServerProvider, AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { InvalidGrantError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { parseBunkerUrl, SIGNER_DEFAULT_KINDS, type BunkerPointerLike } from '@holons/core/auth';
import { remoteSignerFromBunker, remoteSignerFromNostrConnect, remoteSignerFromSecretKey } from '@holons/core/holosphere';
import { OAuthStore, type Grant } from './store.js';

/** The one scope: act as the signed-in user in Holons. */
export const HOLONS_SCOPE = 'holons';

/** A signer that has accepted our client key. */
export interface ConnectedSigner {
  /** The user's pubkey (64-hex). */
  pubkey: string;
  /** Where to reach the signer again, without its one-time secret. */
  bunker: BunkerPointerLike;
  /** Signs as `pubkey`; core refuses an answer that does not verify for it. */
  signEvent(t: { kind: number; created_at: number; tags: string[][]; content: string }): Promise<{ pubkey: string; sig: string }>;
  close(): Promise<void>;
}

/** How this server reaches signers. Tests swap it for a fake. */
export interface SignerConnector {
  nostrConnect(opts: { relays: string[]; name: string; url: string; perms: string[]; signal: AbortSignal }): {
    uri: string;
    clientSecretKey: Uint8Array;
    connected: Promise<ConnectedSigner>;
  };
  bunker(bunker: string, clientSecretKey: Uint8Array): Promise<ConnectedSigner>;
}

export const defaultConnector: SignerConnector = {
  nostrConnect({ relays, name, url, perms, signal }) {
    const s = remoteSignerFromNostrConnect({ relays, name, url, perms, maxWait: signal });
    return { uri: s.uri, clientSecretKey: s.clientSecretKey, connected: s.connected };
  },
  async bunker(bunker, clientSecretKey) {
    const bp = parseBunkerUrl(bunker);
    if (!bp) throw new Error('not a bunker:// URL');
    const r = await remoteSignerFromBunker({ bunker: bp, clientSecretKey });
    return { pubkey: r.pubkey, bunker: { ...bp, secret: null }, signEvent: r.signEvent, close: r.close as () => Promise<void> };
  },
};

export interface ProviderOptions {
  store: OAuthStore;
  /** This server's public origin, e.g. https://mcp.holons.io */
  publicUrl: URL;
  /** Relays a signer app answers a nostrconnect URI on. */
  connectRelays: string[];
  /** Holons ID, for "Sign in with Holons ID": its origin and this server's client id there. */
  holonsId?: { url: URL; clientId: string };
  /** For the server-to-server code exchange with Holons ID (tests). */
  fetch?: typeof fetch;
  connector?: SignerConnector;
  /** Access token lifetime (s). Default 1 hour. */
  accessTtlS?: number;
  /** Grant lifetime (s), which bounds refresh tokens. Default 30 days. */
  grantTtlS?: number;
  now?: () => number;
}

type PendingState = 'waiting' | 'connected' | 'failed';

interface Pending {
  id: string;
  client: OAuthClientInformationFull;
  params: AuthorizationParams;
  clientSecretKey: Uint8Array;
  uri: string;
  abort: AbortController;
  state: PendingState;
  redirect?: string;
  error?: string;
  createdAt: number;
  ip: string;
  bunkerTried?: boolean;
  /** The trip to Holons ID, once the person chose it: PKCE verifier and state. */
  idVerifier?: string;
  idState?: string;
  /** When the signer's own authorization ends (s), if it said. */
  signerExpiresAt?: number;
}

interface CodeRecord {
  clientId: string;
  params: AuthorizationParams;
  signer: Pick<ConnectedSigner, 'pubkey' | 'bunker'>;
  clientSecretKey: string;
  signerExpiresAt?: number;
  expiresAt: number;
}

const PENDING_TTL_S = 600;
/** Each pending sign-in holds a relay subscription: bound how many can wait at once. */
const MAX_PENDING = 200;
/** …and how many one client address can hold. */
const MAX_PENDING_PER_IP = 10;
/** How long a signer gets to answer the bunker connect or the key proof. */
const SIGNER_TIMEOUT_MS = 20_000;

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([
    p.finally(() => clearTimeout(t)),
    new Promise<never>((_, reject) => {
      t = setTimeout(() => reject(new Error(`${what} did not answer in time`)), ms);
    }),
  ]);
}
const CODE_TTL_S = 120;
const token = () => randomBytes(32).toString('base64url');

/** NIP-46 permissions a Holons session needs: the kinds it writes, and NIP-44. */
export const CONNECT_PERMS = [
  ...SIGNER_DEFAULT_KINDS.map((k) => `sign_event:${k}`),
  'nip44_encrypt',
  'nip44_decrypt',
];

export class HolonsOAuthProvider implements OAuthServerProvider {
  private readonly pending = new Map<string, Pending>();
  private readonly codes = new Map<string, CodeRecord>();
  private readonly connector: SignerConnector;
  private readonly now: () => number;
  private readonly accessTtlS: number;
  private readonly grantTtlS: number;
  /** Called when a grant ends, so open sessions acting under it are closed. */
  onGrantRevoked?: (grantId: string) => void;

  constructor(private readonly opts: ProviderOptions) {
    this.connector = opts.connector ?? defaultConnector;
    this.now = opts.now ?? (() => Math.floor(Date.now() / 1000));
    this.accessTtlS = opts.accessTtlS ?? 3600;
    this.grantTtlS = opts.grantTtlS ?? 30 * 86400;
  }

  get clientsStore(): OAuthRegisteredClientsStore {
    const store = this.opts.store;
    return {
      getClient: (id) => store.getClient(id),
      registerClient: (client) => {
        const full = {
          ...client,
          client_id: randomBytes(16).toString('hex'),
          client_id_issued_at: this.now(),
        } as OAuthClientInformationFull;
        store.putClient(full);
        return full;
      },
    };
  }

  /** Start a connection attempt and send the browser to its page. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    this.sweep();
    const ip = res.req?.ip ?? '';
    let fromIp = 0;
    for (const q of this.pending.values()) if (q.ip === ip && q.state === 'waiting') fromIp++;
    if (this.pending.size >= MAX_PENDING || fromIp >= MAX_PENDING_PER_IP) {
      res.status(503).set('Retry-After', '60').type('html').send(page('Too many sign-ins at once', '<p>Try again in a minute.</p>'));
      return;
    }
    const id = token();
    const abort = new AbortController();
    const nc = this.connector.nostrConnect({
      relays: this.opts.connectRelays,
      name: client.client_name ? `${client.client_name} via Holons MCP` : 'Holons MCP',
      url: this.opts.publicUrl.origin,
      perms: CONNECT_PERMS,
      signal: abort.signal,
    });
    const p: Pending = {
      id,
      client,
      params,
      clientSecretKey: nc.clientSecretKey,
      uri: nc.uri,
      abort,
      state: 'waiting',
      createdAt: this.now(),
      ip,
    };
    this.pending.set(id, p);
    nc.connected.then(
      (signer) => this.complete(p, signer).catch((err) => this.fail(p, err)),
      (err) => {
        if (p.state === 'waiting' && !abort.signal.aborted) {
          p.state = 'failed';
          p.error = (err as Error)?.message ?? String(err);
        }
      },
    );
    res.redirect(302, new URL(`/oauth/connect/${id}`, this.opts.publicUrl).href);
  }

  /**
   * A signer accepted the client key. Before trusting the pubkey it claims,
   * it must sign a fresh challenge as that key (a NIP-42-shaped event bound
   * to this server, useless to any relay). Then mint a code and point the
   * browser back to the client.
   */
  private async complete(p: Pending, signer: ConnectedSigner): Promise<void> {
    try {
      if (p.state !== 'waiting') return;
      const challenge = randomBytes(16).toString('hex');
      const proof = await withTimeout(
        signer.signEvent({
          kind: 22242,
          created_at: this.now(),
          tags: [
            ['relay', this.opts.publicUrl.origin],
            ['challenge', challenge],
          ],
          content: '',
        }),
        SIGNER_TIMEOUT_MS,
        'The signer',
      );
      if (proof.pubkey.toLowerCase() !== signer.pubkey.toLowerCase()) throw new Error('The signer could not prove it holds this key');
    } finally {
      void signer.close().catch(() => {});
    }
    if (p.state !== 'waiting') return;
    p.abort.abort();
    const code = token();
    this.codes.set(code, {
      clientId: p.client.client_id,
      params: p.params,
      signer: { pubkey: signer.pubkey.toLowerCase(), bunker: signer.bunker },
      clientSecretKey: bytesToHex(p.clientSecretKey),
      signerExpiresAt: p.signerExpiresAt,
      expiresAt: this.now() + CODE_TTL_S,
    });
    const to = new URL(p.params.redirectUri);
    to.searchParams.set('code', code);
    if (p.params.state !== undefined) to.searchParams.set('state', p.params.state);
    p.state = 'connected';
    p.redirect = to.href;
  }

  private fail(p: Pending, err: unknown): void {
    if (p.state !== 'waiting') return;
    p.abort.abort();
    p.state = 'failed';
    p.error = (err as Error)?.message ?? String(err);
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    const rec = this.liveCode(client, code);
    return rec.params.codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
    _verifier?: string,
    redirectUri?: string,
  ): Promise<OAuthTokens> {
    const rec = this.liveCode(client, code);
    this.codes.delete(code);
    if (redirectUri && redirectUri !== rec.params.redirectUri) throw new InvalidGrantError('redirect_uri does not match');
    const now = this.now();
    const grant: Grant = {
      id: token(),
      clientId: client.client_id,
      pubkey: rec.signer.pubkey,
      signerPubkey: rec.signer.bunker.pubkey,
      relays: rec.signer.bunker.relays,
      clientSecretKey: rec.clientSecretKey,
      scopes: [HOLONS_SCOPE],
      createdAt: now,
      // Never past the signer's own authorization: the grant would only fail then.
      expiresAt: Math.min(now + this.grantTtlS, rec.signerExpiresAt ?? Infinity),
    };
    this.opts.store.putGrant(grant);
    return this.issue(grant);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string): Promise<OAuthTokens> {
    const rec = this.opts.store.getToken(refreshToken);
    const grant = rec && this.opts.store.getGrant(rec.grantId);
    if (rec?.kind === 'spent' && grant) {
      // A refresh token used twice: one of the two holders stole it. End the grant for both.
      this.opts.store.deleteGrant(grant.id);
      this.onGrantRevoked?.(grant.id);
      throw new InvalidGrantError('Refresh token reused; this connection has been ended');
    }
    if (!rec || rec.kind !== 'refresh' || !grant || grant.clientId !== client.client_id || rec.expiresAt <= this.now()) {
      throw new InvalidGrantError('Unknown or expired refresh token');
    }
    // Rotate: the old refresh token is spent, and remembered as spent.
    this.opts.store.putToken(refreshToken, { kind: 'spent', grantId: grant.id, expiresAt: grant.expiresAt });
    return this.issue(grant);
  }

  private issue(grant: Grant): OAuthTokens {
    const now = this.now();
    const access = token();
    const refresh = token();
    const accessExp = Math.min(now + this.accessTtlS, grant.expiresAt);
    this.opts.store.putToken(access, { kind: 'access', grantId: grant.id, expiresAt: accessExp });
    this.opts.store.putToken(refresh, { kind: 'refresh', grantId: grant.id, expiresAt: grant.expiresAt });
    return {
      access_token: access,
      token_type: 'bearer',
      expires_in: accessExp - now,
      refresh_token: refresh,
      scope: grant.scopes.join(' '),
    };
  }

  async verifyAccessToken(tok: string): Promise<AuthInfo> {
    const rec = this.opts.store.getToken(tok);
    const grant = rec && this.opts.store.getGrant(rec.grantId);
    if (!rec || rec.kind !== 'access' || !grant || rec.expiresAt <= this.now()) {
      throw new InvalidTokenError('Unknown or expired access token');
    }
    return {
      token: tok,
      clientId: grant.clientId,
      scopes: grant.scopes,
      expiresAt: rec.expiresAt,
      extra: { grantId: grant.id, pubkey: grant.pubkey },
    };
  }

  /** Revoking a refresh token ends the whole grant; an access token ends alone. */
  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const rec = this.opts.store.getToken(request.token);
    const grant = rec && this.opts.store.getGrant(rec.grantId);
    if (!rec || !grant || grant.clientId !== client.client_id) return;
    if (rec.kind !== 'access') {
      this.opts.store.deleteGrant(grant.id);
      this.onGrantRevoked?.(grant.id);
    } else {
      this.opts.store.deleteToken(request.token);
    }
  }

  /** The grant behind a verified token. */
  grant(id: string): Grant | undefined {
    return this.opts.store.getGrant(id);
  }

  private liveCode(client: OAuthClientInformationFull, code: string): CodeRecord {
    const rec = this.codes.get(code);
    if (!rec || rec.clientId !== client.client_id || rec.expiresAt <= this.now()) {
      throw new InvalidGrantError('Unknown or expired authorization code');
    }
    return rec;
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, p] of this.pending) {
      if (p.createdAt + PENDING_TTL_S <= now) {
        p.abort.abort();
        this.pending.delete(id);
      }
    }
    for (const [c, r] of this.codes) if (r.expiresAt <= now) this.codes.delete(c);
    this.opts.store.sweep(now);
  }

  private callbackUrl(): string {
    return new URL('/oauth/connect/callback', this.opts.publicUrl).href;
  }

  /** The code from Holons ID → a signer connection for this sign-in's client key. */
  private async exchangeWithHolonsId(
    p: Pending,
    code: string,
  ): Promise<{ bunker: string; pubkey: string; expiresAt?: number }> {
    const id = this.opts.holonsId;
    if (!id || !code || !p.idVerifier) throw new Error('Holons ID sent no code.');
    let res: globalThis.Response;
    try {
      res = await withTimeout(
        (this.opts.fetch ?? fetch)(new URL('/token', id.url), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            client_id: id.clientId,
            redirect_uri: this.callbackUrl(),
            code,
            code_verifier: p.idVerifier,
            client_pubkey: publicKeyOf(p.clientSecretKey),
          }),
        }),
        SIGNER_TIMEOUT_MS,
        'Holons ID',
      );
    } catch {
      throw new Error('Holons ID could not be reached.');
    }
    const body = (await res.json().catch(() => ({}))) as { bunker?: unknown; pubkey?: unknown; expires_at?: unknown };
    const pubkey = String(body.pubkey ?? '').toLowerCase();
    if (!res.ok || typeof body.bunker !== 'string' || !/^[0-9a-f]{64}$/.test(pubkey)) {
      throw new Error('Holons ID did not connect a signer.');
    }
    const exp = Number(body.expires_at);
    return { bunker: body.bunker, pubkey, ...(Number.isInteger(exp) ? { expiresAt: exp } : {}) };
  }

  /** The routes a browser sees while connecting a signer. */
  connectRouter(): Router {
    const router = express.Router();
    // These pages ask for consent: never inside someone else's frame.
    router.use('/oauth/connect', (_req, res, next) => {
      res.set('X-Frame-Options', 'DENY');
      res.set('Content-Security-Policy', "frame-ancestors 'none'");
      res.set('Referrer-Policy', 'no-referrer');
      next();
    });
    const find = (id: string) => {
      const p = this.pending.get(id);
      return p && p.createdAt + PENDING_TTL_S > this.now() ? p : undefined;
    };
    const gone = (res: Response) =>
      res.status(404).type('html').send(page('This sign-in has expired', '<p>Go back to your app and connect again.</p>'));

    // "Sign in with Holons ID": send the browser there with PKCE. The code
    // comes back to /oauth/connect/callback, and only this server can use it.
    router.get('/oauth/connect/:id/holons', (req, res) => {
      const p = find(req.params.id);
      const id = this.opts.holonsId;
      if (!p || !id || p.state !== 'waiting') return gone(res);
      p.idVerifier = token();
      p.idState = token();
      const to = new URL('/authorize', id.url);
      to.search = new URLSearchParams({
        client_id: id.clientId,
        redirect_uri: this.callbackUrl(),
        response_type: 'code',
        code_challenge: createHash('sha256').update(p.idVerifier).digest('base64url'),
        code_challenge_method: 'S256',
        state: p.idState,
      }).toString();
      res.redirect(302, to.href);
    });

    // Back from Holons ID. One attempt per sign-in; the bunker must be on the
    // relays this server uses.
    router.get('/oauth/connect/callback', async (req, res) => {
      const state = String(req.query.state ?? '');
      const p = state ? [...this.pending.values()].find((x) => x.idState === state && find(x.id)) : undefined;
      if (!p || !p.idVerifier) return gone(res);
      if (p.state === 'connected' && p.redirect) return res.redirect(302, p.redirect);
      const retry = `<p><a href="/oauth/connect/${esc(p.id)}">Back</a></p>`;
      if (p.state !== 'waiting' || p.bunkerTried) {
        return res.status(409).type('html').send(page('This sign-in was already tried', '<p>Go back to your app and connect again.</p>'));
      }
      if (req.query.error) {
        return res.status(400).type('html').send(page('Holons ID did not sign you in', retry));
      }
      p.bunkerTried = true;
      try {
        const answer = await this.exchangeWithHolonsId(p, String(req.query.code ?? ''));
        if (answer.expiresAt && answer.expiresAt > this.now()) p.signerExpiresAt = answer.expiresAt;
        const bp = parseBunkerUrl(answer.bunker);
        if (!bp) throw new Error('Holons ID sent no signer connection.');
        const allowed = new Set(this.opts.connectRelays.map(normRelay));
        if (!bp.relays.every((r) => allowed.has(normRelay(r)))) throw new Error('That signer is on a relay this server does not use.');
        const signer = await withTimeout(this.connector.bunker(answer.bunker, p.clientSecretKey), SIGNER_TIMEOUT_MS, 'The signer');
        if (signer.pubkey.toLowerCase() !== answer.pubkey) {
          void signer.close().catch(() => {});
          throw new Error('The signer answers for another key than Holons ID named.');
        }
        await this.complete(p, signer);
        if (!p.redirect) throw new Error('The signer did not finish connecting.');
        res.redirect(302, p.redirect);
      } catch (err) {
        this.fail(p, err);
        res.status(400).type('html').send(page('Could not reach your signer', `<p>${esc((err as Error).message)}</p>${retry}`));
      }
    });

    router.get('/oauth/connect/:id', async (req, res) => {
      const p = find(req.params.id);
      if (!p) return gone(res);
      if (p.state === 'connected' && p.redirect) return res.redirect(302, p.redirect);
      res.set('Cache-Control', 'no-store').type('html').send(await connectPage(p, !!this.opts.holonsId));
    });

    router.get('/oauth/connect/:id/status', (req, res) => {
      const p = find(req.params.id);
      res.set('Cache-Control', 'no-store');
      if (!p) return res.status(404).json({ state: 'expired' });
      res.json({ state: p.state, redirect: p.redirect, error: p.error });
    });

    return router;
  }
}

const publicKeyOf = (sk: Uint8Array): string => remoteSignerFromSecretKey(sk).pubkey;
const normRelay = (r: string): string => r.trim().replace(/\/+$/, '').toLowerCase();
const bytesToHex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function page(title: string, body: string, script = ''): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
:root{color-scheme:light dark;font-family:system-ui,sans-serif;line-height:1.5}
body{max-width:34rem;margin:3rem auto;padding:0 1.25rem}
h1{font-size:1.4rem}.who{padding:.75rem 1rem;border:1px solid #8884;border-radius:.5rem}
.qr{display:block;width:16rem;max-width:100%;margin:1rem 0;background:#fff;padding:.5rem;border-radius:.5rem}
.btn{display:inline-block;padding:.6rem 1rem;border-radius:.5rem;border:1px solid currentColor;text-decoration:none;font-weight:600}
code{word-break:break-all;font-size:.8rem}.muted{opacity:.7;font-size:.9rem}hr{border:0;border-top:1px solid #8884;margin:2rem 0}
</style></head><body><h1>${esc(title)}</h1>${body}${script ? `<script>${script}</script>` : ''}</body></html>`;
}

async function connectPage(p: Pending, holonsId: boolean): Promise<string> {
  const name = p.client.client_name ?? 'An MCP client';
  const host = new URL(p.params.redirectUri).host;
  const qr = await QRCode.toString(p.uri, { type: 'svg', margin: 1 });
  const holons = holonsId
    ? `<hr><h2>Or sign in with Holons ID</h2><p>By email, Google, Telegram or WhatsApp. Holons ID signs for you, and you can cut this app off from your account page there.</p>
<p><a class="btn" href="/oauth/connect/${esc(p.id)}/holons">Sign in with Holons ID</a></p>`
    : '';
  const body = `<div class="who"><strong>${esc(name)}</strong> wants to act as you in Holons.<br><span class="muted">It will return to <strong>${esc(host)}</strong>. Continue only if you started this from that app.</span></div>
<h2>Connect your signer</h2>
<p>Open your Nostr signer app (nsec.app, Amber, …) and scan this code, or open the link on the device that holds your signer. Your key stays in your signer: every signature goes through it, and you can revoke this connection there at any time.</p>
<div class="qr" aria-label="QR code of the connection link">${qr}</div>
<p><a class="btn" href="${esc(p.uri)}">Open in signer app</a></p>
<p class="muted">Or paste this into your signer:<br><code>${esc(p.uri)}</code></p>
${holons}
<p id="status" class="muted" role="status">Waiting for your signer…</p>`;
  const script = `(async function poll(){try{const r=await fetch(${JSON.stringify(`/oauth/connect/${p.id}/status`)},{cache:'no-store'});const s=await r.json();
if(s.state==='connected'&&s.redirect){document.getElementById('status').textContent='Connected. Returning to ${esc(name).replace(/'/g, '')}…';location.href=s.redirect;return}
if(s.state==='failed'||s.state==='expired'){document.getElementById('status').textContent=s.state==='failed'?'The signer did not connect: '+(s.error||'unknown error')+'. Reload to try again.':'This sign-in has expired. Go back to your app and connect again.';return}}catch(e){}
setTimeout(poll,1500)})();`;
  return page('Connect Holons', body, script);
}
