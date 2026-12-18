// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors

import { describe, it, expect } from 'vitest';
import {
  commandList,
  commandName,
  commandUsage,
  parseToolCommand,
  resolveCommandTool,
  splitCommand,
  tokenize,
  type SandboxTool,
} from './index.js';

const tool = (name: string, props: Record<string, unknown>, required?: string[]): SandboxTool => ({
  name,
  description: name,
  inputSchema: { type: 'object', properties: props, ...(required ? { required } : {}) },
});

const S = { type: 'string' };
// As the sandbox shows them: holon fields already hidden.
const taskCreate = tool('task_create', { title: S, description: S, priority: { type: 'number' }, assignees: { type: 'array', items: S } }, ['title']);
const taskComplete = tool('task_complete', { taskId: S, occurrence: S }, ['taskId']);
const reminder = tool('reminder_create', { text: S, fireAt: S }, ['text', 'fireAt']);
const roleList = tool('role_list', {});
const shiftList = tool('shift_list', { mine: { type: 'boolean' }, days: { type: 'integer' } });
const TOOLS = [taskCreate, taskComplete, reminder, roleList, shiftList];

describe('commandName', () => {
  it('reads / and ! commands, lower-cased, and nothing else', () => {
    expect(commandName('/Task fix the gate')).toBe('task');
    expect(commandName('!done abc')).toBe('done');
    expect(commandName('/task@HolonsBot x')).toBe('task');
    expect(commandName('  /role-list')).toBe('role_list');
    expect(commandName('add a task')).toBeNull();
    expect(commandName('/ nothing')).toBeNull();
    expect(commandName('')).toBeNull();
  });
});

describe('resolveCommandTool', () => {
  it('finds a tool by its own name or by an alias of an offered tool', () => {
    expect(resolveCommandTool('task_create', TOOLS)?.name).toBe('task_create');
    expect(resolveCommandTool('task', TOOLS)?.name).toBe('task_create');
    expect(resolveCommandTool('done', TOOLS)?.name).toBe('task_complete');
    // Alias whose tool is not offered here.
    expect(resolveCommandTool('buy', TOOLS)).toBeNull();
    expect(resolveCommandTool('nope', TOOLS)).toBeNull();
  });
});

describe('tokenize', () => {
  it('keeps quoted runs together and apostrophes inside words', () => {
    expect(tokenize(`fix l'orto title="the big gate" 'two words' “curly one”`)).toEqual([
      "fix",
      "l'orto",
      'title=the big gate',
      'two words',
      'curly one',
    ]);
    expect(tokenize('  ')).toEqual([]);
    expect(tokenize('note="unclosed run')).toEqual(['note=unclosed run']);
  });
});

describe('parseToolCommand', () => {
  it('is null for a message that is not a command', () => {
    expect(parseToolCommand('please add a task', TOOLS)).toBeNull();
  });

  it('puts free text in the first required text field', () => {
    expect(parseToolCommand('/task Fix the gate', TOOLS)).toEqual({
      kind: 'call',
      name: 'task',
      tool: 'task_create',
      input: { title: 'Fix the gate' },
    });
    expect(parseToolCommand('/done abc123', TOOLS)).toMatchObject({ kind: 'call', input: { taskId: 'abc123' } });
  });

  it('reads field=value, coerced by the schema type', () => {
    const r = parseToolCommand('/task Fix the gate priority=2 assignees=a,b description="before Sunday"', TOOLS);
    expect(r).toEqual({
      kind: 'call',
      name: 'task',
      tool: 'task_create',
      input: { title: 'Fix the gate', priority: 2, assignees: ['a', 'b'], description: 'before Sunday' },
    });
    expect(parseToolCommand('/shift_list mine=yes days=7', TOOLS)).toMatchObject({ input: { mine: true, days: 7 } });
  });

  it('fills the next required text field when the first is given by name', () => {
    expect(parseToolCommand('/reminder_create fireAt=2026-12-14T09:00 water the plants', TOOLS)).toMatchObject({
      kind: 'call',
      input: { fireAt: '2026-12-14T09:00', text: 'water the plants' },
    });
  });

  it('takes a JSON object as the whole input', () => {
    expect(parseToolCommand('/task {"title":"Gate","priority":1}', TOOLS)).toMatchObject({
      kind: 'call',
      input: { title: 'Gate', priority: 1 },
    });
    expect(parseToolCommand('/task {nope', TOOLS)).toMatchObject({ kind: 'invalid' });
  });

  it('keeps an unknown field=value as free text', () => {
    expect(parseToolCommand('/task ratio=3:1 mix', TOOLS)).toMatchObject({ input: { title: 'ratio=3:1 mix' } });
  });

  it('says what is missing or wrong, with usage', () => {
    const missing = parseToolCommand('/reminder_create water', TOOLS);
    expect(missing).toMatchObject({ kind: 'invalid', tool: 'reminder_create' });
    expect(missing && 'message' in missing && missing.message).toMatch(/Missing fireAt/);
    expect(missing && 'message' in missing && missing.message).toMatch(/Usage: \/reminder_create <text> fireAt=…/);
    expect(parseToolCommand('/task', TOOLS)).toMatchObject({ kind: 'invalid', message: expect.stringMatching(/Missing title/) });
    expect(parseToolCommand('/task x priority=high', TOOLS)).toMatchObject({ kind: 'invalid', message: expect.stringMatching(/priority must be a number/) });
    expect(parseToolCommand('/role_list everything', TOOLS)).toMatchObject({ kind: 'invalid', message: expect.stringMatching(/takes no free text/) });
  });

  it('names an unknown command', () => {
    expect(parseToolCommand('/frobnicate now', TOOLS)).toEqual({ kind: 'unknown', name: 'frobnicate' });
  });
});

describe('commandUsage / commandList', () => {
  it('writes one usage line', () => {
    expect(commandUsage(taskCreate, 'task')).toBe('/task <title> [description=…] [priority=…] [assignees=…]');
  });

  it('lists the aliases whose tools are offered, one per tool', () => {
    expect(commandList(TOOLS)).toEqual([
      { name: 'task', tool: 'task_create' },
      { name: 'done', tool: 'task_complete' },
      { name: 'remind', tool: 'reminder_create' },
      { name: 'shifts', tool: 'shift_list' },
    ]);
  });
});

describe('splitCommand', () => {
  it('gives the normalised name and the words after it', () => {
    expect(splitCommand(' /Task-Create  Fix the gate ')).toEqual({ name: 'task_create', rest: 'Fix the gate' });
    expect(splitCommand('!help@HolonsBot')).toEqual({ name: 'help', rest: '' });
  });

  it('is null for words that only look like a command', () => {
    for (const t of ['hello', '/123', '/usr/bin', '/ task', '']) expect(splitCommand(t)).toBeNull();
  });
});
