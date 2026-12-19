// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The server over HTTP. `/mcp` speaks Streamable HTTP, the transport remote
// MCP clients use (Claude's custom connectors among them): one session per
// client, each with its own McpServer, kept until the client ends it with a
// DELETE.
//
// With `oauth`, the server is also an OAuth 2.1 authorization server
// (oauth/provider.ts): `/mcp` needs a bearer token, and each session acts as
// the user who granted it, signing through their own NIP-46 signer. A
// session belongs to its grant: another grant's token cannot use it.
//
// Without `oauth` there is no authentication: whoever reaches the port acts
// with this server's key. Keep that on localhost or a private network. Only
// that mode keeps the older SSE transport (`/sse` + `/messages`).
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import express, { type Request, type Response } from 'express';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import type { SessionIdentity } from './server.js';
import { HOLONS_SCOPE, type HolonsOAuthProvider } from './oauth/provider.js';
import type { IdentityPool } from './oauth/identities.js';

export const SERVER_INFO = { name: 'holons-mcp-ui', version: '0.1.0' };

export interface OAuthHttpOptions {
  provider: HolonsOAuthProvider;
  identities: IdentityPool;
  /** The public origin clients reach this server at (the OAuth issuer). */
  publicUrl: URL;
  documentationUrl?: URL;
}

export interface HttpOptions {
  /** Host headers to accept on /mcp (DNS-rebinding protection); unset accepts any. */
  allowedHosts?: string[];
  /** Require OAuth on /mcp and act as each user. */
  oauth?: OAuthHttpOptions;
  /** Express `trust proxy` (behind a reverse proxy, so rate limits see the client's address). */
  trustProxy?: boolean | number | string;
}

interface Session {
  transport: StreamableHTTPServerTransport;
  grantId?: string;
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (!body) return resolve(undefined);
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function jsonRpcError(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

/**
 * A request handler for `http.createServer`. `makeServer` builds a fresh
 * McpServer for each session, given the user it acts as under OAuth.
 */
export function createHttpHandler(
  makeServer: (identity?: SessionIdentity) => Promise<McpServer>,
  options: HttpOptions = {},
) {
  const sessions = new Map<string, Session>();
  const oauth = options.oauth;
  const app = express();
  app.disable('x-powered-by');
  if (options.trustProxy !== undefined) app.set('trust proxy', options.trustProxy);

  async function handleMcp(req: Request, res: Response): Promise<void> {
    const grantId = oauth ? (req.auth?.extra?.grantId as string | undefined) : undefined;
    const sessionId = req.headers['mcp-session-id'];
    const id = Array.isArray(sessionId) ? sessionId[0] : sessionId;
    let body: unknown;
    if (req.method === 'POST') {
      try {
        body = await readJson(req);
      } catch {
        return jsonRpcError(res, 400, 'Parse error: the body is not JSON');
      }
    }

    let session = id ? sessions.get(id) : undefined;
    // Someone else's session looks like no session at all.
    if (session && session.grantId !== grantId) session = undefined;
    let transport = session?.transport;
    if (!session) {
      if (id) return jsonRpcError(res, 404, 'Session not found: start a new one with an initialize request');
      if (req.method !== 'POST' || !isInitializeRequest(body)) {
        return jsonRpcError(res, 400, 'No session: send an initialize request first, without an mcp-session-id header');
      }
      let identity: SessionIdentity | undefined;
      if (oauth) {
        const grant = grantId ? oauth.provider.grant(grantId) : undefined;
        if (!grant) return jsonRpcError(res, 401, 'This grant has ended: connect again');
        try {
          identity = await oauth.identities.acquire(grant);
        } catch (err) {
          console.error('[holons-mcp-ui] could not reach the signer for a grant:', (err as Error)?.message);
          return jsonRpcError(res, 502, 'Could not reach your signer. Check that it is online and still allows this connection.');
        }
      }
      const created = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => void sessions.set(sid, { transport: created, grantId }),
        ...(options.allowedHosts?.length ? { enableDnsRebindingProtection: true, allowedHosts: options.allowedHosts } : {}),
      });
      created.onclose = () => {
        if (created.sessionId) sessions.delete(created.sessionId);
        if (grantId) oauth?.identities.release(grantId);
      };
      try {
        await (await makeServer(identity)).connect(created);
      } catch (err) {
        if (grantId) oauth?.identities.release(grantId);
        throw err;
      }
      transport = created;
    }
    await transport!.handleRequest(req, res, body);
  }

  const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) =>
    fn(req, res).catch((err) => {
      console.error('[holons-mcp-ui] http request failed:', err);
      if (!res.headersSent) jsonRpcError(res, 500, `Internal error: ${(err as Error)?.message ?? String(err)}`);
    });

  if (oauth) {
    const resource = new URL('/mcp', oauth.publicUrl);
    app.use(
      mcpAuthRouter({
        provider: oauth.provider,
        issuerUrl: oauth.publicUrl,
        resourceServerUrl: resource,
        scopesSupported: [HOLONS_SCOPE],
        resourceName: 'Holons',
        serviceDocumentationUrl: oauth.documentationUrl,
      }),
    );
    app.use(oauth.provider.connectRouter());
    const bearer = requireBearerAuth({
      verifier: oauth.provider,
      requiredScopes: [HOLONS_SCOPE],
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource),
    });
    app.all('/mcp', bearer, wrap(handleMcp));
    // A revoked grant closes its sessions and its signer connection at once.
    oauth.provider.onGrantRevoked = (gid) => {
      for (const s of [...sessions.values()]) if (s.grantId === gid) void s.transport.close();
      void oauth.identities.close(gid);
    };
  } else {
    let sse: SSEServerTransport | undefined;
    app.all('/mcp', wrap(handleMcp));
    app.get(
      '/sse',
      wrap(async (_req, res) => {
        sse = new SSEServerTransport('/messages', res);
        await (await makeServer()).connect(sse);
      }),
    );
    app.post(
      '/messages',
      wrap(async (req, res) => {
        if (!sse) {
          res.status(400).send('No SSE connection');
          return;
        }
        await sse.handlePostMessage(req, res, await readJson(req));
      }),
    );
  }

  app.use((_req, res) => {
    res.json(SERVER_INFO);
  });

  return Object.assign(app, { sessionCount: () => sessions.size });
}
