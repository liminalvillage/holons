// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Typed commands in a chat sandbox: `/task Fix the gate` runs one tool
// directly, without asking the model to interpret it. Pure: the parser reads
// the tool's input schema (as the sandbox shows it, holon fields hidden) and
// turns the words after the command into that tool's input. The surface
// still dispatches through the sandbox's scoping, so a command can do no
// more than the same tool call from the agent.
//
// Grammar (after `/` or `!`):
//   /<tool or alias> [free text] [field=value] [field="several words"]
//   /<tool or alias> {"field": "value", ...}
// Free text fills the tool's first required text field still unset.

import type { SandboxTool } from './tools.js';

/**
 * Short names for common tools, matching the Telegram bot's commands where
 * one exists. An alias counts only when the tool it names is offered.
 */
export const COMMAND_ALIASES: Readonly<Record<string, string>> = {
  task: 'task_create',
  done: 'task_complete',
  tasks: 'send_task_board',
  calendar: 'send_calendar',
  agenda: 'send_calendar',
  event: 'calendar_event_create',
  roles: 'send_roles',
  buy: 'shopping_item_create',
  shop: 'shopping_item_create',
  need: 'need_create',
  offer: 'offer_create',
  find: 'content_search',
  search: 'content_search',
  library: 'library_list',
  libadd: 'library_item_add',
  borrow: 'library_borrow',
  return: 'library_return',
  appreciate: 'appreciation_create',
  remind: 'reminder_create',
  announce: 'announcement_create',
  expense: 'expense_create',
  stock: 'stock_shelf',
  shifts: 'shift_list',
  myshifts: 'shift_mine',
  members: 'users_list',
  tag: 'tag_add',
  lunation: 'lunation_now',
};

/** Matches a command at the start of a message: its name, then the rest. */
const COMMAND_RE = /^[/!]([A-Za-z][\w-]*)(?:@\S+)?(?:\s+([\s\S]*))?$/;

/** Command names ignore case, and `-` is `_`, as in tool names. */
const normalName = (name: string): string => name.toLowerCase().replace(/-/g, '_');

/** A message that starts with a command: its name and the words after it. */
export function splitCommand(text: string): { name: string; rest: string } | null {
  const m = COMMAND_RE.exec(String(text ?? '').trim());
  return m ? { name: normalName(m[1]), rest: m[2] ?? '' } : null;
}

/** The command's name (lower case) when the message starts with one. */
export function commandName(text: string): string | null {
  return splitCommand(text)?.name ?? null;
}

/** The tool a command name stands for, among `tools`: its own name, else an alias. */
export function resolveCommandTool<T extends Pick<SandboxTool, 'name'>>(
  name: string,
  tools: readonly T[]
): T | null {
  const key = normalName(name);
  const exact = tools.find((t) => t.name === key);
  if (exact) return exact;
  const alias = COMMAND_ALIASES[key];
  return alias ? (tools.find((t) => t.name === alias) ?? null) : null;
}

export type ParsedCommand =
  /** Ready to dispatch. */
  | { kind: 'call'; name: string; tool: string; input: Record<string, unknown> }
  /** A command, but no offered tool has that name. */
  | { kind: 'unknown'; name: string }
  /** The tool, but the words do not make its input (`message` says why, with usage). */
  | { kind: 'invalid'; name: string; tool: string; message: string };

interface Prop {
  type?: unknown;
  description?: unknown;
  items?: { type?: unknown };
  anyOf?: unknown;
}

function props(schema: Record<string, unknown>): Record<string, Prop> {
  const p = schema?.properties;
  return p && typeof p === 'object' ? (p as Record<string, Prop>) : {};
}

function required(schema: Record<string, unknown>): string[] {
  return Array.isArray(schema?.required) ? schema.required.map(String) : [];
}

/** The JSON type of a property ('string' when it does not say). */
function typeOf(p: Prop | undefined): string {
  if (!p) return 'string';
  const t = p.type;
  if (typeof t === 'string') return t;
  if (Array.isArray(t)) return String(t.find((x) => x !== 'null') ?? 'string');
  if (Array.isArray(p.anyOf))
    for (const alt of p.anyOf as Prop[]) {
      const at = typeOf(alt);
      if (at !== 'null') return at;
    }
  return 'string';
}

const CLOSE: Record<string, string> = { '"': '"', "'": "'", '“': '”' };

/**
 * Words, keeping a quoted run ("…", '…', “…”) together, quotes removed. A
 * quote opens a run only at the start of a word or right after `field=`, so
 * apostrophes inside words ("l'orto", "don't") stay plain letters.
 */
export function tokenize(rest: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < rest.length) {
    while (i < rest.length && /\s/.test(rest[i])) i++;
    if (i >= rest.length) break;
    let word = '';
    const key = /^[A-Za-z_]\w*=/.exec(rest.slice(i));
    if (key) {
      word = key[0];
      i += key[0].length;
    }
    const close = CLOSE[rest[i]];
    if (close) {
      const end = rest.indexOf(close, i + 1);
      word += end < 0 ? rest.slice(i + 1) : rest.slice(i + 1, end);
      i = end < 0 ? rest.length : end + 1;
    } else {
      while (i < rest.length && !/\s/.test(rest[i])) word += rest[i++];
    }
    out.push(word);
  }
  return out;
}

