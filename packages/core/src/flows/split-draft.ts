// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * A holon's way out, as something a hand can edit: how much it keeps, and
 * who the rest goes to, ring by ring.
 *
 * What a draft covers is what stays editable under a genesis lock — the
 * rings, the slope, who sits where — plus the keep, which the lock holds.
 * The contributors' split (shares, buckets) is not here: it is the rule the
 * lock protects, and it has its own tools.
 *
 * A holon placed on a ring only counts when the federation record names it
 * (`toAllocationPartners` drops the rest on every read), so a draft marks
 * the ones that would vanish instead of letting them be saved in silence.
 *
 * Pure: every step returns a new draft.
 */

import { allocate, normalizeAllocationConfig, type AllocationConfig, type AllocationPartner } from './allocation.js';

export const MAX_SPLIT_RINGS = 10;

export interface SplitRecipient {
  id: string;
  name: string;
  kind: 'holon' | 'person';
  /** 1-based; 0 means not placed. */
  ring: number;
  /** A holon the federation record names. Always true for a person: a person needs no link. */
  federated: boolean;
  /** Its resource base, when known: what a `resourced` split weighs. */
  resources?: number;
}

export interface SplitDraft {
  /** Percent the holon's own contributors keep; the rest goes down the rings. */
  keep: number;
  steepness: number;
  nzones: number;
  /** Percent of what goes down the rings that is sent by resource base instead (`resources.ts`). */
  resourced: number;
  /** Everyone placed on a ring. */
  recipients: SplitRecipient[];
  /** Who could be placed and is not: federated holons, and the people offered. */
  candidates: SplitRecipient[];
  /** The keep is held by the genesis lock. */
  locked: boolean;
}

export interface SplitDraftInput {
  config: Partial<AllocationConfig> | null | undefined;
  zones?: Record<string, number> | null;
  people?: Record<string, number> | null;
  /** The genesis lock, when the split has one. */
  genesis?: unknown;
  /** The holons the federation record names. */
  federated?: readonly string[] | null;
  /** People who may be placed: the holon's own, an approved applicant. */
  persons?: readonly string[] | null;
  names?: Record<string, string> | null;
  /** Party → resource base, for the preview of a `resourced` split. */
  resources?: Record<string, number> | null;
}

const ringOf = (raw: unknown, nzones: number): number => {
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, nzones) : 0;
};

const byName = (a: SplitRecipient, z: SplitRecipient) => a.ring - z.ring || a.name.localeCompare(z.name) || a.id.localeCompare(z.id);

/** The stored split, the federation record and the offered people, as a draft. */
export function draftFromInputs(input: SplitDraftInput): SplitDraft {
  const config = normalizeAllocationConfig(input.config ?? {});
  const nzones = Math.max(1, Math.min(MAX_SPLIT_RINGS, config.nzones));
  const names = input.names ?? {};
  const federated = new Set((input.federated ?? []).map((id) => String(id ?? '')).filter(Boolean));
  const all = new Map<string, SplitRecipient>();
  const put = (id: string, kind: SplitRecipient['kind'], ring: number, linked: boolean) => {
    if (!id || all.has(id)) return;
    const resources = Number(input.resources?.[id]);
    all.set(id, { id, name: names[id] || id, kind, ring, federated: linked, ...(resources > 0 ? { resources } : {}) });
  };
  // A person's id can also be a federation partner; the partner's seat wins, as on every read.
  for (const id of federated) put(id, 'holon', ringOf(input.zones?.[id] ?? input.people?.[id], nzones), true);
  for (const [id, ring] of Object.entries(input.zones ?? {})) put(String(id), 'holon', ringOf(ring, nzones), false);
  for (const [id, ring] of Object.entries(input.people ?? {})) put(String(id), 'person', ringOf(ring, nzones), true);
  for (const id of input.persons ?? []) put(String(id ?? ''), 'person', 0, true);

  const rows = [...all.values()];
  return {
    keep: config.interiorPercent,
    steepness: config.steepness,
    nzones,
    resourced: config.resourced ?? 0,
    recipients: rows.filter((r) => r.ring >= 1).sort(byName),
    // An unlinked holon with no ring is nothing: it is neither placed nor placeable.
    candidates: rows.filter((r) => r.ring < 1 && r.federated).sort(byName),
    locked: !!input.genesis,
  };
}

