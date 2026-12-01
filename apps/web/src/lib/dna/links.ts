// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Where the dashboard's DNA pages point. There is one editor for a holon's
// DNA — the kiosk's, on hubs.network — so "Edit DNA" leaves for it. Joining
// is handed off the same way: the kiosk is where a request is followed (its
// waiting page) and where an admin answers one (the one-shot link, the
// badge on the gear); the dashboard sends people there instead of keeping
// a second copy of either.

import { joinLinkUrl, parseJoinLink } from "@holons/core/holons";

/** The kiosk origin; overridable for a local kiosk (`VITE_HUBS_URL`). */
export const HUBS_ORIGIN: string = (
  (import.meta.env?.VITE_HUBS_URL as string | undefined) ||
  "https://hubs.network"
).replace(/\/+$/, "");

const seg = (holon: string): string => encodeURIComponent(holon);

export const dnaHref = (holon: string): string => `/${seg(holon)}/dna`;
export const applyHref = (holon: string): string => `/${seg(holon)}/apply`;
export const holonHref = (holon: string): string => `/${seg(holon)}`;
export const editDnaHref = (holon: string): string =>
  `${HUBS_ORIGIN}/${seg(holon)}/dna?edit`;

/** Where a request is followed until it is answered: the kiosk's page for it. */
export const followHref = (holon: string): string =>
  `${HUBS_ORIGIN}/${seg(holon)}/onboarding`;

/**
 * A one-shot link (`/<holon>?link=<key>`) that landed on the dashboard, as
 * the kiosk address it belongs to — null when the address carries none.
 */
export function joinLinkHandoff(
  pathname: string,
  search: string,
): string | null {
  const key = parseJoinLink(search);
  const first = pathname.split("/").filter(Boolean)[0];
  if (!key || !first) return null;
  let holon = first;
  try {
    holon = decodeURIComponent(first);
  } catch {
    /* as written */
  }
  return joinLinkUrl(HUBS_ORIGIN, holon, key);
}

const SAFE_HREF =
  /^(https?:\/\/[^\s]+|mailto:[^\s]+|tg:\/\/[^\s]+|\/(?!\/)[^\s]*|#[^\s]*)$/i;

/**
 * A link a gene carries, when it is one this page may follow: http(s),
 * mailto:, tg://, a site path or an anchor. Core refuses anything else when
 * an admin writes it; this is the reader's own check (never a `javascript:`
 * link, whatever the relay hands over). Null when it is not.
 */
export function safeHref(href: string | undefined | null): string | null {
  const h = String(href ?? "").trim();
  return SAFE_HREF.test(h) ? h : null;
}

/** Whether a link leaves this site (opens in a new tab). */
export const isExternal = (href: string): boolean =>
  /^(https?:|tg:)/i.test(href);
