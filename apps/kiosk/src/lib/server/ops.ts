// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Server-side operations wiring for the kiosk: error reporter (inert unless
// SENTRY_DSN is set) and the API guard (rate limits; session requirement when
// HOLONS_EDITION=business). Logic lives in @holons/core/ops.

import { env } from "$env/dynamic/private";
import { createApiGuardFromEnv, createErrorReporter } from "@holons/core/ops";

export const startedAt = Date.now();

export const reporter = createErrorReporter({
  dsn: env.SENTRY_DSN,
  service: "kiosk",
  environment: env.SENTRY_ENVIRONMENT || env.NODE_ENV || "production",
  release: env.SENTRY_RELEASE || env.COMMIT_REF,
});

// Kiosk boards are public read-only displays, so the business edition gates
// only the spend/proxy endpoints (AI, OpenCollective), not image/avatar.
export const apiGuard = createApiGuardFromEnv(
  env as Record<string, string | undefined>,
  { businessPrefixes: ["/api/ai", "/api/opencollective"] },
);