const clamp = (v: unknown, lo: number, hi: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : lo;
};

/** Set what the holon keeps. A locked draft does not move. */
export function setKeep(draft: SplitDraft, keep: number): SplitDraft {
  if (draft.locked) return draft;
  return { ...draft, keep: Math.round(clamp(keep, 0, 100)) };
}

export function setSteepness(draft: SplitDraft, steepness: number): SplitDraft {
  return { ...draft, steepness: Math.round(clamp(steepness, 0, 100)) };
}

/** Set how much of what goes down the rings follows resource base: the public rule, 0 to turn it off. */
export function setResourced(draft: SplitDraft, resourced: number): SplitDraft {
  return { ...draft, resourced: Math.round(clamp(resourced, 0, 100)) };
}

/** Set how many rings there are; whoever sat further out moves to the new outermost. */
export function setRingCount(draft: SplitDraft, nzones: number): SplitDraft {
  const n = Math.round(clamp(nzones, 1, MAX_SPLIT_RINGS));
  return {
    ...draft,
    nzones: n,
    recipients: draft.recipients.map((r) => (r.ring > n ? { ...r, ring: n } : r)).sort(byName),
  };
}

/**
 * Put a party on a ring, or take it off with ring 0. Works on a recipient
 * and on a candidate alike; an id the draft does not know is left alone —
 * `addRecipient` is how a new party enters.
 */
export function setRing(draft: SplitDraft, id: string, ring: number): SplitDraft {
  const known = [...draft.recipients, ...draft.candidates].find((r) => r.id === id);
  if (!known) return draft;
  const next: SplitRecipient = { ...known, ring: ringOf(ring, draft.nzones) };
  const recipients = draft.recipients.filter((r) => r.id !== id);
  const candidates = draft.candidates.filter((r) => r.id !== id);
  if (next.ring >= 1) recipients.push(next);
  else if (next.federated) candidates.push(next);
  return { ...draft, recipients: recipients.sort(byName), candidates: candidates.sort(byName) };
}

/**
 * The draft with a whole split laid over it — a proposal, read to see it:
 * keep, rings, slope and who sits where all come from `save`; a party it
 * places that the draft did not know joins with its id for a name. A locked
 * keep stays as it is.
 */
export function draftWithSave(draft: SplitDraft, save: SplitSave): SplitDraft {
  const c = save.config ?? {};
  let next: SplitDraft = {
    ...draft,
    ...(draft.locked || c.interiorPercent == null ? {} : { keep: Math.round(clamp(c.interiorPercent, 0, 100)) }),
    ...(c.steepness == null ? {} : { steepness: Math.round(clamp(c.steepness, 0, 100)) }),
    ...(c.resourced == null ? {} : { resourced: Math.round(clamp(c.resourced, 0, 100)) }),
  };
  next = setRingCount(next, c.nzones ?? draft.nzones);
  const placed = new Map<string, { ring: number; kind: SplitRecipient['kind'] }>();
  for (const [id, ring] of Object.entries(save.zones ?? {})) placed.set(id, { ring: Number(ring), kind: 'holon' });
  for (const [id, ring] of Object.entries(save.people ?? {})) placed.set(id, { ring: Number(ring), kind: 'person' });
  for (const r of next.recipients) if (!placed.has(r.id)) next = setRing(next, r.id, 0);
  for (const [id, p] of placed) next = addRecipient(next, { id, kind: p.kind }, Math.max(1, p.ring));
  return next;
}

/** Take a party off its ring. */
export const removeRecipient = (draft: SplitDraft, id: string): SplitDraft => setRing(draft, id, 0);

/**
 * The ring a newcomer joins for a share equal to most others': the ring most
 * of those placed sit on (the outer one on a tie: a newcomer does not start
 * on the biggest share), the first ring when nobody is placed yet.
 */
export function joinRingOf(rings: Iterable<number>, nzones: number): number {
  const n = Math.max(1, Math.floor(Number(nzones)) || 1);
  const count = new Map<number, number>();
  for (const raw of rings) {
    const ring = ringOf(raw, n);
    if (ring >= 1) count.set(ring, (count.get(ring) ?? 0) + 1);
  }
  let best = 1;
  let most = 0;
  for (const [ring, c] of [...count].sort((a, z) => a[0] - z[0])) {
    if (c >= most) {
      most = c;
      best = ring;
    }
  }
  return best;
}

