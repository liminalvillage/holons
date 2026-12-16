// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Settings → Website: read and write the holon's `settings.site`
// (@holons/core/site). What a field accepts and who may set it are core's
// (`saveSiteSettings`, a guarded settings field: an ambassador's word); this
// only routes the kiosk's instance and its deploy's address.

import {
  hostedSiteUrl,
  normalizeSiteSettings,
  saveSiteSettings,
  siteEmbed,
  type SiteEmbed,
  type SiteSettings,
} from "@holons/core/site";
import { readHolonSettings } from "@holons/core/settings";
import { getHolosphere } from "$lib/holosphere";
import { publicOrigin } from "$lib/native/api";

/** The holon's site settings, as every surface reads them. */
export async function loadWebsite(holon: string): Promise<SiteSettings> {
  const hs = await getHolosphere();
  return normalizeSiteSettings(await readHolonSettings(hs, holon));
}

/** Change some fields (`''` clears one); throws core's reason when a value is refused. */
export async function saveWebsite(
  holon: string,
  patch: SiteSettings,
): Promise<SiteSettings> {
  const hs = await getHolosphere();
  return saveSiteSettings(hs, holon, patch, await readHolonSettings(hs, holon));
}

/** Where this deploy serves the holon's site, and what a website pastes to show it. */
export function hostedEmbed(holon: string): SiteEmbed {
  return siteEmbed(hostedSiteUrl(publicOrigin(), holon));
}
