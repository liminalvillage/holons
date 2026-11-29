// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Test doubles shared by the specs (not shipped behaviour).
 */
import type { SandboxTool } from '@holons/core/sandbox';
import type { ToolCallOutcome, ToolSource } from './ai/toolSource.js';
import type { HoloStore, SandboxActor } from './types.js';

const S = { type: 'string' };

export const FAKE_TOOLS: SandboxTool[] = [
  {
    name: 'task_create',
    description: 'Create a task',
    inputSchema: {
      type: 'object',
      properties: { holon: S, title: S },
      required: ['holon', 'title'],
    },
  },
  {
    name: 'lens_get_all',
    description: 'Read a lens',
    inputSchema: {
      type: 'object',
      properties: { holon: S, lens: S },
      required: ['holon', 'lens'],
    },
  },
  {
    name: 'settings_save',
    description: 'Save settings',
    inputSchema: {
      type: 'object',
      properties: { holon: S, settings: S },
      required: ['holon', 'settings'],
    },
  },
  {
    name: 'federation_link_add',
    description: 'Federate',
    inputSchema: { type: 'object', properties: { holon: S, target: S } },
  },
  {
    name: 'global_get',
    description: 'Global read',
    inputSchema: { type: 'object', properties: { table: S, key: S } },
  },
  {
    name: 'holon_list',
    description: 'All holons',
    inputSchema: { type: 'object', properties: {} },
  },
];

export interface RecordedCall {
  name: string;
  input: Record<string, unknown>;
  actor: SandboxActor;
}

export function fakeToolSource(
  tools: SandboxTool[] = FAKE_TOOLS
): ToolSource & { calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  return {
    tools,
    calls,
    async call(name, input, actor): Promise<ToolCallOutcome> {
      calls.push({ name, input, actor });
      return {
        content: JSON.stringify({ success: true, holon: input.holon ?? null }),
        isError: false,
      };
    },
    async close() {},
  };
}

/** In-memory HoloStore: (holon, lens) -> id -> record. */
export function memoryStore(): HoloStore & {
  data: Map<string, Map<string, any>>;
} {
  const data = new Map<string, Map<string, any>>();
  const lens = (h: string, l: string) => {
    const k = `${h}/${l}`;
    if (!data.has(k)) data.set(k, new Map());
    return data.get(k)!;
  };
  return {
    data,
    async get(h, l, key) {
      return key === undefined ? null : (lens(h, l).get(String(key)) ?? null);
    },
    async getAll(h, l) {
      return [...lens(h, l).values()];
    },
    async put(h, l, value: any) {
      lens(h, l).set(String(value.id), value);
      return true;
    },
  };
}