export const joinRing = (draft: Pick<SplitDraft, 'recipients' | 'nzones'>): number =>
  joinRingOf(
    draft.recipients.map((r) => r.ring),
    draft.nzones,
  );

/** Offer a party the draft did not know and place it — where most already sit (`joinRing`) unless told otherwise. */
export function addRecipient(
  draft: SplitDraft,
  party: { id: string; name?: string; kind?: SplitRecipient['kind']; federated?: boolean },
  ring?: number,
): SplitDraft {
  const id = String(party.id ?? '').trim();
  if (!id) return draft;
  const known = [...draft.recipients, ...draft.candidates].some((r) => r.id === id);
  const kind = party.kind ?? 'holon';
  const base = known
    ? draft
    : {
        ...draft,
        candidates: [
          ...draft.candidates,
          { id, name: party.name || id, kind, ring: 0, federated: kind === 'person' ? true : party.federated !== false },
        ],
      };
  return setRing(base, id, ring ?? joinRing(draft));
}

export interface SplitPreviewRow extends SplitRecipient {
  /** Share of everything the holon receives. */
  percentage: number;
}

export interface SplitPreview {
  keep: number;
  /** What actually leaves: the rest, when someone is placed to receive it. */
  passed: number;
  /** The rest when nobody is placed: it has nowhere to go and stays. */
  unplaced: number;
  rows: SplitPreviewRow[];
  rings: Array<{ ring: number; percentage: number; count: number }>;
}

/** What the draft would pay, by the same `allocate` every surface reads the split with. */
export function previewDraft(draft: SplitDraft): SplitPreview {
  const zoned: AllocationPartner[] = draft.recipients.map((r) => ({
    id: r.id,
    name: r.name,
    zone: r.ring,
    kind: r.kind,
    ...(r.resources ? { resources: r.resources } : {}),
  }));
  const result = allocate({
    total: null,
    config: { interiorPercent: draft.keep, steepness: draft.steepness, nzones: draft.nzones, resourced: draft.resourced ?? 0 },
    members: [],
    zoned,
  });
  const share = new Map<string, number>();
  const rings: SplitPreview['rings'] = [];
  for (const zone of result.exterior) {
    const members = zone.members ?? [];
    for (const m of members) share.set(m.id, (share.get(m.id) ?? 0) + m.percentage);
    // A ring nobody sits on passes nothing on: its share stays (`unplaced`).
    if (zone.zone != null) rings.push({ ring: zone.zone, percentage: members.length ? zone.percentage : 0, count: members.length });
  }
  const rows = draft.recipients
    .map((r) => ({ ...r, percentage: share.get(r.id) ?? 0 }))
    .sort((a, z) => a.ring - z.ring || z.percentage - a.percentage || a.name.localeCompare(z.name));
  const passed = rows.reduce((sum, r) => sum + r.percentage, 0);
  // What is left over by arithmetic alone (three thirds short of everything by a hair) is nothing.
  const left = 100 - draft.keep - passed;
  return { keep: draft.keep, passed, unplaced: left > 1e-9 ? left : 0, rows, rings: rings.sort((a, z) => a.ring - z.ring) };
}

/** The smallest share a recipient can be set to, in percent of everything: below it, take them off instead. */
export const MIN_SHARE = 0.1;
/** Fits whose worst share lands this near each other read the same to one decimal: a twentieth of a point. */
const FIT_SAME = 0.0005;

/**
 * The draft with its rings and slope fitted to the shares asked for.
 *
 * A split stores no share: a recipient weighs its ring, each ring a fixed
 * fraction of the one inside it (the slope). So a share asked for is said
 * with the nearest rings and slope that exist — `targets` are weights, read
 * against their own sum, a recipient left out weighing what it has now — and
 * the caller shows what came of it (`previewDraft`). Halves are exact; most
 * other splits land within a point. The nearest way of saying it is taken —
 * the one whose worst share is least far from the asking, searched over
 * every slope with each row moved ring by ring until no move brings it
 * nearer — and of the ways that read the same, the one with the fewest
 * rings. Rings are added when the shares need them and never taken away.
 */
