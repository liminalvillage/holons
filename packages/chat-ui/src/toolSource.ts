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
import type { ToolDeps } from '@holons/mcp-ui/src/tools/index.js';
import { signerFromSecretKey, type NostrSigner } from '@holons/core/holosphere';
import type { SandboxTool } from '@holons/core/sandbox';
import type { SandboxActor } from './types.js';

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
  /**
   * Set when a loaded extension listens to group chats (`observeChat`, see
   * `@holons/mcp-ui` tools/index.ts): the surface reports every message of
   * a bound group here. Absent: nobody listens, nothing to report.
   */
  observe?: (heard: HeardInChat) => void;
  close(): Promise<void>;
}

/** A group message as a chat surface heard it (the type of `@holons/mcp-ui`). */
export interface HeardInChat {
  platform: string;
  chatId: string;
  holonId: string;
  text: string;
  senderName?: string;
  at: number;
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
  /**
   * The signer of a member pubkey (the actor id), from the deployment's key
   * custody — `ChatKeys.signerForPubkey`. Without it tools that must sign as
   * the member (shift signups) refuse.
   */
  memberSigner?: (actorId: string) => NostrSigner | null;
  /** MCP client/server name, e.g. "holons-whatsapp-ui". */
  name?: string;
  /** Start even when a tool domain failed to load (default: refuse). */
  strict?: boolean;
}): Promise<ToolSource> {
  const name = options.name ?? 'holons-chat-ui';
  const actors = new AsyncLocalStorage<SandboxActor>();
  const deps: ToolDeps = {
    getHoloSphere: async () => options.holosphere,
    resolveActor: () => {
      const a = actors.getStore();
      // Outside a call there is no actor: tools that need one fail closed.
      if (!a) throw new Error('no acting member for this tool call');
      return { id: a.id, first_name: a.name };
    },
    getSigner: () =>
      options.signerSecret ? signerFromSecretKey(options.signerSecret) : null,
    // The member the current call acts for, as a signer: the key of the very
    // pubkey `resolveActor` returns, or nothing at all (outside a call, no
    // custody, a fallback id the custody never derived).
    getActorSigner: () => {
      const a = actors.getStore();
      if (!a || !options.memberSigner) return null;
      const signer = options.memberSigner(a.id);
      return signer && signer.pubkey.toLowerCase() === a.id.toLowerCase()
        ? signer
        : null;
    },
  };
  const server = new McpServer({ name, version: '0.1.0' });
  // Loaded on demand: importing the bot's UI (or its tests) must not pull in
  // every tool module.
  const { registerAllTools, chatObservers } =
    await import('@holons/mcp-ui/src/tools/index.js');
  const failed = await registerAllTools(server, deps);
  const observe = await chatObservers(deps);
  if (failed.length && options.strict !== false) {
    // A bot that starts with a domain missing would answer "I cannot do
    // that here" for everything in it. Refuse to start instead.
    throw new Error(
      `Holons tools did not load: ${failed.map(f => `${f.domain} (${f.error.split('\n')[0]})`).join('; ')} — rebuild @holons/core (pnpm -F @holons/core build)`
    );
  }
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name, version: '0.1.0' });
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
    ...(observe ? { observe } : {}),
    async call(tool, input, actor) {
      try {
        const res = (await actors.run(actor, () =>
          client.callTool({ name: tool, arguments: input })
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
