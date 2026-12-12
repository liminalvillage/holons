// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Pages from outside this repository (see @holons/core/extensions): the
// screens this build was given, each under `/<holon>/x/<id>` — a segment of
// their own, so an extension can never shadow one of the dashboard's routes.

import { modules } from "virtual:holons-view-extensions";
import {
  viewExtensionsOf,
  viewLabel,
  type ViewExtension,
} from "@holons/core/extensions";
import ExtensionIcon from "../dashboard/sidebar/icons/ExtensionIcon.svelte";

/** The route segment extension pages live under. */
export const EXTENSION_SEGMENT = "x";

export const EXTENSION_VIEWS: readonly ViewExtension[] =
  viewExtensionsOf(modules);

/** The extension a page id names, or null. */
export function extensionOf(id: string | undefined): ViewExtension | null {
  return EXTENSION_VIEWS.find((v) => v.id === id) ?? null;
}

/** The extensions' entries for the navigation, shaped like the dashboard's own. */
export const extensionNav = EXTENSION_VIEWS.map((v) => ({
  title: viewLabel(v, "en"),
  icon: ExtensionIcon,
  link: `/${EXTENSION_SEGMENT}/${v.id}`,
}));
