// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * The Holons tools, in process. The same tool set every agent surface uses
 * (`@holons/mcp-ui`'s registrations over `@holons/core`) is mounted on an
 * MCP server linked to a client by an in-memory transport — no subprocess,
 * the bot's own HoloSphere instance, and MCP's input validation intact.
 *
 * The acting person differs per message, so `resolveActor` reads an
 * AsyncLocalStorage set around each call: concurrent groups never see each
 * other's sender.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  registerAllTools,
  type ToolDeps,
} from '@holons/mcp-ui/src/tools/index.js';
import type { SandboxTool } from '@holons/core/sandbox';
import type { SandboxActor } from '../types.js';

export interface ToolCallOutcome {
  content: string;
  isError: boolean;
}

/** Where the sandbox gets its tools from (mockable in tests). */
export interface ToolSource {
  readonly tools: SandboxTool[];
  call(
    name: string,
    input: Record<string, unknown>,
    actor: SandboxActor
  ): Promise<ToolCallOutcome>;
  close(): Promise<void>;
}

interface McpContentPart {
  type: string;
  text?: string;
}

function render(res: {
  content?: McpContentPart[];
  isError?: boolean;
}): string {
  const parts = (res.content ?? [])
    .map(p => (p.type === 'text' && p.text ? p.text : ''))
    .filter(Boolean);
  return parts.length ? parts.join('\n') : JSON.stringify(res);
}

export async function createInProcessToolSource(options: {
  holosphere: unknown;
  signerSecret: string | null;
}): Promise<ToolSource> {
  const actors = new AsyncLocalStorage<SandboxActor>();
  const deps: ToolDeps = {
    getHoloSphere: async () => options.holosphere,
    resolveActor: () => {
      const a = actors.getStore();
      // Outside a call there is no actor: tools that need one fail closed.
      if (!a) throw new Error('no acting member for this tool call');
      return { id: a.id, first_name: a.name };
    },
    getSignerSecret: () => options.signerSecret,
  };
  const server = new McpServer({
    name: 'holons-whatsapp-ui',
    version: '0.1.0',
  });
  await registerAllTools(server, deps);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'holons-whatsapp-ui', version: '0.1.0' });
  await client.connect(clientSide);
  const listed = await client.listTools();
  const tools: SandboxTool[] = listed.tools.map(t => ({
    name: t.name,
    description: t.description ?? '',
    inputSchema: (t.inputSchema ?? {
      type: 'object',
      properties: {},
    }) as Record<string, unknown>,
  }));

  return {
    tools,
    async call(name, input, actor) {
      try {
        const res = (await actors.run(actor, () =>
          client.callTool({ name, arguments: input })
        )) as { content?: McpContentPart[]; isError?: boolean };
        return { content: render(res), isError: res.isError === true };
      } catch (err) {
        return {
          content: `error: ${err instanceof Error ? err.message : String(err)}`,
          isError: true,
        };
      }
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}
