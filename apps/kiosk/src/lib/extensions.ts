// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Screens from outside this repository (see @holons/core/extensions): which
// of them the holon on screen has. Asked once per holon; the answer decides
// whether the tab is offered (stores `extensionsShown`).

import { viewAvailable } from "@holons/core/extensions";
import { getHolosphere } from "./holosphere";
import { EXTENSION_VIEWS, extensionHas, holonId } from "./stores";

/** Keep `extensionHas` in step with the holon on screen. Returns the stop. */
export function watchExtensions(): () => void {
  if (!EXTENSION_VIEWS.length) return () => {};
  let run = 0;
  const ask = async (holon: string | null): Promise<void> => {
    const mine = ++run;
    extensionHas.set({});
    if (!holon) return;
    const holosphere = await getHolosphere();
    const answers = await Promise.all(
      EXTENSION_VIEWS.map(
        async (v) =>
          [v.id, await viewAvailable(v, { holon, holosphere })] as const,
      ),
    );
    // A slower answer for the holon we left must not land on this one.
    if (mine === run) extensionHas.set(Object.fromEntries(answers));
  };
  return holonId.subscribe((holon) => void ask(holon).catch(() => {}));
}