function coerce(raw: string, p: Prop | undefined): { ok: true; value: unknown } | { ok: false } {
  const t = typeOf(p);
  if (t === 'number' || t === 'integer') {
    const n = Number(raw.replace(',', '.'));
    return Number.isFinite(n) && (t === 'number' || Number.isInteger(n)) ? { ok: true, value: n } : { ok: false };
  }
  if (t === 'boolean') {
    if (/^(true|yes|y|1|on|si|sì)$/i.test(raw)) return { ok: true, value: true };
    if (/^(false|no|n|0|off)$/i.test(raw)) return { ok: true, value: false };
    return { ok: false };
  }
  if (t === 'array') {
    if (raw.trim().startsWith('[')) {
      try {
        const v = JSON.parse(raw);
        return Array.isArray(v) ? { ok: true, value: v } : { ok: false };
      } catch {
        return { ok: false };
      }
    }
    const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
    const item: Prop = { type: p?.items?.type };
    const values: unknown[] = [];
    for (const s of parts) {
      const c = coerce(s, item);
      if (!c.ok) return { ok: false };
      values.push(c.value);
    }
    return { ok: true, value: values };
  }
  if (t === 'object') {
    try {
      const v = JSON.parse(raw);
      return v && typeof v === 'object' && !Array.isArray(v) ? { ok: true, value: v } : { ok: false };
    } catch {
      return { ok: false };
    }
  }
  return { ok: true, value: raw };
}

/** Where free text goes: the first required text field not given by name. */
function freeTextField(tool: SandboxTool, given: Record<string, unknown>): string | null {
  const p = props(tool.inputSchema);
  for (const f of required(tool.inputSchema)) if (!(f in given) && f in p && typeOf(p[f]) === 'string') return f;
  return null;
}

/** One line of usage: `/task <title> [description=…] [dueDate=…]`. */
export function commandUsage(tool: SandboxTool, name = tool.name): string {
  const p = props(tool.inputSchema);
  const req = required(tool.inputSchema).filter((f) => f in p);
  const lead = req.find((f) => typeOf(p[f]) === 'string');
  const parts = [`/${name}`];
  if (lead) parts.push(`<${lead}>`);
  for (const f of req) if (f !== lead) parts.push(`${f}=…`);
  for (const f of Object.keys(p)) if (!req.includes(f)) parts.push(`[${f}=…]`);
  return parts.join(' ');
}

/**
 * Parse a typed command against the tools a sandbox offers. Null when the
 * text is not a command at all.
 */
export function parseToolCommand(text: string, tools: readonly SandboxTool[]): ParsedCommand | null {
  const command = splitCommand(text);
  if (!command) return null;
  const { name, rest } = command;
  const tool = resolveCommandTool(name, tools);
  if (!tool) return { kind: 'unknown', name };
  const p = props(tool.inputSchema);
  const usage = `Usage: ${commandUsage(tool, name)}`;
  const invalid = (why: string): ParsedCommand => ({ kind: 'invalid', name, tool: tool.name, message: `${why}\n${usage}` });

  let input: Record<string, unknown> = {};
  if (rest.startsWith('{')) {
    try {
      const v = JSON.parse(rest);
      if (!v || typeof v !== 'object' || Array.isArray(v)) return invalid('That is not a JSON object.');
      input = v as Record<string, unknown>;
    } catch {
      return invalid('That is not valid JSON.');
    }
  } else {
    const free: string[] = [];
    for (const word of tokenize(rest)) {
      const kv = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(word);
      if (kv && kv[1] in p) {
        const c = coerce(kv[2], p[kv[1]]);
        if (!c.ok) return invalid(`${kv[1]} must be a ${typeOf(p[kv[1]])}.`);
        input[kv[1]] = c.value;
      } else free.push(word);
    }
    if (free.length) {
      const field = freeTextField(tool, input);
      if (!field) return invalid(`/${name} takes no free text: give fields as field=value.`);
      input[field] = free.join(' ');
    }
  }
  const missing = required(tool.inputSchema).filter((f) => f in p && (input[f] === undefined || input[f] === ''));
  if (missing.length) return invalid(`Missing ${missing.join(', ')}.`);
  return { kind: 'call', name, tool: tool.name, input };
}

/** The commands a sandbox offers, by alias where one exists, for help texts. */
export function commandList(tools: readonly SandboxTool[]): { name: string; tool: string }[] {
  const out: { name: string; tool: string }[] = [];
  const aliased = new Set<string>();
  for (const [alias, target] of Object.entries(COMMAND_ALIASES))
    if (tools.some((t) => t.name === target) && !aliased.has(target)) {
      out.push({ name: alias, tool: target });
      aliased.add(target);
    }
  return out;
}
