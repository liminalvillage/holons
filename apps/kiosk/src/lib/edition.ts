// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Kiosk edition state. The edition (community | org) resolves in core
// (`resolveEdition`: holon setting → deployment env default → community);
// this module only holds the reactive result so i18n and the tab registry can
// read it. It must stay free of `$lib/stores` / `$lib/i18n` imports (both
// import it).

import { writable } from "svelte/store";
import {
  resolveEdition,
  parseFeatureOverrides,
  type Edition,
  type FeatureOverrides,
} from "@holons/core/edition";

/** Deployment default, e.g. VITE_HOLONS_EDITION=org on a company kiosk. */
export const ENV_EDITION: unknown = (
  import.meta as { env?: Record<string, string | undefined> }
).env?.VITE_HOLONS_EDITION;

export const edition = writable<Edition>(
  resolveEdition({ envDefault: ENV_EDITION }),
);
export const featureOverrides = writable<FeatureOverrides>({});

/** Apply the displayed holon's raw settings doc (or null when unbound/unset). */
export function applyHolonEdition(raw: unknown): void {
  const doc = (raw ?? null) as { edition?: unknown; features?: unknown } | null;
  edition.set(resolveEdition({ envDefault: ENV_EDITION, settings: doc }));
  featureOverrides.set(parseFeatureOverrides(doc?.features));
}
