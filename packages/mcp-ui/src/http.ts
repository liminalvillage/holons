// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The server over HTTP. `/mcp` speaks Streamable HTTP, the transport remote
// MCP clients use (Claude's custom connectors among them): one session per
// client, each with its own McpServer, kept until the client ends it with a
// DELETE. `/sse` + `/messages` keep the older SSE transport for clients that
// still use it. Anything else answers with the server's name.
//
// There is no authentication here yet: whoever reaches the port acts with
// this server's key. Keep it on localhost or behind a private network until
// OAuth is in front of it.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';

export const SERVER_INFO = { name: 'holons-mcp-ui', version: '0.1.0' };

export interface HttpOptions {
  /** Host headers to accept on /mcp (DNS-rebinding protection); unset accepts any. */
  allowedHosts?: string[];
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
 * McpServer for each session, so sessions never share a transport.
 */
export function createHttpHandler(makeServer: () => Promise<McpServer>, options: HttpOptions = {}) {
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  let sse: SSEServerTransport | undefined;

  async function handleMcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const sessionId = req.headers['mcp-session-id'];
    const id = Array.isArray(sessionId) ? sessionId[0] : sessionId;
    const body = req.method === 'POST' ? await readJson(req).catch(() => Symbol.for('bad-json')) : undefined;
    if (body === Symbol.for('bad-json')) return jsonRpcError(res, 400, 'Parse error: the body is not JSON');

    let transport = id ? sessions.get(id) : undefined;
    if (!transport) {
      if (id) return jsonRpcError(res, 404, 'Session not found: start a new one with an initialize request');
      if (req.method !== 'POST' || !isInitializeRequest(body)) {
        return jsonRpcError(res, 400, 'No session: send an initialize request first, without an mcp-session-id header');
      }
      const created = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => void sessions.set(sid, created),
        ...(options.allowedHosts?.length ? { enableDnsRebindingProtection: true, allowedHosts: options.allowedHosts } : {}),
      });
      created.onclose = () => {
        if (created.sessionId) sessions.delete(created.sessionId);
      };
      await (await makeServer()).connect(created);
      transport = created;
    }
    await transport.handleRequest(req, res, body);
  }

  async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '/').split('?')[0];
    try {
      if (path === '/mcp') return await handleMcp(req, res);
      if (req.method === 'GET' && path === '/sse') {
        sse = new SSEServerTransport('/messages', res);
        await (await makeServer()).connect(sse);
        return;
      }
      if (req.method === 'POST' && path === '/messages') {
        if (!sse) {
          res.writeHead(400);
          res.end('No SSE connection');
          return;
        }
        await sse.handlePostMessage(req, res, await readJson(req));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(SERVER_INFO));
    } catch (err) {
      console.error('[holons-mcp-ui] http request failed:', err);
      if (!res.headersSent) jsonRpcError(res, 500, `Internal error: ${(err as Error)?.message ?? String(err)}`);
    }
  }

  return Object.assign(handler, { sessionCount: () => sessions.size });
}
