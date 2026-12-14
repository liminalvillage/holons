// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { annotateTools } from './annotations.js';
import { createHttpHandler } from './http.js';

async function makeServer() {
  const server = new McpServer({ name: 'http-test', version: '0.0.0' });
  annotateTools(server);
  server.registerTool('task_get', { description: 'Fetch a task', inputSchema: { id: z.string() } }, async ({ id }) => ({
    content: [{ type: 'text', text: `task ${id}` }],
  }));
  return server;
}

describe('Streamable HTTP at /mcp', () => {
  const handler = createHttpHandler(makeServer);
  const server = http.createServer(handler);
  let url: URL;

  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('lists annotated tools and calls one, over a session of its own', async () => {
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(url));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['task_get']);
    expect(tools[0]).toMatchObject({ title: 'Get task', annotations: { readOnlyHint: true } });
    const result = await client.callTool({ name: 'task_get', arguments: { id: 'q1' } });
    expect(result.content).toEqual([{ type: 'text', text: 'task q1' }]);
    expect(handler.sessionCount()).toBe(1);
    await client.close();
  });

  it('keeps two clients apart', async () => {
    const a = new Client({ name: 'a', version: '0.0.0' });
    const b = new Client({ name: 'b', version: '0.0.0' });
    const ta = new StreamableHTTPClientTransport(url);
    const tb = new StreamableHTTPClientTransport(url);
    await a.connect(ta);
    await b.connect(tb);
    expect(ta.sessionId).toBeTruthy();
    expect(ta.sessionId).not.toBe(tb.sessionId);
    await ta.terminateSession();
    expect((await b.listTools()).tools).toHaveLength(1);
    await a.close();
    await b.close();
  });

  it('refuses a request with no session that is not an initialize', async () => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/initialize/);
  });

  it('answers an unknown session with 404', async () => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-session-id': 'nope' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(res.status).toBe(404);
  });
});
