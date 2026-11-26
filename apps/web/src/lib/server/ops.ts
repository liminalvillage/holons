// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Server-side operations wiring for the web app: error reporter (inert unless
// SENTRY_DSN is set) and the API guard (rate limits; session requirement when
// HOLONS_EDITION=business). Logic lives in @holons/core/ops.

import { env } from "$env/dynamic/private";
import { createApiGuardFromEnv, createErrorReporter } from "@holons/core/ops";

export const startedAt = Date.now();

export const reporter = createErrorReporter({
  dsn: env.SENTRY_DSN,
  service: "web",
  environment: env.SENTRY_ENVIRONMENT || env.NODE_ENV || "production",
  release: env.SENTRY_RELEASE || env.COMMIT_REF,
});

export const apiGuard = createApiGuardFromEnv(
  env as Record<string, string | undefined>,
);
