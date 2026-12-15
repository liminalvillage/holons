// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * @holons/core/site — a holon as a public website.
 *
 * A public holon holds what an organization tells the world: who it is (its
 * DNA), its programme (events on the `quests` lens), what it needs (needs)
 * and what it yields (offers). `readHolonSite` gathers that into ONE view
 * model any website can show, adds what its federation partners publish and
 * where the two meet (`opportunities`), and `siteLlmsTxt` says the same in
 * Markdown for language models. The people steering the site edit the holon
 * from any Holons surface; the site only reads.
 *
 * `settings.site` (an ambassador's word) says where the holon's website is
 * and which key speaks for it when another site's agent writes.
 * See docs/holon-sites.md.
 */

export {
  HOLON_SITE_SCHEMA,
  PROGRAMME_DAYS,
  type HolonSite,
  type SiteEvent,
  type SiteGene,
  type SiteIdentity,
  type SiteNeed,
  type SiteOpportunity,
  type SitePartner,
  type SiteYield,
} from './types.js';
export { SITE_FIELD, normalizeSiteSettings, saveSiteSettings, siteAgentOf, type SiteSettings } from './settings.js';
export { buildHolonSite, findOpportunities, siteItems, type HolonSiteInput, type SiteItems, type SiteSource } from './build.js';
export { SITE_PARTNER_LIMIT, SITE_READ_MS, readHolonSite, type ReadHolonSiteOptions } from './read.js';
export { siteLlmsTxt } from './llms.js';
