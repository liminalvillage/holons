// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The in-process limiter for auth endpoints is shared with Holons ID: it
// lives in @holons/auth-server (rate-limit.ts). This file keeps the web's
// imports.

export { createRateLimiter, type RateLimiter } from "@holons/auth-server";
