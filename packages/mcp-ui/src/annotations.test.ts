// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { annotateTools, annotationsFor, effectFromWords, EXCEPTIONS, toolEffect, toolTitle } from './annotations.js';
import { registerAllTools, type ToolDeps } from './tools/index.js';

const deps = {
  getHoloSphere: async () => ({}) as never,
  resolveActor: () => ({ id: 'test' }),
  getSigner: () => null,
  getActorSigner: () => null,
} as unknown as ToolDeps;

/** Every tool the server registers, as a client would list them. */
async function listedTools() {
  const server = new McpServer({ name: 'annotations-test', version: '0.0.0' });
  annotateTools(server);
  await registerAllTools(server, deps);
  const registered = (server as unknown as { _registeredTools: Record<string, { title?: string; annotations?: Record<string, unknown> }> })
    ._registeredTools;
  return Object.entries(registered);
}

describe('tool annotations', () => {
  it('give every registered tool a title and a read-only or destructive hint', async () => {
    const tools = await listedTools();
    expect(tools.length).toBeGreaterThan(150);
    const missing = tools
      .filter(([, t]) => !t.title || !t.annotations || (t.annotations.readOnlyHint !== true && typeof t.annotations.destructiveHint !== 'boolean'))
      .map(([name]) => name);
    expect(missing).toEqual([]);
  }, 30_000); // imports every tool domain: about 5 s alone, more under a full run

  it('mark reads read-only and removals destructive', () => {
    expect(annotationsFor('task_get').annotations).toMatchObject({ readOnlyHint: true });
    expect(annotationsFor('task_create').annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(annotationsFor('task_delete').annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    // Names that mislead are settled by hand.
    expect(toolEffect('user_profile_get')).toBe('write');
    expect(toolEffect('market_match')).toBe('read');
    expect(toolEffect('command_execute')).toBe('destructive');
  });

  it('keep only exceptions the name rules cannot derive', () => {
    const redundant = Object.entries(EXCEPTIONS)
      .filter(([name, effect]) => {
        try {
          return effectFromWords(name) === effect;
        } catch {
          return false;
        }
      })
      .map(([name]) => name);
    expect(redundant).toEqual([]);
  });

  it('refuse a tool they cannot classify, so none ships unannotated', () => {
    expect(() => toolEffect('frobnicate_widgets')).toThrow(/EXCEPTIONS/);
  });

  it('title a tool with its verb first', () => {
    expect(toolTitle('task_create')).toBe('Create task');
    expect(toolTitle('holon_member_add')).toBe('Add holon member');
    expect(toolTitle('dna_gene_put')).toBe('Put DNA gene');
    expect(toolTitle('holon_info')).toBe('Holon info');
  });

  it("keep a title or hint the tool sets itself", () => {
    const server = new McpServer({ name: 'annotations-test', version: '0.0.0' });
    annotateTools(server);
    server.registerTool(
      'task_get',
      { title: 'Read one task', description: 'x', inputSchema: { id: z.string() }, annotations: { openWorldHint: true } },
      async () => ({ content: [] }),
    );
    const t = (server as unknown as { _registeredTools: Record<string, { title?: string; annotations?: Record<string, unknown> }> })
      ._registeredTools.task_get;
    expect(t.title).toBe('Read one task');
    expect(t.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true });
  });
});
