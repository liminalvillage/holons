// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// `quests` (tasks and events alike) → NIP-52 calendar events (31923 time-based, 31922
// date-based) plus one 31925 RSVP companion per participant. Quests of
// `type:'need'` are classifieds, not calendar entries — see classified.ts.

import type { Companion, EventTemplate, LensCodec, NostrEventLike, Projected, ProjectionCtx, Reversed } from '../types.js';
import {
  HOLONS_ORIGIN_TAG,
  commonTags,
  deletionTemplate,
  geohashFromH3,
  isDateOnly,
  isUrl,
  isoToUnix,
  nowOf,
  parseProjectionAddress,
  parseProjectionDTag,
  projectionAddress,
  projectionDTag,
  pushIf,
  tagValue,
  unixToIso,
} from '../tags.js';
import { addParticipant, removeParticipant } from '../../tasks/participants.js';
import { hostsOf } from '../../tasks/hosts.js';
import type { Quest, QuestParticipant } from '../../tasks/types.js';
import { classifiedCodec, CLASSIFIED_KIND } from './classified.js';
import { REACTION_KIND, parseReaction, reactionCompanions } from './reactions.js';
import { addAppreciation, removeAppreciation } from '../../tasks/participants.js';

export const CALENDAR_TIME_KIND = 31923;
export const CALENDAR_DATE_KIND = 31922;
export const CALENDAR_RSVP_KIND = 31925;

type Participant = { id?: string | number; username?: string; first_name?: string } | string | number;

export interface CalendarRecord {
  id?: string | number;
  title?: string;
  description?: string;
  type?: string;
  status?: string;
  category?: string;
  picture?: string | null;
  when?: string;
  ends?: string;
  until?: string;
  where?: string;
  location?: string;
  hex?: string;
  participants?: Participant[];
  appreciation?: Participant[];
  /** Set by KronOS on an event shared from a person's own calendar; such a record is never projected. */
  calendarLink?: unknown;
  [key: string]: unknown;
}

/** True for a quest shared from a person's own calendar (a `calendarLink` object on it). */
export function isCalendarLinked(item: { calendarLink?: unknown } | null | undefined): boolean {
  const link = item?.calendarLink;
  return typeof link === 'object' && link !== null;
}

function participantId(p: Participant): string | number | undefined {
  if (typeof p === 'string' || typeof p === 'number') return p;
  return p?.id ?? p?.username;
}

/**
 * The RSVP published beside a record for each participant, so calendar apps
 * show who is going. The host that wrote the roster signs it with the
 * member's derived key and marks itself `changed-by`: it repeats what the
 * record says, and `isMirrorRsvp` keeps readers from folding it back.
 */
function rsvpCompanion(ctx: ProjectionCtx, holon: string, kind: number, dTag: string, id: string | number, userId: string | number): Companion {
  const address = projectionAddress(kind, ctx.holonPubkey, dTag);
  return {
    template: {
      kind: CALENDAR_RSVP_KIND,
      created_at: nowOf(ctx),
      tags: [
        ['a', address],
        ['d', projectionDTag('rsvp', holon, id)],
        ['status', 'accepted'],
        ['p', ctx.holonPubkey, '', 'changed-by'],
        ['t', 'shift'],
        ...commonTags(ctx, holon, 'rsvp', id),
      ],
      content: '',
    },
    authorHint: { userId },
  };
}

function projectCalendar(lens: string, holon: string, item: CalendarRecord, ctx: ProjectionCtx): Projected | null {
  const out = projectCalendarPrimary(lens, holon, item, ctx);
  if (!out || item.id === undefined || item.id === null) return out;
  const d = out.primary.tags.find((t) => t[0] === 'd')?.[1];
  if (!d) return out;
  const reactions = reactionCompanions(ctx, holon, lens, item.id, out.primary.kind, d, item.appreciation);
  return reactions.length ? { ...out, companions: [...(out.companions ?? []), ...reactions] } : out;
}

