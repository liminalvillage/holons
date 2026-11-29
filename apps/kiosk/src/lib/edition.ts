// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The displayed holon's admin module toggles (`settings.features`), read by
// the tab registry against core's community feature table (the kiosk is the
// community edition — see ./editionEnv). It must stay free of `$lib/stores`
// imports (stores imports it).

import { writable } from "svelte/store";
import {
  parseFeatureOverrides,
  type FeatureOverrides,
} from "@holons/core/edition";

export const featureOverrides = writable<FeatureOverrides>({});

/** Apply the displayed holon's raw settings doc: its module toggles. */
export function applyHolonEdition(raw: unknown): void {
  const doc = (raw ?? null) as { features?: unknown } | null;
  featureOverrides.set(parseFeatureOverrides(doc?.features));
}
