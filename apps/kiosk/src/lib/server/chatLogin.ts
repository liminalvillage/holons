// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// What chat sign-in needs here beside @holons/auth-server chat-login, which
// is the whole of it on every server (this one, the web app, Holons ID):
//
//   - the reader it polls: this deployment's holosphere, where the WhatsApp
//     and Signal bots write their sign-in confirmations;
//   - its two limits, one object for the process.

import { env } from "$env/dynamic/private";
import {
  chatLoginHolosphereReader,
  createChatLoginLimits,
  type ChatLoginReader,
} from "@holons/auth-server";
import { chatRelaysFromEnv } from "@holons/core/auth";
import type { HoloSphere } from "holosphere";
import { resolveFeedAppName } from "$lib/server/feedEnv";
import { deployedHolosphere } from "$lib/server/front";

let reader: HoloSphere | null = null;

export function chatLoginReader(): ChatLoginReader {
  reader ??= deployedHolosphere(env);
  return chatLoginHolosphereReader(reader, {
    appName: resolveFeedAppName(env),
    authors: chatRelaysFromEnv(env).authors,
  });
}

/** Codes per caller, polls per sign-in. */
export const chatLoginLimits = createChatLoginLimits();