export function fitShares(draft: SplitDraft, targets: Record<string, number>): SplitDraft {
  const rows = previewDraft(draft).rows;
  if (rows.length < 2) return draft;
  const weight = rows.map((r) => {
    const asked = Number(targets[r.id]);
    const w = Number.isFinite(asked) && asked > 0 ? asked : r.percentage;
    return w > 0 ? w : MIN_SHARE;
  });
  const total = weight.reduce((s, w) => s + w, 0);
  const want = weight.map((w) => w / total);
  const top = Math.max(...want);
  // Each way of saying it: how far its worst share lands from what was asked.
  type Fit = { rings: number[]; steepness: number; error: number; worst: number; deepest: number };
  const fits: Fit[] = [];
  const say = (rings: number[], steepness: number): Fit => {
    const decay = steepness / 100;
    const got = rings.map((ring) => Math.pow(decay, ring - 1));
    const sum = got.reduce((s, w) => s + w, 0);
    const off = got.map((w, i) => Math.abs(w / sum - want[i]));
    return { rings, steepness, error: off.reduce((s, v) => s + v, 0), worst: Math.max(...off), deepest: Math.max(...rings) };
  };
  if (want.every((w) => Math.abs(w - top) < 1e-9)) {
    fits.push(say(want.map(() => 1), draft.steepness));
  } else {
    for (let steepness = 1; steepness <= 99; steepness++) {
      const log = Math.log(steepness / 100);
      // Each row on the ring nearest its own share — then, since moving one
      // row moves everyone's share, one row a ring in or out for as long as
      // that brings the worst share nearer.
      let fit = say(
        want.map((w) => Math.max(1, Math.min(MAX_SPLIT_RINGS, Math.round(Math.log(w / top) / log) + 1))),
        steepness,
      );
      for (let pass = 0, nearer = true; nearer && pass < 4 * MAX_SPLIT_RINGS; pass++) {
        nearer = false;
        for (let i = 0; i < want.length; i++) {
          for (const step of [-1, 1]) {
            const ring = fit.rings[i] + step;
            if (ring < 1 || ring > MAX_SPLIT_RINGS) continue;
            const moved = say(
              fit.rings.map((r, k) => (k === i ? ring : r)),
              steepness,
            );
            if (moved.worst < fit.worst - 1e-12) {
              fit = moved;
              nearer = true;
            }
          }
        }
      }
      // The innermost ring in use is the first: the same shares, said with fewer rings.
      const inner = Math.min(...fit.rings);
      fits.push(inner > 1 ? say(fit.rings.map((r) => r - inner + 1), steepness) : fit);
    }
  }
  // The nearest: its worst share is the least far off. Whatever reads the
  // same as it is as good: of those, the fewest rings, then the nearest overall.
  const nearest = Math.min(...fits.map((f) => f.worst));
  const fit = fits
    .filter((f) => f.worst <= nearest + FIT_SAME)
    .reduce((a, z) => {
      if (a.deepest !== z.deepest) return a.deepest < z.deepest ? a : z;
      if (Math.abs(a.error - z.error) > 1e-9) return a.error < z.error ? a : z;
      return Math.abs(a.steepness - draft.steepness) <= Math.abs(z.steepness - draft.steepness) ? a : z;
    });
  const ringById = new Map(rows.map((r, i) => [r.id, fit.rings[i]]));
  return {
    ...draft,
    steepness: fit.steepness,
    nzones: Math.max(draft.nzones, fit.deepest),
    recipients: draft.recipients.map((r) => ({ ...r, ring: ringById.get(r.id) ?? r.ring })).sort(byName),
  };
}

/**
 * Set one recipient's share, in percent of everything the holon receives.
 * The others fill what is left in the proportions they have now — except
 * those in `held` (the shares a hand already set), which stay as they are:
 * whoever was not typed gives way first, down to the least a seat can have
 * (`MIN_SHARE`), and only typed shares that cannot all hold are scaled, the
 * one typed last being the one kept. `held` given as id → the percent typed
 * holds each at what was asked, not at where the last fit left it, so
 * shares typed one after the other land where typing them all at once
 * would. The result is the nearest split rings can say (`fitShares`).
 *
 * A share of nothing is no seat: 0 takes the recipient off, and the shares
 * typed before are fitted again among those who stay. A lone recipient
 * takes whatever is passed on: its share is the keep's to move.
 */
