// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// @holons/core/search — one text search over a holon's tasks, events, library
// items, checklists and notes. Pure ranking (`searchRecords`) plus a thin
// reader (`searchHolon`) that only needs `getAll`, so every UI shares it.

export type SearchKind = 'task' | 'event' | 'library' | 'checklist' | 'note';

export interface SearchHit {
  kind: SearchKind;
  lens: string;
  id: string;
  title: string;
  /** Short context around the match (or the start of the body). */
  snippet: string;
  score: number;
  record: Record<string, unknown>;
}

export interface SearchSource {
  lens: string;
  /** Decide the kind of a record in this lens; null skips it. */
  kind: (record: Record<string, unknown>) => SearchKind | null;
  /** Fields searched; the first is the title. Earlier fields weigh more. */
  fields: string[];
}

export const DEFAULT_SEARCH_SOURCES: readonly SearchSource[] = [
  {
    lens: 'quests',
    kind: (r) =>
      r.type === 'offer' || r.type === 'request' || r.type === 'need'
        ? null
        : r.type === 'event'
          ? 'event'
          : 'task',
    fields: ['title', 'description', 'category', 'location', 'projectId'],
  },
  { lens: 'library', kind: () => 'library', fields: ['name', 'title', 'description', 'type'] },
  { lens: 'checklists', kind: () => 'checklist', fields: ['title', 'name', 'items'] },
  { lens: 'notes', kind: () => 'note', fields: ['title', 'text', 'body', 'content'] },
];

/** Searchable text of a field: strings as-is, arrays/objects flattened. */
function textOf(v: unknown, depth = 0): string {
  if (v == null || depth > 3) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map((x) => textOf(x, depth + 1)).join(' ');
  if (typeof v === 'object')
    return Object.values(v as Record<string, unknown>)
      .map((x) => textOf(x, depth + 1))
      .join(' ');
  return '';
}

function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/** Lowercase, accent-stripped query terms. */
export function searchTerms(query: string): string[] {
  return normalize(query).split(/\s+/).filter(Boolean);
}

function snippetAround(text: string, term: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = normalize(flat).indexOf(term);
  if (at < 0) return flat.slice(0, 100);
  const start = Math.max(0, at - 30);
  return (start ? '…' : '') + flat.slice(start, at + term.length + 60);
}

/**
 * Rank records against a query. Every term must appear somewhere (AND).
 * A title prefix hit weighs 15, a title hit 10, other fields less by field
 * position. Soft-deleted records are skipped. Highest score first.
 */
export function searchRecords(
  records: readonly Record<string, unknown>[],
  query: string,
  source: SearchSource,
): SearchHit[] {
  const terms = searchTerms(query);
  if (!terms.length) return [];
  const hits: SearchHit[] = [];
  for (const r of records) {
    if (!r || r._deleted) continue;
    const kind = source.kind(r);
    if (!kind) continue;
    const texts = source.fields.map((f) => normalize(textOf(r[f])));
    let score = 0;
    let ok = true;
    let snippet = '';
    for (const term of terms) {
      let best = 0;
      texts.forEach((t, i) => {
        const at = t.indexOf(term);
        if (at < 0) return;
        const w = i === 0 ? (at === 0 ? 15 : 10) : Math.max(1, 6 - i);
        if (w > best) {
          best = w;
          if (i > 0 && !snippet) snippet = snippetAround(textOf(r[source.fields[i]]), term);
        }
      });
      if (!best) {
        ok = false;
        break;
      }
      score += best;
    }
    if (!ok) continue;
    const title = textOf(r[source.fields[0]]) || textOf(r.title) || textOf(r.name);
    hits.push({
      kind,
      lens: source.lens,
      id: String(r.id ?? ''),
      title,
      snippet: snippet || textOf(r.description ?? r.text ?? '').slice(0, 100),
      score,
      record: r,
    });
  }
  return hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
}

export interface SearchReader {
  getAll: (holonId: string, lens: string) => Promise<unknown>;
}

export interface SearchOptions {
  sources?: readonly SearchSource[];
  kinds?: SearchKind[];
  limit?: number;
}

/**
 * Search one holon across tasks, events, library, checklists and notes. A lens
 * that fails to read contributes nothing rather than failing the search.
 */
export async function searchHolon(
  reader: SearchReader,
  holonId: string,
  query: string,
  opts: SearchOptions = {},
): Promise<SearchHit[]> {
  if (!searchTerms(query).length) return [];
  const sources = opts.sources ?? DEFAULT_SEARCH_SOURCES;
  const lists = await Promise.all(
    sources.map(async (s) => {
      try {
        const all = await reader.getAll(String(holonId), s.lens);
        const rows = Array.isArray(all)
          ? all
          : all && typeof all === 'object'
            ? Object.values(all)
            : [];
        return searchRecords(rows as Record<string, unknown>[], query, s);
      } catch {
        return [] as SearchHit[];
      }
    }),
  );
  let hits = lists.flat();
  if (opts.kinds?.length) hits = hits.filter((h) => opts.kinds!.includes(h.kind));
  hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  return opts.limit ? hits.slice(0, opts.limit) : hits;
}
