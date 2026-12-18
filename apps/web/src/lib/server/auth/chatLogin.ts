// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// What chat sign-in needs here beside @holons/auth-server chat-login, which
// is the whole of it on every server (this one, the kiosk, Holons ID):
//
//   - the reader it polls: a read-only, in-memory holosphere on this
//     deployment's namespace and relays, where the WhatsApp and Signal bots
//     write their sign-in confirmations;
//   - its two limits, one object for the process.

import { env } from "$env/dynamic/private";
import type { HoloSphere } from "holosphere";
import { createHoloSphere, resolveEnforce } from "@holons/core/holosphere";
import { tenantFactoryOptions } from "@holons/core/tenant";
import {
  chatLoginHolosphereReader,
  createChatLoginLimits,
  type ChatLoginReader,
} from "@holons/auth-server";
import { chatRelaysFromEnv } from "@holons/core/auth";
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
  return chatLoginHolosphereReader(reader, {
    appName: resolveFeedAppName(env),
    authors: chatRelaysFromEnv(env).authors,
  });
}

/** Codes per caller, polls per sign-in. */
export const chatLoginLimits = createChatLoginLimits();
