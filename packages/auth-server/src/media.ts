// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The server half of signed media URLs (rules: @holons/core/auth
// media-url.ts). A verified session gets a media grant; a request to a media
// route is let through without a session when its URL carries a valid
// signature. The grant is bound to the session's subject, scoped to the
// media routes, and never contains the session token.

import {
  mintMediaGrant,
  verifyMediaUrl,
  MEDIA_ROUTES,
  type MediaGrant,
} from "@holons/core/auth";
import { sessionSubject, type SessionIdentity } from "./session.js";

/** A media grant for a verified session, or null without one / a secret. */
export function mediaGrantFor(
  identity: SessionIdentity | null | undefined,
  jwtSecret: string,
  now?: number,
): MediaGrant | null {
  if (!identity || !jwtSecret) return null;
  return mintMediaGrant({
    secret: jwtSecret,
    subject: sessionSubject(identity),
    now,
  });
}

/** Whether a path is one of the routes a media grant opens. */
export function isMediaRoute(path: string): boolean {
  return Object.prototype.hasOwnProperty.call(MEDIA_ROUTES, path);
}

/**
 * Whether a request may reach a media route on the strength of its signed
 * URL alone (no cookie, no bearer). False for every other route.
 */
export function mediaUrlAuthorized(
  url: URL,
  jwtSecret: string,
  now?: number,
): boolean {
  if (!jwtSecret || !isMediaRoute(url.pathname)) return false;
  return verifyMediaUrl(url, { secret: jwtSecret, now });
}
