// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The relay reader chat sign-in polls (@holons/auth-server chat-login): a
// read-only, in-memory holosphere on this deployment's namespace and relays,
// where the WhatsApp and Signal bots write their sign-in confirmations.

import { env } from "$env/dynamic/private";
import type { HoloSphere } from "holosphere";
import { createHoloSphere, resolveEnforce } from "@holons/core/holosphere";
import { tenantFactoryOptions } from "@holons/core/tenant";
import type { ChatLoginReader } from "@holons/auth-server";
import { withEdition } from "$lib/editionEnv";
import { resolveFeedAppName } from "$lib/server/feedEnv";

let reader: HoloSphere | null = null;

export function chatLoginReader(): ChatLoginReader {
  reader ??= createHoloSphere({
    appName: resolveFeedAppName(env),
    ...tenantFactoryOptions({ env: withEdition(env) }),
    store: { adapter: "memory" },
    enforce: resolveEnforce(env.HOLOSPHERE_ENFORCE),
    ledger: false,
    rosterMirror: false,
  });
  const hs = reader;
  return { get: (holon, lens, key) => hs.get(holon, lens, key) };
}
