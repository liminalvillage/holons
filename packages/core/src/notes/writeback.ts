// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What became of a published need or offer, written back into the note it
// came from, so the note stays the person's one place to look:
//
//   a declared line   - [ ] #need 2 kg flour [holons-status:: claimed]
//                     (ticked when fulfilled)
//   a whole note      frontmatter `holons-status: claimed`
//   AI suggestions    frontmatter list `holons-status: ["flour: claimed"]`
//
// The status field is not a declaration: extraction ignores it, so writing
// it never changes a record's id. Pure text in, text out.

import type { Quest } from '../tasks/types.js';

export const STATUS_FIELD = 'holons-status';

/** The words for a record's state, as a note shows them. */
export function statusOfRecord(record: Quest | null | undefined): string {
  if (!record || (record as { _deleted?: boolean })._deleted) return 'removed';
  const status = String(record.status ?? 'open');
  const answers = Array.isArray(record.responses) ? record.responses.length : 0;
  // Waiting for others: an open offer, a need still `requested`, or one with answers (`offered`).
  const waiting = status === 'open' || status === 'requested' || status === 'offered';
  if (waiting && answers) return `${answers} answer${answers === 1 ? '' : 's'}`;
  return waiting ? 'published' : status;
}

/** True when the record's story is over: the line can be ticked. */
export const isFinished = (status: string): boolean => /^(fulfilled|completed|closed)$/.test(status);

const clean = (s: string) => s.replace(/[\r\n\]\[]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

/** How many lines precede the note's body (the frontmatter block, fences included). */
function bodyOffset(text: string): number {
  const m = /^﻿?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return m ? m[0].split(/\r?\n/).length - (m[0].endsWith('\n') ? 1 : 0) : 0;
}

/** Set the status on a declared line (`line` counts in the body, from 1). Unchanged text when the line is not a declaration. */
export function setLineStatus(text: string, line: number, status: string, done = false): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const i = bodyOffset(text) + line - 1;
  const cur = lines[i];
  if (cur === undefined || !/^\s*[-*+]\s+(?:\[[ xX]\]\s+)?#(need|offer)\b/.test(cur)) return text;
  const field = `[${STATUS_FIELD}:: ${clean(status)}]`;
  const re = new RegExp(`\\s*\\[${STATUS_FIELD}::[^\\]]*\\]`);
  let next = re.test(cur) ? cur.replace(re, ` ${field}`) : `${cur.trimEnd()} ${field}`;
  if (done) next = next.replace(/^(\s*[-*+]\s+)\[ \]/, '$1[x]');
  lines[i] = next;
  return lines.join(eol);
}

const yamlString = (s: string) => JSON.stringify(clean(s));

/** Set (or with null, remove) the note's `holons-status` in its frontmatter, adding a frontmatter block when there is none. */
export function setFrontmatterStatus(text: string, value: string | readonly string[] | null): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const rendered =
    value === null ? [] : typeof value === 'string' ? [`${STATUS_FIELD}: ${yamlString(value)}`] : [`${STATUS_FIELD}:`, ...value.map((v) => `  - ${yamlString(v)}`)];
  const lines = text.split(/\r?\n/);
  const hasFm = /^﻿?---$/.test(lines[0] ?? '') && lines.slice(1).some((l) => /^---[ \t]*$/.test(l));
  if (!hasFm) return rendered.length ? ['---', ...rendered, '---', ...lines].join(eol) : text;
  const end = lines.findIndex((l, i) => i > 0 && /^---[ \t]*$/.test(l));
  const fm = lines.slice(1, end);
  const at = fm.findIndex((l) => new RegExp(`^${STATUS_FIELD}\\s*:`).test(l));
  if (at >= 0) {
    let stop = at + 1;
    while (stop < fm.length && (/^\s/.test(fm[stop]) || fm[stop].startsWith('-'))) stop++;
    fm.splice(at, stop - at, ...rendered);
  } else {
    fm.push(...rendered);
  }
  return [lines[0], ...fm, ...lines.slice(end)].join(eol);
}