export function setShare(
  draft: SplitDraft,
  id: string,
  percent: number,
  held: readonly string[] | Readonly<Record<string, number>> = [],
): SplitDraft {
  const value = Number(percent);
  if (!Number.isFinite(value)) return draft;
  const asked: Readonly<Record<string, number>> = Array.isArray(held) ? {} : (held as Readonly<Record<string, number>>);
  const isHeld = (r: SplitPreviewRow) =>
    r.id !== id && (Array.isArray(held) ? held.includes(r.id) : Object.prototype.hasOwnProperty.call(asked, r.id));
  /** What a row weighs: the share typed for it, else the one it has. */
  const wantOf = (r: SplitPreviewRow) => {
    const typed = Number(asked[r.id]);
    return Number.isFinite(typed) && typed > 0 ? typed : r.percentage;
  };
  /** `amount` among `rows`: the held at what was asked while that fits, the others sharing the rest. */
  const fill = (rows: SplitPreviewRow[], amount: number): Record<string, number> => {
    const targets: Record<string, number> = {};
    const spread = (over: SplitPreviewRow[], sum: number) => {
      const weights = over.reduce((s, r) => s + wantOf(r), 0);
      for (const r of over) targets[r.id] = Math.max(MIN_SHARE, weights > 0 ? (sum * wantOf(r)) / weights : sum / over.length);
    };
    const fixed = rows.filter(isHeld);
    const free = rows.filter((r) => !isHeld(r));
    const fixedSum = fixed.reduce((s, r) => s + wantOf(r), 0);
    if (free.length && fixedSum <= amount + 1e-9) {
      for (const r of fixed) targets[r.id] = wantOf(r);
      spread(free, Math.max(amount - fixedSum, MIN_SHARE * free.length));
    } else {
      spread(rows, amount);
    }
    return targets;
  };

  if (value <= 0) {
    if (!draft.recipients.some((r) => r.id === id)) return draft;
    const next = removeRecipient(draft, id);
    const left = previewDraft(next).rows;
    return left.some(isHeld) ? fitShares(next, fill(left, 100 - next.keep)) : next;
  }
  const rows = previewDraft(draft).rows;
  const mine = rows.find((r) => r.id === id);
  const available = 100 - draft.keep;
  if (!mine || rows.length < 2 || available <= MIN_SHARE * rows.length) return draft;
  const others = rows.filter((r) => r.id !== id);
  const share = clamp(value, MIN_SHARE, available - MIN_SHARE * others.length);
  return fitShares(draft, { ...fill(others, available - share), [id]: share });
}

export interface ShareChange {
  /** The recipient; empty for the line about what stays. */
  id: string;
  name: string;
  kind: SplitRecipient['kind'] | 'keep';
  /** Percent of everything before; null when newly added. */
  from: number | null;
  /** Percent of everything after; null when removed. */
  to: number | null;
}

/**
 * What a change does to each share, in the order a person would read it
 * back: who joins, who leaves, whose share moves, then what stays. Shares
 * that do not move by a twentieth of a point are not a change.
 */
export function shareChanges(before: SplitDraft, after: SplitDraft): ShareChange[] {
  const was = previewDraft(before);
  const is = previewDraft(after);
  const moved = (a: number, z: number) => Math.abs(a - z) >= 0.05;
  const old = new Map(was.rows.map((r) => [r.id, r]));
  const now = new Map(is.rows.map((r) => [r.id, r]));
  const added: ShareChange[] = [];
  const changed: ShareChange[] = [];
  for (const r of is.rows) {
    const o = old.get(r.id);
    if (!o) added.push({ id: r.id, name: r.name, kind: r.kind, from: null, to: r.percentage });
    else if (moved(o.percentage, r.percentage)) changed.push({ id: r.id, name: r.name, kind: r.kind, from: o.percentage, to: r.percentage });
  }
  const removed: ShareChange[] = was.rows
    .filter((r) => !now.has(r.id))
    .map((r) => ({ id: r.id, name: r.name, kind: r.kind, from: r.percentage, to: null }));
  const out = [...added, ...removed, ...changed.sort((a, z) => (z.to ?? 0) - (a.to ?? 0) || a.name.localeCompare(z.name))];
  const stayed = was.keep + was.unplaced;
  const stays = is.keep + is.unplaced;
  if (moved(stayed, stays)) out.push({ id: '', name: '', kind: 'keep', from: stayed, to: stays });
  return out;
}

