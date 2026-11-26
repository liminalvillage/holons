// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { applyEdition, mcpEdition, toolEnabled } from './edition.js';

function build(edition: 'community' | 'org') {
  const server = new McpServer({ name: 't', version: '0' });
  applyEdition(server, edition);
  server.tool('task_create', 'Create a quest in a holon', { a: z.string() }, async () => ({
    content: [],
  }));
  server.registerTool(
    'library_list',
    { description: 'List quests', inputSchema: {} },
    async () => ({ content: [] }),
  );
  return (server as any)._registeredTools as Record<
    string,
    { description?: string; enabled: boolean }
  >;
}

describe('mcp edition', () => {
  it('community leaves descriptions and tools untouched', () => {
    const t = build('community');
    expect(t.task_create.description).toBe('Create a quest in a holon');
    expect(t.library_list.enabled).toBe(true);
  });
  it('org localizes descriptions and disables hidden-module tools', () => {
    const t = build('org');
    expect(t.task_create.description).toBe('Create a task in an organization');
    expect(t.library_list.enabled).toBe(false);
    expect(t.task_create.enabled).toBe(true);
  });
  it('toolEnabled maps prefixes to features', () => {
    expect(toolEnabled('flow_mint_record', 'org')).toBe(false);
    expect(toolEnabled('flow_settings_get', 'org')).toBe(true);
    expect(toolEnabled('dna_validate', 'community')).toBe(true);
  });
  it('mcpEdition reads HOLONS_EDITION', () => {
    expect(mcpEdition({ HOLONS_EDITION: 'org' } as any)).toBe('org');
    expect(mcpEdition({} as any)).toBe('community');
  });
});
