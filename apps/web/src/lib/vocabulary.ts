// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What this deployment calls a holon. The web dashboard is the Business
// edition, so a holon is an "organization" (the business term pack's word)
// unless `VITE_HOLON_NOUN` (root `.env`) names another.
import {
  fillHolonNoun,
  holonWords,
  resolveHolonNoun,
  term,
} from "@holons/core/vocabulary";

export const HOLON_NOUN = resolveHolonNoun({
  setting:
    import.meta.env.VITE_HOLON_NOUN ||
    `${term("business", "holon")}/${term("business", "holon", { plural: true })}`,
});

export const words = holonWords(HOLON_NOUN, "en");

/** Fill the `{@holon}`-style tokens in `text`. */
export function nn(text: string): string {
  return fillHolonNoun(text, words);
}
