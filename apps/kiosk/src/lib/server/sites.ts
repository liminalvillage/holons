// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Hosted holon sites on this deploy (/s/<holon>/…; @holons/site-ui
// `createHostedSites`): every holon on the screens' relays whose ambassadors
// published a site. Read as a stranger, in the namespace and over the relays
// the calendar feed and the front endpoint use ($lib/server/feedEnv).

import {
  createHostedSites,
  createSiteReader,
  type HostedSites,
} from "@holons/site-ui";
import { ENDPOINT_CATCH_UP_MS } from "$lib/server/front";
import { resolveFeedAppName, resolveFeedRelays } from "$lib/server/feedEnv";

type Env = Record<string, string | undefined>;

let sites: HostedSites | null = null;

export function hostedSites(env: Env): HostedSites {
  sites ??= createHostedSites({
    reader: () =>
      createSiteReader({
        appName: resolveFeedAppName(env),
        relays: resolveFeedRelays(env),
      }),
    // Each holon and its partners within a function's 10 s.
    catchUpMs: ENDPOINT_CATCH_UP_MS - 1000,
  });
  return sites;
}
