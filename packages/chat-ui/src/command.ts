// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * A tool's result as a chat answer, for typed commands (`/task …`), where no
 * model turns the JSON into words. Plain text, short: what was made or
 * changed, or the list the tool returned, or why it failed.
 */
import { boardSummary } from './media/boardTools.js';

const MAX_LINES = 20;
const MAX_CHARS = 1500;

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** A record's name: title, name, text or label. */
function labelOf(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (!isObj(v)) return null;
  for (const k of ['title', 'name', 'text', 'label', 'item', 'description'])
    if (typeof v[k] === 'string' && (v[k] as string).trim())
      return (v[k] as string).trim();
  return null;
}

function idOf(v: unknown): string | null {
  if (!isObj(v)) return null;
  const id = v.id ?? v.taskId ?? v.key;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
}

function line(v: unknown): string {
  const label = labelOf(v);
  const id = idOf(v);
  if (label) return id && id !== label ? `${label} (${id})` : label;
  if (isObj(v))
    return Object.entries(v)
      .filter(([, x]) => x === null || typeof x !== 'object')
      .slice(0, 4)
      .map(([k, x]) => `${k}: ${String(x)}`)
      .join(', ');
  return String(v);
}

function clip(text: string): string {
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 1)}…` : text;
}

function list(items: unknown[], heading?: string): string {
  if (!items.length) return heading ? `${heading}: none.` : 'Nothing found.';
  const shown = items.slice(0, MAX_LINES).map(i => `• ${line(i)}`);
  if (items.length > MAX_LINES)
    shown.push(`… and ${items.length - MAX_LINES} more`);
  return [heading ? `${heading} (${items.length}):` : '', ...shown]
    .filter(Boolean)
    .join('\n');
}

/** Why a failed call failed, in one line. */
function failure(content: string): string {
  const text = content.replace(/^(refused|error):\s*/i, '').trim();
  try {
    const parsed = JSON.parse(text) as unknown;
    if (isObj(parsed)) {
      const why = parsed.error ?? parsed.message;
      if (typeof why === 'string') return why;
      if (isObj(why) && typeof why.message === 'string') return why.message;
    }
  } catch {
    /* plain text */
  }
  return text;
}

/**
 * The answer to `/<name>`: `content` is the tool's result as the sandbox
 * returned it; `withImages` when the reply carries an image (a board) that
 * already says it all.
 */
function format(
  name: string,
  content: string,
  isError: boolean,
  withImages = false
): string {
  if (isError) return `/${name} did not work: ${failure(content)}`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    // Not JSON: a board keeps its summary, the rest is for the model.
    const summary = withImages ? boardSummary(content) : null;
    return summary ?? (content.trim() || 'Done.');
  }
  if (Array.isArray(parsed)) return list(parsed);
  if (!isObj(parsed)) return String(parsed);
  if (parsed.success === false || typeof parsed.error === 'string')
    return `/${name} did not work: ${failure(content)}`;
  if (typeof parsed.message === 'string' && parsed.message.trim())
    return parsed.message.trim();

  // A list the tool returned (the first array of records or strings).
  for (const [k, v] of Object.entries(parsed))
    if (Array.isArray(v) && k !== 'warnings')
      return list(v, k.replace(/_/g, ' '));
  // One record it made or read.
  for (const v of Object.values(parsed))
    if (isObj(v) && labelOf(v)) return `Done: ${line(v)}`;
  if (labelOf(parsed)) return `Done: ${line(parsed)}`;
  const scalars = Object.entries(parsed)
    .filter(
      ([k, v]) => k !== 'success' && (v === null || typeof v !== 'object')
    )
    .slice(0, MAX_LINES)
    .map(([k, v]) => `${k}: ${String(v)}`);
  return scalars.length ? scalars.join('\n') : 'Done.';
}

export function formatCommandResult(
  name: string,
  content: string,
  isError: boolean,
  withImages = false
): string {
  return clip(format(name, content, isError, withImages));
}
