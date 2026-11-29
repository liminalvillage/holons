// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The web dashboard IS the Business (org) edition; the kiosk is the community
// edition. There is no switch: whatever HOLONS_EDITION / VITE_HOLONS_EDITION a
// deployment sets, every env-driven core call here (auth policy, API guard,
// tenant profile) sees `org`. Client- and server-safe (no secrets).
import type { Edition } from "@holons/core/edition";

export const EDITION: Edition = "org";

/** `env` with the edition pinned to this app's, for core *FromEnv helpers. */
export function withEdition<T extends object>(
  env: T,
): T & { HOLONS_EDITION: Edition; VITE_HOLONS_EDITION: Edition } {
  return { ...env, HOLONS_EDITION: EDITION, VITE_HOLONS_EDITION: EDITION };
}
