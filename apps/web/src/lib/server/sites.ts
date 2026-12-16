// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Hosted holon sites on this deploy (/s/<holon>/…; @holons/site-ui
// `createHostedSites`): every holon on this deploy's relays whose
// ambassadors published a site. Read as a stranger, over the tenant's relays
// and namespace, the way the calendar feed reads.

import { tenantFactoryOptions } from "@holons/core/tenant";
import {
  createHostedSites,
  createSiteReader,
  type HostedSites,
} from "@holons/site-ui";
import { resolveFeedAppName } from "./feedEnv";
import { withEdition } from "$lib/editionEnv";

type Env = Record<string, string | undefined>;

/** Bound on one holon's relay catch-up: inside a function's 10 s with room for its partners. */
const CATCH_UP_MS = 4000;

let sites: HostedSites | null = null;

export function hostedSites(env: Env): HostedSites {
  sites ??= createHostedSites({
    reader: () =>
      createSiteReader({
        appName: resolveFeedAppName(env),
        relays: [...tenantFactoryOptions({ env: withEdition(env) }).relays],
      }),
    catchUpMs: CATCH_UP_MS,
  });
  return sites;
}
