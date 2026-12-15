// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Where to negotiate about a record. A need or offer that accepts
// negotiation names the key its agent listens on, in the record's
// `negotiate` field. A record without one is its holon's to answer for, when
// the holon's ambassadors named an agent (`settings.site.agent`, see
// `@holons/core/site`). With neither, it is not negotiated in this format:
// nobody guesses a key from a user id.

import type { NegotiationSubject } from './types.js';

/** The record field holding the agent key (hex) that negotiates for it. */
export const NEGOTIATE_FIELD = 'negotiate';

const HEX64 = /^[0-9a-f]{64}$/i;

/**
 * The key to write to about this record, or null when it accepts no
 * negotiation. `holonAgent` is the agent the record's holon names, for a
 * record that names none itself.
 */
export function negotiationContact(record: unknown, holonAgent?: string | null): string | null {
  for (const key of [(record as Record<string, unknown> | null)?.[NEGOTIATE_FIELD], holonAgent]) {
    if (typeof key === 'string' && HEX64.test(key)) return key.toLowerCase();
  }
  return null;
}

/** The subject a thread about this record carries; null when it is neither a need nor an offer. */
export function subjectOfRecord(record: unknown, holon: string): NegotiationSubject | null {
  const r = record as Record<string, unknown> | null;
  if (!r || (r.type !== 'need' && r.type !== 'offer') || r.id == null) return null;
  const title = typeof r.title === 'string' && r.title ? r.title.slice(0, 200) : undefined;
  return { kind: r.type, holon: String(holon), id: String(r.id), ...(title ? { title } : {}) };
}
