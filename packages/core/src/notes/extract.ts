// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a note says the person needs or could give, read from what the note
// declares — no model in the loop. Two ways to declare:
//
//   1. The whole note is one item — frontmatter `holons: need` (or `offer`),
//      with optional `category`, `quantity`, `unit`, `type` (good|service),
//      `expires`, `urgent`, `mode` (give|lend|sell).
//
//   2. A list line anywhere in a note is one item:
//        - [ ] #need 2 kg flour #baking [category:: food]
//        - #offer 3 hours guitar lessons [mode:: give]
//      A ticked box (`- [x]`) is done and never published. Other hashtags
//      become tags; `[key:: value]` fields (Dataview style) set the same keys
//      as frontmatter.
//
// A note marked `holons: false` (or `private`), or tagged `private`, yields
// nothing, whatever its lines say.

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { listOf } from './frontmatter.js';
import type { NoteCandidate, Note, NoteSource, CandidateKind, FrontmatterValue } from './types.js';

export interface ExtractOptions {
  /**
   * A secret of the person's bridge, mixed into every note ref so a
   * published ref cannot be matched back to a guessed note path.
   */
  salt: string;
}

const UNIT_ALIASES: Record<string, string> = {
  one: 'one',
  piece: 'one',
  pieces: 'one',
  pc: 'one',
  pcs: 'one',
  x: 'one',
  kg: 'kg',
  kgs: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  g: 'g',
  gram: 'g',
  grams: 'g',
  l: 'l',
  liter: 'l',
  liters: 'l',
  litre: 'l',
  litres: 'l',
  m: 'm',
  meter: 'm',
  meters: 'm',
  metre: 'm',
  metres: 'm',
  h: 'hour',
  hr: 'hour',
  hrs: 'hour',
  hour: 'hour',
  hours: 'hour',
  min: 'minute',
  minute: 'minute',
  minutes: 'minute',
  day: 'day',
  days: 'day',
};

/** A unit word in its one spelling (`hours` → `hour`), or null when it is not a unit. */
export function normalizeUnit(word: string | undefined): string | null {
  if (!word) return null;
  return UNIT_ALIASES[word.toLowerCase()] ?? null;
}

/** The salted, opaque ref of a candidate (20 hex chars). */
export function noteRefOf(salt: string, item: Note, kind: CandidateKind, title: string): string {
  const anchor = [salt, item.ref.source, item.ref.id, kind, title.trim().toLowerCase().replace(/\s+/g, ' ')].join('\u0000');
  return bytesToHex(sha256(utf8ToBytes(anchor))).slice(0, 20);
}

const isOptOut = (v: FrontmatterValue | undefined): boolean =>
  v === false || (typeof v === 'string' && /^(false|no|private|off)$/i.test(v.trim()));

const kindOf = (v: FrontmatterValue | undefined): CandidateKind | null => {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return s === 'need' || s === 'offer' ? s : null;
};

const positive = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

