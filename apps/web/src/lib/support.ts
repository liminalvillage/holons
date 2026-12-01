// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Where people reach the team behind the app — the one place the web names it.

// TODO-confirm: support address
export const SUPPORT_EMAIL = "support@holons.io";

/** A `mailto:` link to support, with a subject line filled in. */
export function supportMailto(subject = "Holons: report a problem"): string {
  return `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}`;
}
