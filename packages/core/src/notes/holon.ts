// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The person's own holon as a second brain: the needs on their profile (the
// `needs` list every surface edits — `/needs` on Telegram, the profile
// page) read as one note, each need a `#need` line, so "2 kg flour" there
// proposes the same record as the same line in a vault would.

import type { Note, NoteSource } from './types.js';

export interface HolonSourceOptions {
  /** The personal holon's id, for note refs. */
  holonId: string;
  /** The profile's needs, as stored. */
  readNeeds(): Promise<readonly unknown[] | null | undefined>;
  now?: () => number;
}

/** One line per need: no line breaks, no nested declarations, at most 200 characters. */
const cleanNeed = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').replace(/^#?(need|offer)\b\s*/i, '').trim();
  return s ? s.slice(0, 200) : null;
};

export function createHolonSource(opts: HolonSourceOptions): NoteSource {
  const name = `holon:${opts.holonId}`;
  let last = '';
  return {
    name,
    async scan(since?: number): Promise<Note[]> {
      const needs = ((await opts.readNeeds()) ?? []).map(cleanNeed).filter((s): s is string => !!s);
      const body = needs.map((n) => `- #need ${n}`).join('\n');
      // The profile has no change times: it changed when its text did.
      if (since !== undefined && body === last) return [];
      last = body;
      return [{ ref: { source: name, id: 'profile/needs' }, title: 'Needs on my profile', body, frontmatter: {}, updatedAt: (opts.now ?? Date.now)() }];
    },
  };
}

/** Several sources read as one: refs keep each source's name, so ids never collide. */
export function combineSources(sources: readonly NoteSource[]): NoteSource {
  return {
    name: sources.map((s) => s.name).join('+'),
    async scan(since?: number) {
      return (await Promise.all(sources.map((s) => s.scan(since)))).flat();
    },
  };
}