function projectCalendarPrimary(lens: string, holon: string, item: CalendarRecord, ctx: ProjectionCtx): Projected | null {
  if (item.id === undefined || item.id === null) return null;
  // An event shared from someone's own calendar (KronOS sets `calendarLink`)
  // stays inside the holon; it is not announced to every Nostr calendar.
  if (isCalendarLinked(item)) return null;
  if (item.type === 'need') return classifiedCodec.project(holon, item, ctx);
  if (item.type === 'offer' || item.type === 'request') return classifiedCodec.project(holon, item, ctx);
  if (item.status === 'cancelled') return null;
  const when = item.when ?? item.date;
  if (!when) return null; // an undated task is not a calendar entry
  const endsRaw = item.ends ?? item.until;
  const dTag = projectionDTag(lens, holon, item.id);
  const tags: string[][] = [['d', dTag]];
  pushIf(tags, 'title', item.title ?? String(item.id));

  let kind: number;
  if (isDateOnly(when)) {
    kind = CALENDAR_DATE_KIND;
    tags.push(['start', when]);
    if (isDateOnly(endsRaw)) tags.push(['end', endsRaw]);
  } else {
    const start = isoToUnix(when);
    if (start === undefined) return null;
    kind = CALENDAR_TIME_KIND;
    tags.push(['start', String(start)]);
    const end = isoToUnix(endsRaw);
    if (end !== undefined && end >= start) tags.push(['end', String(end)]);
    const tz = ctx.timezoneFor?.(holon);
    if (tz && tz !== 'UTC') {
      tags.push(['start_tzid', tz]);
      if (end !== undefined) tags.push(['end_tzid', tz]);
    }
  }
  pushIf(tags, 'location', item.location ?? item.where);
  pushIf(tags, 'g', geohashFromH3(item.hex, ctx));
  if (isUrl(item.picture)) tags.push(['image', item.picture]);
  pushIf(tags, 't', item.category);
  pushIf(tags, 't', item.type && item.type !== 'quest' ? item.type : undefined);

  const companions: Companion[] = [];
  // NIP-52 roles: who gives the event, then who attends it. A host who also
  // RSVPs is tagged once, as host.
  const hostKeys = new Set<string>();
  for (const h of hostsOf(item as unknown as Quest)) {
    const pk = h.id == null ? undefined : ctx.pubkeyFor?.(h.id);
    if (!pk || hostKeys.has(pk)) continue;
    hostKeys.add(pk);
    tags.push(['p', pk, '', 'host']);
  }
  for (const p of item.participants ?? []) {
    const uid = participantId(p);
    if (uid === undefined || uid === null) continue;
    const pk = ctx.pubkeyFor?.(uid);
    if (pk && !hostKeys.has(pk)) tags.push(['p', pk, '', 'participant']);
    companions.push(rsvpCompanion(ctx, holon, kind, dTag, item.id, uid));
  }
  tags.push(...commonTags(ctx, holon, lens, item.id));

  const primary: EventTemplate = {
    kind,
    created_at: nowOf(ctx),
    tags,
    content: typeof item.description === 'string' ? item.description : '',
  };
  return { primary, companions };
}

function retractCalendar(lens: string, holon: string, id: string, ctx: ProjectionCtx): EventTemplate[] {
  const dTag = projectionDTag(lens, holon, id);
  return [
    deletionTemplate(ctx, [
      { kind: CALENDAR_TIME_KIND, dTag },
      { kind: CALENDAR_DATE_KIND, dTag },
    ]),
    ...classifiedCodec.retract(holon, id, ctx),
  ];
}

/**
 * A person's own RSVP to a quest or event of `holon`, to be signed by THEIR
 * key: `accepted` to take part, `declined` to leave. It needs no seat in the
 * holon — any app reading the holon folds it into the record's participants
 * (reverse sync), the signer's key standing for them when the holon doesn't
 * know it. Addressed to the record's NIP-52 event (31923 when it has a time,
 * else 31922) under `ctx.holonPubkey`; one per person and record (`d`), so a
 * later answer replaces the earlier one.
 */
