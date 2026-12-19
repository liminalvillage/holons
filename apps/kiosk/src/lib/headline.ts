// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * The headline a task card shows: the whole first sentence of its title.
 *
 * A task made from a message carries the message as its title, so a card
 * clamped to a few lines cut the first sentence off mid-word while the rest of
 * the message sat in the detail view anyway. The card shows that first sentence
 * whole instead, ending with "…" when more follows; the detail view still
 * shows the full title.
 *
 * The first line break ends the sentence too, since a message's first line is
 * usually its subject. Sentence ends come from `Intl.Segmenter`, so a URL such
 * as "holons.io" or a decimal never splits; without it, a `.`, `!`, `?` or `…`
 * followed by a space does.
 */

const segmenters = new Map<string, Intl.Segmenter | null>();

function segmenter(locale?: string): Intl.Segmenter | null {
  const key = locale ?? "";
  if (!segmenters.has(key)) {
    segmenters.set(
      key,
      typeof Intl !== "undefined" && "Segmenter" in Intl
        ? new Intl.Segmenter(locale, { granularity: "sentence" })
        : null,
    );
  }
  return segmenters.get(key) ?? null;
}

function firstOf(line: string, locale?: string): string {
  const seg = segmenter(locale);
  if (seg) {
    for (const { segment } of seg.segment(line)) {
      if (segment.trim()) return segment.trim();
    }
    return line;
  }
  const m = /^.*?[.!?…]+(?=\s)/su.exec(line);
  return m ? m[0] : line;
}

export function headline(
  title: string | null | undefined,
  locale?: string,
): string {
  const text = String(title ?? "").trim();
  if (!text) return text;
  const line = text.split(/\r?\n/)[0].trim();
  const first = firstOf(line, locale);
  return first.length < text.length && !/[…]$/u.test(first)
    ? `${first} …`
    : first;
}
