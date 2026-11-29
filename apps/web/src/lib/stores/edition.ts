// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The web dashboard is the Business (org) edition — always (see
// $lib/editionEnv). The feature registry lives in @holons/core/edition; this
// module holds the holon's admin module toggles (`settings.features`) and
// filters/renames the navigation with them.
import { derived, get, readable, writable } from "svelte/store";
import {
  parseFeatureOverrides,
  surfaceEnabled,
  type Edition,
  type FeatureOverrides,
} from "@holons/core/edition";
import { localize } from "@holons/core/vocabulary";
import { readHolonSettings } from "@holons/core/settings";
import { holosphereStore } from "./holosphere";
import { ID } from "../../dashboard/store";
import { EDITION } from "../editionEnv";

/** Always `org`; a readable store so components can keep `$edition`. */
export const edition = readable<Edition>(EDITION);
export const featureOverrides = writable<FeatureOverrides>({});

/** Apply a holon's raw settings doc: its module toggles (null → none). */
export function applyHolonEdition(raw: unknown): void {
  const doc = (raw ?? null) as { features?: unknown } | null;
  featureOverrides.set(parseFeatureOverrides(doc?.features));
}

/** Translate community wording in a string into the business term pack. */
export const vocab = readable((text: string) => localize(text, "business"));

/** Is this route segment ("library", "status", …) on for this holon? */
export const routeEnabled = derived(
  featureOverrides,
  ($o) => (segment: string) => surfaceEnabled(EDITION, segment, $o),
);

/** Filter + rename sidebar/top-nav entries (`link: "/library"`, `title`). */
export const navItems = <T extends { title: string; link: string }>(
  items: readonly T[],
) =>
  derived(featureOverrides, ($o) =>
    items
      .filter((i) => surfaceEnabled(EDITION, i.link.replace(/^\//, ""), $o))
      .map((i) => ({ ...i, title: localize(i.title, "business") })),
  );

/**
 * Follow the active holon: reload its settings doc whenever the holon or the
 * holosphere changes. Returns an unsubscribe. Best-effort — a failed read
 * keeps the current toggles.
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
      /* keep the current toggles */
    }
  };
  const offs = [ID.subscribe(run), holosphereStore.subscribe(run)];
  return () => offs.forEach((off) => off());
}
