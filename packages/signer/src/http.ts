// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The control API: how the web server (and only it) tells the signer which
// client key may sign as which subject. Every request but /v1/health is
// HMAC-signed with SIGNER_API_SECRET (`@holons/core/auth`
// `signControlRequest`): method, path, timestamp, a single-use nonce and the
// body hash. Bind it to a private interface; it never needs to be public.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { CONTROL_MAX_SKEW_S, SIGNER_SHARED_KEY_PATH, verifyControlRequest } from '@holons/core/auth';
import type { SignerService } from './service.js';

const MAX_BODY = 16 * 1024;

export interface ControlServerOptions {
  service: SignerService;
  /** SIGNER_API_SECRET (≥ 32 chars), shared with the web server. */
  secret: string;
  log?: (msg: string) => void;
}

function nonceCache() {
  const seen = new Map<string, number>();
  return (nonce: string) => {
    const t = Date.now();
    for (const [n, at] of seen) {
      if (t - at > 2 * CONTROL_MAX_SKEW_S * 1000) seen.delete(n);
      else break;
    }
    if (seen.has(nonce)) return true;
    seen.set(nonce, t);
    return false;
  };
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** The request handler (exported for tests and for embedding in another server). */
export function createControlHandler(opts: ControlServerOptions) {
  if (!opts.secret || opts.secret.length < 32) throw new Error('signer: SIGNER_API_SECRET must be at least 32 characters');
  const { service } = opts;
  const seen = nonceCache();
  const log = opts.log ?? (() => {});

  return async function handler(req: IncomingMessage, res: ServerResponse) {
    const path = (req.url || '/').split('?')[0];
    try {
      if (req.method === 'GET' && path === '/v1/health') return send(res, 200, { ok: true, pubkey: service.bunkerPubkey });
      if (req.method !== 'POST') return send(res, 405, { error: 'method not allowed' });
      const body = await readBody(req);
      const verdict = verifyControlRequest({
        secret: opts.secret,
        method: 'POST',
        path,
        body,
        header: req.headers.authorization,
        seen,
      });
      if (!verdict.ok) return send(res, 401, { error: verdict.reason });
      let input: Record<string, unknown>;
      try {
        input = body ? JSON.parse(body) : {};
      } catch {
        return send(res, 400, { error: 'invalid JSON' });
      }
      // Offboarding may name the member by pubkey instead of subject.
      let subject = String(input.subject ?? '');
      if (!subject && typeof input.pubkey === 'string') subject = (await service.subjectOf(input.pubkey)) ?? '';
      if (!subject && path.startsWith('/v1/subjects/')) return send(res, 404, { error: 'unknown subject' });
      switch (path) {
        case '/v1/accounts/resolve':
          return send(res, 200, { account: await service.resolveSignIn(String(input.signIn ?? '')) });
        case '/v1/accounts/of':
          return send(res, 200, { account: await service.accountOfKey(String(input.key ?? '')) });
        case '/v1/accounts/open':
          return send(res, 200, await service.openAccount(input as never));
        case '/v1/accounts/link':
          return send(res, 200, await service.linkSignIn(String(input.account ?? ''), String(input.signIn ?? '')));
        case '/v1/accounts/unlink':
          return send(res, 200, await service.unlinkSignIn(String(input.account ?? ''), String(input.signIn ?? '')));
        case '/v1/accounts/signins':
          return send(res, 200, { signIns: await service.signIns(String(input.account ?? '')) });
        case '/v1/release':
          return send(res, 200, await service.release(input as never));
        case '/v1/authorize':
          return send(res, 200, await service.authorize(input as never));
        case '/v1/revoke':
          return send(res, 200, await service.revoke(input as never));
        case '/v1/subjects/ensure':
          return send(res, 200, await service.ensureSubject(subject));
        case '/v1/subjects/lookup': {
          const r = await service.lookup(subject);
          return r ? send(res, 200, r) : send(res, 404, { error: 'unknown subject' });
        }
        case '/v1/subjects/suspend':
          return send(res, 200, await service.setStatus(subject, 'suspended'));
        case '/v1/subjects/resume':
          return send(res, 200, await service.setStatus(subject, 'active'));
        case '/v1/subjects/rotate':
          return send(res, 200, await service.rotate(subject));
        case SIGNER_SHARED_KEY_PATH:
          return send(res, 200, { key: await service.sharedKey(String(input.context ?? '')) });
        case '/v1/audit':
          return send(res, 200, await service.readAudit({ subject: subject || undefined, limit: Number(input.limit) || 200 }));
        default:
          return send(res, 404, { error: 'not found' });
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log(`control ${path}: ${msg}`);
      // Our own refusals carry a `signer:` prefix and are safe to return.
      return send(res, msg.startsWith('signer:') ? 400 : 500, { error: msg.startsWith('signer:') ? msg : 'internal error' });
    }
  };
}

/** Listen on `host:port` (default 127.0.0.1). */
export function startControlServer(opts: ControlServerOptions & { port: number; host?: string }): Promise<Server> {
  const server = createServer(createControlHandler(opts));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host ?? '127.0.0.1', () => resolve(server));
  });
}