export type SplitChange =
  | { kind: 'keep' | 'steepness' | 'rings' | 'resourced'; from: number; to: number }
  | { kind: 'added'; id: string; name: string; ring: number }
  | { kind: 'removed'; id: string; name: string; ring: number }
  | { kind: 'moved'; id: string; name: string; from: number; to: number };

/** What changed between two drafts, in the order a person would read it back. */
export function draftChanges(before: SplitDraft, after: SplitDraft): SplitChange[] {
  const out: SplitChange[] = [];
  if (before.keep !== after.keep) out.push({ kind: 'keep', from: before.keep, to: after.keep });
  if (before.nzones !== after.nzones) out.push({ kind: 'rings', from: before.nzones, to: after.nzones });
  if (before.steepness !== after.steepness) out.push({ kind: 'steepness', from: before.steepness, to: after.steepness });
  if ((before.resourced ?? 0) !== (after.resourced ?? 0)) out.push({ kind: 'resourced', from: before.resourced ?? 0, to: after.resourced ?? 0 });
  const was = new Map(before.recipients.map((r) => [r.id, r]));
  const is = new Map(after.recipients.map((r) => [r.id, r]));
  for (const r of after.recipients) {
    const old = was.get(r.id);
    if (!old) out.push({ kind: 'added', id: r.id, name: r.name, ring: r.ring });
    else if (old.ring !== r.ring) out.push({ kind: 'moved', id: r.id, name: r.name, from: old.ring, to: r.ring });
  }
  for (const r of before.recipients) if (!is.has(r.id)) out.push({ kind: 'removed', id: r.id, name: r.name, ring: r.ring });
  return out;
}

export interface SplitSave {
  config: Partial<AllocationConfig>;
  /** The whole holon map: `saveAllocationConfig` replaces it. */
  zones: Record<string, number>;
  /** The whole people map. */
  people: Record<string, number>;
}

/**
 * The arguments for `saveAllocationConfig`. A locked draft leaves the keep
 * out, so the save cannot trip the lock over a number it never changed.
 */
export function draftToSave(draft: SplitDraft): SplitSave {
  const zones: Record<string, number> = {};
  const people: Record<string, number> = {};
  for (const r of draft.recipients) (r.kind === 'person' ? people : zones)[r.id] = r.ring;
  return {
    config: {
      ...(draft.locked ? {} : { interiorPercent: draft.keep }),
      steepness: draft.steepness,
      nzones: draft.nzones,
      resourced: draft.resourced ?? 0,
    },
    zones,
    people,
  };
}

/**
 * Who may be placed on a holon's rings besides its federated partners: the
 * people of its own `users` lens (Telegram ids), the keys seated in its
 * members log (a key-founded holon's people), and whoever its fund
 * approved — an approved application seats a Telegram id or a key. Names
 * come along where they are known; ids are kept once, in order.
 */
export function placeablePeople(input: {
  users?: ReadonlyArray<{ id?: unknown; name?: string }> | null;
  /** Keys seated in the holon's members log (hex). */
  members?: Iterable<string> | null;
  applications?: ReadonlyArray<{ party: string; status: string; name?: string }> | null;
}): { persons: string[]; names: Record<string, string> } {
  const persons: string[] = [];
  const names: Record<string, string> = {};
  const add = (id: string) => {
    if (!persons.includes(id)) persons.push(id);
  };
  for (const u of input.users ?? []) {
    const id = String(u?.id ?? '');
    if (!/^\d+$/.test(id)) continue;
    add(id);
    if (u.name) names[id] = u.name;
  }
  for (const key of input.members ?? []) {
    const id = String(key ?? '').toLowerCase();
    if (/^[0-9a-f]{64}$/.test(id)) add(id);
  }
  for (const a of input.applications ?? []) {
    if (a.name && !names[a.party]) names[a.party] = a.name;
    if (a.status === 'approved' && /^(\d+|[0-9a-f]{64})$/i.test(a.party)) add(a.party);
  }
  return { persons, names };
}