/** What an RSVP needs of its record: which one, and whether it has a time. */
export interface RsvpTarget {
  id?: string | number;
  when?: string | null;
  date?: string | null;
}

export function calendarRsvpTemplate(
  ctx: ProjectionCtx,
  holon: string,
  lens: 'quests' | 'events',
  item: RsvpTarget,
  going: boolean,
): EventTemplate {
  const id = item.id as string | number;
  const when = item.when ?? item.date;
  const kind = when && !isDateOnly(when) ? CALENDAR_TIME_KIND : CALENDAR_DATE_KIND;
  const dTag = projectionDTag(lens, holon, id);
  return {
    kind: CALENDAR_RSVP_KIND,
    created_at: nowOf(ctx),
    tags: [
      ['a', projectionAddress(kind, ctx.holonPubkey, dTag)],
      ['d', projectionDTag('rsvp', holon, id)],
      ['status', going ? 'accepted' : 'declined'],
      ...commonTags(ctx, holon, 'rsvp', id),
    ],
    content: '',
  };
}

// ---------------------------------------------------------------------------
// Reverse: external 31923/31922 edits and 31925 RSVPs → record claims.
// ---------------------------------------------------------------------------

/**
 * Only fields the event carries are patched — a calendar client that drops
 * `location` does not blank it. Status/category/participants never round-trip
 * through the calendar kinds (RSVPs do, separately).
 */
function parseCalendar(lens: string, event: NostrEventLike, ctx: ProjectionCtx): Reversed<CalendarRecord> | null {
  if (event.kind === CALENDAR_RSVP_KIND) return parseRsvp(lens, event, ctx);
  if (event.kind === REACTION_KIND) return parseReaction(event, ctx, lens) as Reversed<CalendarRecord> | null;
  if (event.kind === CLASSIFIED_KIND) {
    const r = classifiedCodec.parse!(event, ctx);
    return r && r.lens === lens ? (r as Reversed<CalendarRecord>) : null;
  }
  if (event.kind !== CALENDAR_TIME_KIND && event.kind !== CALENDAR_DATE_KIND) return null;
  const addr = parseProjectionDTag(tagValue(event, 'd'));
  if (!addr || addr.lens !== lens) return null;
  const patch: Partial<CalendarRecord> = {};
  const title = tagValue(event, 'title');
  if (typeof title === 'string' && title.trim()) patch.title = title;
  if (typeof event.content === 'string' && event.content.trim()) patch.description = event.content;
  const start = tagValue(event, 'start');
  const end = tagValue(event, 'end');
  if (event.kind === CALENDAR_DATE_KIND) {
    if (isDateOnly(start)) patch.when = start;
    if (isDateOnly(end)) patch.ends = end;
  } else {
    const s = unixToIso(start);
    if (s) patch.when = s;
    const e = unixToIso(end);
    if (e) patch.ends = e;
  }
  const location = tagValue(event, 'location');
  if (typeof location === 'string' && location.trim()) patch.location = location;
  return {
    lens, holon: addr.holon, id: addr.id, kind: event.kind, pubkey: event.pubkey,
    createdAt: event.created_at, eventId: event.id, patch,
  };
}

/**
 * Is this RSVP one a projection published (`rsvpCompanion`), rather than the
 * person's own (`calendarRsvpTemplate`)? It says nothing the record does not.
 * Read as a claim it puts people back on a card they were taken off, and in a
 * reader that cannot tell whose derived key signed it, it lists the same
 * person a second time, under that key.
 */
function isMirrorRsvp(event: NostrEventLike): boolean {
  const tags = event.tags ?? [];
  return tags.some((t) => t[0] === HOLONS_ORIGIN_TAG && t[1] === 'rsvp') && tags.some((t) => t[0] === 'p' && t[3] === 'changed-by');
}

