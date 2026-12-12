// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
import { describe, expect, it } from 'vitest';
import { domainFileMissing, registerToolExtensions, toolExtensions, type ToolDeps } from './index.js';

describe('tool extensions', () => {
  const server = {} as never;
  const deps = {} as ToolDeps;

  it('names none by default and reads a comma-separated list once each', () => {
    expect(toolExtensions('')).toEqual([]);
    expect(toolExtensions(undefined)).toEqual([]);
    expect(toolExtensions(' @acme/tools , /opt/x/tools.js,@acme/tools ')).toEqual(['@acme/tools', '/opt/x/tools.js']);
  });

  it('hands each extension the server and the deps', async () => {
    const seen: unknown[] = [];
    const failures = await registerToolExtensions(server, deps, ['a', 'b'], async (spec) =>
      spec === 'a'
        ? { registerTools: (s: unknown, d: unknown) => void seen.push(['a', s === server, d === deps]) }
        : { default: { registerTools: async () => void seen.push(['b']) } },
    );
    expect(failures).toEqual([]);
    expect(seen).toEqual([['a', true, true], ['b']]);
  });

  it('reports an extension that is missing or exports nothing to register', async () => {
    const failures = await registerToolExtensions(server, deps, ['gone', 'empty'], async (spec) => {
      if (spec === 'gone') throw new Error("Cannot find package 'gone'");
      return {};
    });
    expect(failures.map((f) => f.domain)).toEqual(['extension:gone', 'extension:empty']);
    expect(failures[1].error).toMatch(/registerTools/);
  });
});

describe('domainFileMissing', () => {
  const err = (message: string, code = 'ERR_MODULE_NOT_FOUND') => Object.assign(new Error(message), { code });

  it('is true only when the domain file itself is absent', () => {
    expect(domainFileMissing(err("Cannot find module '/app/dist/tools/shifts.js' imported from /app/dist/tools/index.js"), 'shifts')).toBe(true);
    expect(domainFileMissing(err('Failed to load url ./shifts.js (resolved id: ./shifts.js)', ''), 'shifts')).toBe(true);
  });

  it('is false when the file is there and what it imports is missing', () => {
    expect(domainFileMissing(err("Cannot find module '@holons/core/schemas/x.json' imported from '/app/src/tools/dna.ts'."), 'dna')).toBe(false);
    expect(domainFileMissing(err("The requested module '@holons/core/tasks' does not provide an export named 'logTime'", ''), 'tasks')).toBe(false);
    expect(domainFileMissing(new SyntaxError('Unexpected token'), 'tasks')).toBe(false);
  });
  it('hands group messages to the extensions that listen, and to none that do not', async () => {
    const { chatObservers } = await import('./index.js');
    const heard: string[] = [];
    const deps = { getHoloSphere: async () => ({}) as never };
    const load = async (spec: string) => {
      if (spec === 'listens') return { observeChat: () => (h: { text: string }) => void heard.push(`a:${h.text}`) };
      if (spec === 'listens-default') return { default: { observeChat: async () => (h: { text: string }) => void heard.push(`b:${h.text}`) } };
      if (spec === 'throws') return { observeChat: () => () => { throw new Error('boom'); } };
      if (spec === 'missing') throw new Error('Cannot find module');
      return { registerTools: () => undefined };
    };
    expect(await chatObservers(deps, [], load)).toBeNull();
    expect(await chatObservers(deps, ['tools-only', 'missing'], load)).toBeNull();
    const observe = await chatObservers(deps, ['throws', 'listens', 'tools-only', 'listens-default'], load);
    observe!({ platform: 'signal', chatId: 'g1', holonId: 'h1', text: 'hello', at: 1 });
    expect(heard).toEqual(['a:hello', 'b:hello']);
  });
});
