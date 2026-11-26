// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Web edition state. Resolution (holon setting → VITE_HOLONS_EDITION →
// community) and the feature registry live in @holons/core/edition; this
// module only holds the reactive result and filters/renames the navigation.
import { derived, get, writable } from "svelte/store";
import {
  parseFeatureOverrides,
  resolveEdition,
  surfaceEnabled,
  type Edition,
  type FeatureOverrides,
} from "@holons/core/edition";
import { localize, packForEdition } from "@holons/core/vocabulary";
import { readHolonSettings } from "@holons/core/settings";
import { holosphereStore } from "./holosphere";
import { ID } from "../../dashboard/store";

const ENV_EDITION: unknown = import.meta.env.VITE_HOLONS_EDITION;

export const edition = writable<Edition>(
  resolveEdition({ envDefault: ENV_EDITION }),
);
export const featureOverrides = writable<FeatureOverrides>({});

/** Apply a holon's raw settings doc (null → deployment default). */
export function applyHolonEdition(raw: unknown): void {
  const doc = (raw ?? null) as { edition?: unknown; features?: unknown } | null;
  edition.set(resolveEdition({ envDefault: ENV_EDITION, settings: doc }));
  featureOverrides.set(parseFeatureOverrides(doc?.features));
}

/** Translate community wording in a string into the current edition's pack. */
export const vocab = derived(
  edition,
  ($e) => (text: string) => localize(text, packForEdition($e)),
);

/** Is this route segment ("library", "status", …) shown in this edition? */
export const routeEnabled = derived(
  [edition, featureOverrides],
  ([$e, $o]) =>
    (segment: string) =>
      surfaceEnabled($e, segment, $o),
);

/** Filter + rename sidebar/top-nav entries (`link: "/library"`, `title`). */
export const navItems = <T extends { title: string; link: string }>(
  items: readonly T[],
) =>
  derived([edition, featureOverrides], ([$e, $o]) =>
    items
      .filter((i) => surfaceEnabled($e, i.link.replace(/^\//, ""), $o))
      .map((i) => ({ ...i, title: localize(i.title, packForEdition($e)) })),
  );

/**
 * Follow the active holon: reload its settings doc whenever the holon or the
 * holosphere changes. Returns an unsubscribe. Best-effort — a failed read
 * keeps the deployment default.
 */
export function startEditionSync(): () => void {
  let seq = 0;
  const run = async () => {
    const id = get(ID);
    const hs = get(holosphereStore);
    const mine = ++seq;
    if (!id || !hs) return;
    try {
      const raw = await readHolonSettings(hs, id);
      if (mine === seq) applyHolonEdition(raw);
    } catch {
      /* keep the current edition */
    }
  };
  const offs = [ID.subscribe(run), holosphereStore.subscribe(run)];
  return () => offs.forEach((off) => off());
}