function parseRsvp(lens: string, event: NostrEventLike, ctx: ProjectionCtx): Reversed<CalendarRecord> | null {
  if (isMirrorRsvp(event)) return null;
  // The `a` address is authoritative; the RSVP's own `d` may follow another
  // grammar (Elinor's `rsvp-…`) and is ignored. Any pubkey in the address is
  // accepted — web and bot publish under different holon keys.
  const a = parseProjectionAddress(tagValue(event, 'a'));
  if (!a || (a.kind !== CALENDAR_TIME_KIND && a.kind !== CALENDAR_DATE_KIND)) return null;
  const addr = parseProjectionDTag(a.dTag);
  if (!addr || addr.lens !== lens) return null;
  const status = tagValue(event, 'status');
  if (status !== 'accepted' && status !== 'declined') return null;
  return {
    lens, holon: addr.holon, id: addr.id, kind: event.kind, pubkey: event.pubkey,
    createdAt: event.created_at, eventId: event.id,
    rsvp: { pubkey: event.pubkey, userId: ctx.userIdFor?.(event.pubkey), status },
  };
}

function mergeCalendar(current: CalendarRecord, r: Reversed<CalendarRecord>, ctx: ProjectionCtx): CalendarRecord | null {
  if (r.reaction) {
    const uid = r.reaction.userId;
    if (uid === undefined || uid === null) return null;
    const quest = current as unknown as Quest;
    const list = Array.isArray(quest.appreciation) ? quest.appreciation : [];
    const has = list.some((p) => p && String(p.id) === String(uid));
    if (r.reaction.status === 'add') return has ? null : (addAppreciation(quest, { id: uid }) as unknown as CalendarRecord);
    return has ? (removeAppreciation(quest, uid) as unknown as CalendarRecord) : null;
  }
  if (r.rsvp) {
    // A key the holon doesn't know takes part as itself (its pubkey is its
    // id, as in a key-founded holon): going is going, no seat needed. Asked
    // again here: a host may learn whose key it is only after the parse.
    const uid = r.rsvp.userId ?? ctx.userIdFor?.(r.rsvp.pubkey) ?? r.rsvp.pubkey;
    if (uid === undefined || uid === null || uid === '') return null;
    const quest = current as unknown as Quest;
    const has = (Array.isArray(quest.participants) ? quest.participants : []).some((p) => p && String(p.id) === String(uid));
    if (r.rsvp.status === 'accepted') {
      if (has) return null;
      const existing = (current.participants ?? []).find((p) => typeof p === 'object' && p && String(p.id) === String(uid));
      const user: QuestParticipant = (existing as QuestParticipant) ?? { id: uid };
      return addParticipant(quest, user) as unknown as CalendarRecord;
    }
    if (!has) return null;
    return removeParticipant(quest, uid) as unknown as CalendarRecord;
  }
  if (r.patch) {
    if (r.kind === CLASSIFIED_KIND) return classifiedCodec.merge!(current, r as never, ctx) as CalendarRecord | null;
    let changed = false;
    const next: CalendarRecord = { ...current };
    for (const [k, v] of Object.entries(r.patch)) {
      if (v === undefined || (current as Record<string, unknown>)[k] === v) continue;
      (next as Record<string, unknown>)[k] = v;
      changed = true;
    }
    return changed ? next : null;
  }
  return null;
}

export function calendarCodec(lens: 'quests'): LensCodec<CalendarRecord> {
  return {
    lens,
    kinds: [CALENDAR_TIME_KIND, CALENDAR_DATE_KIND, CALENDAR_RSVP_KIND, REACTION_KIND, ...classifiedCodec.kinds],
    primary: '30078',
    project: (holon, item, ctx) => projectCalendar(lens, holon, item, ctx),
    retract: (holon, id, ctx) => retractCalendar(lens, holon, id, ctx),
    parse: (event, ctx) => parseCalendar(lens, event, ctx),
    merge: (current, r, ctx) => mergeCalendar(current, r, ctx),
  };
}