const expiryOf = (v: unknown): number | undefined => {
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  const s = String(v).trim();
  // A bare date runs to the end of that day.
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T23:59:59` : s);
  return Number.isFinite(t) ? t : undefined;
};

/** The shared optional fields, from frontmatter or inline `[key:: value]` fields. */
function fieldsFrom(get: (key: string) => FrontmatterValue | undefined): Partial<NoteCandidate> {
  const out: Partial<NoteCandidate> = {};
  const category = get('category');
  if (typeof category === 'string' && category.trim()) out.category = category.trim();
  const qty = positive(get('quantity') ?? get('qty'));
  if (qty) out.quantity = qty;
  const unitRaw = get('unit');
  if (typeof unitRaw === 'string' && unitRaw.trim()) out.unit = normalizeUnit(unitRaw.trim()) ?? unitRaw.trim().toLowerCase();
  const type = String(get('type') ?? '').toLowerCase();
  if (type === 'good' || type === 'service') out.itemType = type;
  const expiresAt = expiryOf(get('expires'));
  if (expiresAt) out.expiresAt = expiresAt;
  const urgent = get('urgent');
  if (urgent === true || urgent === 'true' || get('urgency') === 'urgent') out.urgency = 'urgent';
  const mode = String(get('mode') ?? '').toLowerCase();
  if (mode === 'give' || mode === 'lend' || mode === 'sell') out.mode = mode;
  return out;
}

/** The note's text as a short description: headings, list items and fields dropped. */
function descriptionOf(body: string): string | undefined {
  const text = body
    .split(/\r?\n/)
    .filter((l) => !/^\s*(#|[-*+]\s|\d+\.\s|>)/.test(l) && !/::/.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) return undefined;
  return text.length > 500 ? `${text.slice(0, 497).trimEnd()}…` : text;
}

const INLINE = /^\s*[-*+]\s+(?:\[( |x|X)\]\s+)?#(need|offer)\b(.*)$/;
const FIELD = /[[(]\s*([A-Za-z_][\w-]*)\s*::\s*([^\])]*)[\])]/g;
const HASHTAG = /(^|\s)#([\p{L}\p{N}_/-]+)/gu;

interface InlineParse {
  title: string;
  quantity?: number;
  unit?: string;
  tags: string[];
  fields: Record<string, string>;
}

/** Read the rest of an inline `#need …` line. */
export function parseInline(rest: string): InlineParse {
  const fields: Record<string, string> = {};
  let text = rest.replace(FIELD, (_, k: string, v: string) => {
    fields[k.toLowerCase()] = v.trim();
    return ' ';
  });
  const tags: string[] = [];
  text = text.replace(HASHTAG, (_, lead: string, tag: string) => {
    tags.push(tag);
    return lead;
  });
  let words = text.trim().split(/\s+/).filter(Boolean);
  let quantity: number | undefined;
  let unit: string | undefined;
  const num = words.length > 1 ? positive(words[0].replace(/^x/i, '')) : undefined;
  if (num) {
    quantity = num;
    words = words.slice(1);
    const u = words.length > 1 ? normalizeUnit(words[0]) : null;
    if (u) {
      unit = u;
      words = words.slice(1);
    }
  }
  return { title: words.join(' '), quantity, unit, tags, fields };
}

/** Every candidate one note declares. */
export function extractCandidates(item: Note, options: ExtractOptions): NoteCandidate[] {
  const fm = item.frontmatter;
  const noteTags = listOf(fm.tags).map((t) => t.replace(/^#/, ''));
  if (isOptOut(fm.holons) || noteTags.some((t) => t.toLowerCase() === 'private')) return [];

  const out: NoteCandidate[] = [];
  const seen = new Set<string>();
  const push = (c: NoteCandidate) => {
    if (seen.has(c.noteRef)) return;
    seen.add(c.noteRef);
    out.push(c);
  };

  const noteKind = kindOf(fm.holons);
  if (noteKind) {
    const f = fieldsFrom((k) => fm[k]);
    const title = item.title.trim();
    if (title) {
      push({
        kind: noteKind,
        title,
        quantity: f.quantity ?? 1,
        unit: f.unit ?? 'one',
        ...f,
        description: descriptionOf(item.body),
        tags: noteTags,
        noteRef: noteRefOf(options.salt, item, noteKind, title),
        origin: { ref: item.ref },
      });
    }
  }

  const lines = item.body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = INLINE.exec(lines[i]);
    if (!m || m[1] === 'x' || m[1] === 'X') continue;
    const kind = m[2] as CandidateKind;
    const p = parseInline(m[3]);
    if (!p.title) continue;
    const f = fieldsFrom((k) => p.fields[k]);
    push({
      kind,
      title: p.title,
      quantity: f.quantity ?? p.quantity ?? 1,
      unit: f.unit ?? p.unit ?? 'one',
      ...f,
      tags: [...new Set([...noteTags, ...p.tags])],
      noteRef: noteRefOf(options.salt, item, kind, p.title),
      origin: { ref: item.ref, line: i + 1 },
    });
  }
  return out;
}

/** Scan a source and extract every candidate of the changed notes. */
export async function scanCandidates(
  source: NoteSource,
  options: ExtractOptions & { since?: number },
): Promise<NoteCandidate[]> {
  const items = await source.scan(options.since);
  return items.flatMap((item) => extractCandidates(item, options));
}
