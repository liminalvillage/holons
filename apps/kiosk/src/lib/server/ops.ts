// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Server-side operations wiring for the kiosk: error reporter (inert unless
// SENTRY_DSN is set) and the API guard (rate limits). Logic lives in @holons/core/ops.

import { env } from "$env/dynamic/private";
import { createApiGuardFromEnv, createErrorReporter } from "@holons/core/ops";
import { withEdition } from "$lib/editionEnv";

export const startedAt = Date.now();

export const reporter = createErrorReporter({
  dsn: env.SENTRY_DSN,
  service: "kiosk",
  environment: env.SENTRY_ENVIRONMENT || env.NODE_ENV || "production",
  release: env.SENTRY_RELEASE || env.COMMIT_REF,
});

// The kiosk is the community edition: rate limits only, no session gate.
export const apiGuard = createApiGuardFromEnv(
  withEdition(env) as Record<string, string | undefined>,
);
