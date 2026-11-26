// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Term packs (re-exported from @holons/core/vocabulary). The community pack is the current
// product language; the business pack renames the jargon for companies.
// Surfaces ask for a concept (`term`) or rewrite catalog/description text
// (`localize`); the edition decides which pack applies.

import type { Edition } from '../edition/index.js';

export type TermPackId = 'community' | 'business';

export type Concept =
  | 'quest'
  | 'hologram'
  | 'lunation'
  | 'ambassador'
  | 'flow'
  | 'holon'
  | 'link'
  | 'appreciation';

interface Term {
  /** [singular, plural], lowercase. */
  forms: readonly [string, string];
  /**
   * Whether `localize` may rewrite this word inside free text. Words that are
   * also ordinary English verbs/nouns (link) are only available via `term`.
   */
  rewrite: boolean;
}

const t = (s: string, p: string, rewrite = true): Term => ({ forms: [s, p], rewrite });

export const TERM_PACKS: Readonly<Record<TermPackId, Record<Concept, Term>>> = {
  community: {
    quest: t('quest', 'quests'),
    hologram: t('hologram', 'holograms'),
    lunation: t('lunation', 'lunations'),
    ambassador: t('ambassador', 'ambassadors'),
    flow: t('flow', 'flows'),
    holon: t('holon', 'holons'),
    link: t('link', 'links', false),
    appreciation: t('appreciation', 'appreciations'),
  },
  business: {
    quest: t('task', 'tasks'),
    hologram: t('linked item', 'linked items'),
    lunation: t('cycle', 'cycles'),
    ambassador: t('admin', 'admins'),
    flow: t('budget', 'budgets'),
    holon: t('organization', 'organizations'),
    link: t('invite', 'invites', false),
    appreciation: t('kudos', 'kudos'),
  },
};

/** The term pack an edition speaks. */
export function packForEdition(edition: Edition): TermPackId {
  return edition === 'org' ? 'business' : 'community';
}

/** Match the casing of the source word: `Quest` → `Task`, `QUEST` → `TASK`. */
function matchCase(source: string, word: string): string {
  if (source.length > 1 && source === source.toUpperCase()) return word.toUpperCase();
  if (source[0] !== source[0].toLowerCase()) return word[0].toUpperCase() + word.slice(1);
  return word;
}

/** A concept's word in a pack. `opts.plural` picks the plural form. */
export function term(
  pack: TermPackId,
  concept: Concept,
  opts: { plural?: boolean; capitalize?: boolean } = {},
): string {
  const word = TERM_PACKS[pack][concept].forms[opts.plural ? 1 : 0];
  return opts.capitalize ? word[0].toUpperCase() + word.slice(1) : word;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// community word (singular or plural) → concept form index, longest first.
const REWRITE_SOURCES = (() => {
  const rows: { word: string; concept: Concept; plural: boolean }[] = [];
  for (const [concept, def] of Object.entries(TERM_PACKS.community) as [Concept, Term][]) {
    if (!def.rewrite) continue;
    rows.push({ word: def.forms[0], concept, plural: false });
    rows.push({ word: def.forms[1], concept, plural: true });
  }
  return rows.sort((a, b) => b.word.length - a.word.length);
})();

const REWRITE_RE = new RegExp(
  `(?<![/@#\\w])(${REWRITE_SOURCES.map((r) => escapeRe(r.word)).join('|')})\\b`,
  'gi',
);

/**
 * Rewrite community vocabulary in free text (MCP tool descriptions, bot
 * copy, catalog strings) into the target pack. The community pack is the
 * identity. Whole-word, case-preserving; plural-aware.
 */
export function localize(text: string, pack: TermPackId): string {
  if (pack === 'community') return text;
  const out = text.replace(REWRITE_RE, (match) => {
    const src = REWRITE_SOURCES.find((r) => r.word === match.toLowerCase());
    if (!src) return match;
    return matchCase(match, term(pack, src.concept, { plural: src.plural }));
  });
  // "a holon" -> "a organization" is wrong: fix the article before a vowel
  // sound the rewrite introduced (only for words this pack defines).
  const vowelWords = Object.values(TERM_PACKS[pack])
    .map((d) => d.forms[0])
    .filter((w) => /^[aeiou]/i.test(w));
  if (!vowelWords.length) return out;
  const re = new RegExp(`\\b([Aa]) (?=(?:${vowelWords.map(escapeRe).join('|')})\\b)`, 'g');
  return out.replace(re, (_m, a: string) => `${a}n `);
}

/** Convenience: localize for an edition. */
export function localizeFor(text: string, edition: Edition): string {
  return localize(text, packForEdition(edition));
}
