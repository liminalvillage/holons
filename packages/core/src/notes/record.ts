// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A candidate becomes the same need or offer record every surface already
// reads (`createNeed` / `createOffer`), with only what the disclosure policy
// lets out. The record's id derives from the note ref, so scanning the same
// note twice proposes the same record, never a second one.

import { cellToParent, getResolution, isValidCell } from 'h3-js';
import { createNeed } from '../needs/transform.js';
import type { PublishedNeed } from '../needs/types.js';
import { createOffer } from '../offers/transform.js';
import type { OfferRecord } from '../offers/types.js';
import type { QuestInitiator } from '../tasks/types.js';
import { NEGOTIATE_FIELD } from '../negotiation/contact.js';
import type { NoteCandidate, DisclosurePolicy } from './types.js';

export interface RecordContext {
  /** The holon the record is written to — the person's own holon. */
  holonId: string | number;
  /** The person, as the record's initiator. */
  initiator: QuestInitiator;
  /** The H3 cell the person publishes from. */
  hex?: string;
  policy?: DisclosurePolicy;
  /** The agent key (hex) that negotiates for these records; others write to it. */
  negotiate?: string;
  now?: number;
}

/** The record id a candidate always gets. */
export const noteRecordId = (c: Pick<NoteCandidate, 'kind' | 'noteRef'>): string => `note-${c.kind}-${c.noteRef}`;

/** The tags a policy lets out. */
export function disclosedTags(tags: readonly string[], policy: DisclosurePolicy = {}): string[] {
  const share = policy.shareTags;
  if (!share) return [];
  if (share === true) return [...tags];
  const allowed = new Set(share.map((t) => t.toLowerCase()));
  return tags.filter((t) => allowed.has(t.toLowerCase()));
}

/** The hex a policy lets out: coarsened to `maxHexResolution`, dropped when invalid. */
export function disclosedHex(hex: string | undefined, policy: DisclosurePolicy = {}): string | undefined {
  if (!hex || !isValidCell(hex)) return undefined;
  const max = policy.maxHexResolution;
  if (max == null || getResolution(hex) <= max) return hex;
  return cellToParent(hex, Math.max(0, Math.floor(max)));
}

export function candidateToRecord(c: NoteCandidate, ctx: RecordContext): PublishedNeed | OfferRecord {
  const policy = ctx.policy ?? {};
  const common = {
    holonId: ctx.holonId,
    initiator: ctx.initiator,
    title: c.title,
    category: c.category,
    itemType: c.itemType,
    description: policy.shareDescription ? c.description : undefined,
    tags: disclosedTags(c.tags, policy),
    expiresAt: c.expiresAt,
    hex: disclosedHex(ctx.hex, policy),
    id: noteRecordId(c),
    now: ctx.now,
  };
  const record: PublishedNeed | OfferRecord =
    c.kind === 'need'
      ? createNeed({ ...common, demand: { quantity: c.quantity, unit: c.unit }, urgency: c.urgency })
      : createOffer({ ...common, supply: { quantity: c.quantity, unit: c.unit }, mode: c.mode });
  return ctx.negotiate ? { ...record, [NEGOTIATE_FIELD]: ctx.negotiate.toLowerCase() } : record;
}
