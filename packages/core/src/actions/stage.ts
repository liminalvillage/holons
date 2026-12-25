// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A staged change: what an action WOULD do, computed without writing, so a
// person can look at it before it lands. Modelled on the task-completion
// plan/execute split next door — a serialisable description now, the write
// later (apply.ts), and never the stale preview itself: the change carries
// its operation, which is re-applied to the fresh record at apply time.
//
// A changeset accumulates the staged changes of a session and merges them
// deterministically: a second schedule for the same task replaces the first
// ("two… actually three"), an add and a remove of the same person cancel, an
// edit to a task that is itself still staged folds into its creation. The
// model just emits calls; the merge is not its decision.

import type { Quest, QuestParticipant } from '../tasks/types.js';
import {
  addParticipant,
  hasAppreciation,
  hasParticipant,
  removeAppreciation,
  removeParticipant,
} from '../tasks/participants.js';
import { applyTaskCompletion } from '../tasks/completion.js';
import { addHost, creditedMembers, hostsOf, isHost, removeHost } from '../tasks/hosts.js';
import { isEventQuest } from '../tasks/kind.js';
import { sourceRef } from '../holosphere/provenance.js';
import { toLocalDateField, toLocalTimeField } from '../datetime/index.js';
import { userName } from '../identity/index.js';
import { isOneOf, personDirectory, type PersonDirectoryHost, type PersonIds } from '../users/person.js';
const personLabel = (p: Parameters<typeof userName>[0]) => userName(p, { at: true });
import { findOverlappingBooking, returnableBooking } from '../library/bookings.js';
import type { BorrowActor, LibraryItem } from '../library/types.js';
import { itemTitle, type HolonLike, type ResolvedAction } from './resolve.js';

export type ChangeKind = 'create' | 'update' | 'participants' | 'hosts' | 'complete' | 'privacy' | 'loan';

export interface ParticipantOp {
  mode: 'add' | 'remove';
  user: QuestParticipant;
  /** Every id the person goes by in the card's holon, when more than their own. */
  ids?: readonly string[];
}

const idsOf = (o: ParticipantOp): PersonIds => o.ids ?? o.user.id ?? [];

export type PrivacyVerb = 'lock' | 'unlock' | 'share' | 'unshare';

export interface PrivacyOp {
  type: 'privacy';
  verb: PrivacyVerb;
  /** The holon shared with / unshared (share, unshare). */
  withHolon?: HolonLike;
}

/** Borrowing or returning a library item; the consumer's lending flow writes it. */
export interface LoanOp {
  type: 'loan';
  verb: 'borrow' | 'return';
  actor: BorrowActor;
  /** The stretch borrowed, as booking bounds (borrow). */
  start?: string;
  end?: string;
}

export type ChangeOp =
  | { type: 'create'; task: Quest }
  | { type: 'patch'; fields: Partial<Quest> }
  | { type: 'participants'; ops: ParticipantOp[] }
  | { type: 'hosts'; ops: ParticipantOp[] }
  | { type: 'complete'; completer: QuestParticipant }
  | PrivacyOp
  | LoanOp;

export interface FieldDiff {
  field: string;
  before: unknown;
  after: unknown;
}

export interface StagedChange {
  id: string;
  /** The action that produced it (`task_update`, …). */
  action: string;
  /** Where the write lands — the owner holon for a federated record. */
  holon: string;
  /** The record key in that holon. */
  key: string;
  /** The id the record has in the user's own list (differs for holograms). */
  localId: string;
  lens: string;
  kind: ChangeKind;
  title: string;
  op: ChangeOp;
  /** The record as it was when first staged (null for a creation). */
  before: Quest | null;
  /** The record as it would be after the change. */
  after: Quest;
  diff: FieldDiff[];
  warnings: string[];
}

export interface Changeset {
  changes: StagedChange[];
}

export const emptyChangeset = (): Changeset => ({ changes: [] });

let seq = 0;
const changeId = (): string => `chg-${Date.now().toString(36)}-${(seq++).toString(36)}`;

const participants = (q: Quest | null | undefined): QuestParticipant[] =>
  Array.isArray(q?.participants) ? q!.participants : [];

/** Join as every surface does: a doer is not also a thanker (`tasks/participants.ts`). */
function join(q: Quest, o: ParticipantOp): Quest {
  const next = addParticipant(q, o.user, idsOf(o));
  return hasAppreciation(next, idsOf(o)) ? removeAppreciation(next, idsOf(o)) : next;
}

/** The record an op yields from a base record. Shared by preview and apply. */
export function applyOp(base: Quest | null, op: ChangeOp): Quest {
  switch (op.type) {
    case 'create':
      return op.task;
    case 'patch':
      return { ...(base as Quest), ...op.fields };
    case 'participants': {
      let q = base as Quest;
      for (const o of op.ops) {
        q = o.mode === 'add' ? join(q, o) : removeParticipant(q, idsOf(o));
      }
      return q;
    }
    case 'hosts': {
      let q = base as Quest;
      for (const o of op.ops) {
        q = o.mode === 'add' ? addHost(q, o.user, idsOf(o)) : removeHost(q, idsOf(o));
      }
      return q;
    }
    case 'privacy':
    case 'loan':
      return { ...(base ?? { id: '' }) } as Quest;
    case 'complete': {
      const q = creditedForCompletion(base as Quest, op.completer);
      const r = applyTaskCompletion(q, String(op.completer.id ?? ''), { isAmbassador: true });
      return r.ok ? r.task : q;
    }
  }
}

/**
 * Who a completion credits: the hosts an event names, else the participants,
 * else — when nobody joined — the completer.
 */
export function creditedForCompletion(quest: Quest, completer: QuestParticipant): Quest {
  return hostsOf(quest).length || participants(quest).length ? quest : addParticipant(quest, completer);
}

function scheduleLabel(q: Quest | null | undefined): string {
  const when = q?.when;
  if (!when) return '';
  const d = toLocalDateField(when);
  const t = /T\d\d:/.test(String(when)) ? toLocalTimeField(when) : '';
  const ends = q?.ends;
  let end = '';
  if (ends) {
    const ed = toLocalDateField(ends);
    const et = /T\d\d:/.test(String(ends)) ? toLocalTimeField(ends) : '';
    end = ed === d ? et : `${ed}${et ? ' ' + et : ''}`;
  }
  return `${d}${t ? ' ' + t : ''}${end ? '–' + end : ''}`;
}

const names = (q: Quest | null): string[] => participants(q).map((p) => personLabel(p));
const hostNames = (q: Quest | null): string[] => hostsOf(q).map((p) => personLabel(p));

function diffOf(kind: ChangeKind, before: Quest | null, after: Quest): FieldDiff[] {
  const out: FieldDiff[] = [];
  if (kind === 'create') {
    out.push({ field: 'title', before: null, after: after.title });
    if (after.description) out.push({ field: 'description', before: null, after: after.description });
    if (after.category) out.push({ field: 'category', before: null, after: after.category });
    if (after.picture) out.push({ field: 'picture', before: null, after: after.picture });
    if (after.when) out.push({ field: 'schedule', before: null, after: scheduleLabel(after) });
    const people = names(after);
    if (people.length) out.push({ field: 'participants', before: [], after: people });
    const hosts = hostNames(after);
    if (hosts.length) out.push({ field: 'hosts', before: [], after: hosts });
    return out;
  }
  const b = before as Quest;
  for (const f of ['title', 'description', 'category', 'picture'] as const) {
    if ((b[f] ?? '') !== (after[f] ?? '')) out.push({ field: f, before: b[f] ?? '', after: after[f] ?? '' });
  }
  const sb = scheduleLabel(b);
  const sa = scheduleLabel(after);
  if (sb !== sa) out.push({ field: 'schedule', before: sb, after: sa });
  const pb = names(b);
  const pa = names(after);
  if (pb.join('|') !== pa.join('|')) out.push({ field: 'participants', before: pb, after: pa });
  const hb = hostNames(b);
  const ha = hostNames(after);
  if (hb.join('|') !== ha.join('|')) out.push({ field: 'hosts', before: hb, after: ha });
  if ((b.status ?? '') !== (after.status ?? '')) out.push({ field: 'status', before: b.status ?? '', after: after.status ?? '' });
  return out;
}

/** The record fields an op reads or writes — what a drift check compares. */
export function touchedFields(op: ChangeOp): string[] {
  switch (op.type) {
    case 'create':
      return [];
    case 'patch':
      return Object.keys(op.fields);
    case 'participants':
      return ['participants'];
    case 'hosts':
      return ['hosts'];
    case 'complete':
      return ['status', 'participants'];
    case 'privacy':
      return [];
    case 'loan':
      return ['bookings'];
  }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Whether the live record moved, in the fields this change touches, since
 * the change was previewed. Other fields may differ freely — the preview is
 * built on the projected record, and unrelated edits are re-applied over.
 */
export function hasDrifted(change: StagedChange, live: Quest | null | undefined): boolean {
  if (!change.before || !live) return false;
  return touchedFields(change.op).some((f) => !same(change.before![f], live[f]));
}

/** Recompute preview fields from `before` + `op`. */
function withPreview(c: StagedChange): StagedChange {
  const after = applyOp(c.before, c.op);
  const diff =
    c.op.type === 'loan'
      ? c.op.verb === 'borrow'
        ? [{ field: 'loan', before: '', after: loanLabel(c.op) }]
        : []
      : diffOf(c.kind, c.before, after);
  return { ...c, after, title: after.title ?? c.title, diff };
}

const loanLabel = (op: LoanOp): string =>
  [op.start, op.end].map((b) => (b ?? '').replace('T', ' ')).filter(Boolean).join('–');

/**
 * Why a request changes nothing. A code, so a surface can say it in the
 * reader's language; `error` is the same thing in English, for a model.
 */
export type RefusalCode =
  | 'no_change'
  | 'already_in'
  | 'not_in'
  | 'not_event'
  | 'already_host'
  | 'not_host'
  | 'completed'
  | 'stopped'
  | 'item_out'
  | 'item_not_yours';

export interface Refusal {
  error: string;
  code: RefusalCode;
  /** The record it is about. */
  title: string;
  /** The person it is about. */
  who?: string;
}

export type StageOutcome = { change: StagedChange } | Refusal;

/** Where the record an action changes lives: its owner, for a federated one. */
function targetOf(quest: Quest, holon: string): { holon: string; key: string } {
  const localId = String(quest.id ?? '');
  const ref = sourceRef(quest, localId);
  return { holon: ref?.holon ?? holon, key: ref?.key ?? localId };
}

/**
 * {@link stageAction} on a live holon, which is what a surface calls: a card
 * may list the person the action names by another id of theirs, so the identity
 * directory of the card's holon is asked first.
 */
export async function stageOnHolon(
  host: PersonDirectoryHost,
  resolved: ResolvedAction,
  warnings: string[] = [],
): Promise<StageOutcome> {
  if (!('user' in resolved) || resolved.user.id == null) return stageAction(resolved, warnings);
  const { holon } = targetOf(resolved.quest, resolved.holon);
  return stageAction(resolved, warnings, await personDirectory(host).idsOf(holon, resolved.user.id));
}

/**
 * Stage a resolved action against the record as the user currently sees it
 * (already projected through earlier staged changes). `ids` are all the ids
 * the person it names goes by; left out, they are known by the one given.
 */
export function stageAction(resolved: ResolvedAction, warnings: string[] = [], ids?: readonly string[]): StageOutcome {
  const base = {
    id: changeId(),
    lens: 'quests',
    warnings: [...warnings],
    diff: [] as FieldDiff[],
  };
  if (resolved.name === 'task_create') {
    const key = String(resolved.task.id ?? '');
    return {
      change: withPreview({
        ...base,
        action: resolved.name,
        holon: resolved.holon,
        key,
        localId: key,
        kind: 'create',
        title: resolved.task.title,
        op: { type: 'create', task: resolved.task },
        before: null,
        after: resolved.task,
      }),
    };
  }

  if (resolved.name === 'library_borrow' || resolved.name === 'library_return') return stageLoan(resolved, base);

  const quest = resolved.quest;
  const localId = String(quest.id ?? '');
  const { holon, key } = targetOf(quest, resolved.holon);
  const refuse = (code: RefusalCode, error: string, person?: QuestParticipant): Refusal => ({
    code,
    error,
    title: quest.title,
    ...(person ? { who: personLabel(person) } : {}),
  });
  // Kept on the change: it is applied later, to a record read anew.
  const also = ids && ids.length > 1 ? { ids } : {};
  const common = { ...base, holon, key, localId, title: quest.title, before: quest, after: quest };

  switch (resolved.name) {
    case 'task_update': {
      const change = withPreview({
        ...common,
        action: resolved.name,
        kind: 'update',
        op: { type: 'patch', fields: resolved.patch },
      });
      if (change.diff.length === 0) {
        return refuse('no_change', `"${quest.title}" is already like that — nothing to change.`);
      }
      return { change };
    }
    case 'task_add_participant':
    case 'task_remove_participant':
    case 'task_toggle_participant': {
      const has = hasParticipant(quest, ids ?? resolved.user.id ?? []);
      const mode: ParticipantOp['mode'] =
        resolved.name === 'task_add_participant'
          ? 'add'
          : resolved.name === 'task_remove_participant'
            ? 'remove'
            : has
              ? 'remove'
              : 'add';
      if (mode === 'add' && has) {
        return refuse('already_in', `${personLabel(resolved.user)} already takes part in "${quest.title}".`, resolved.user);
      }
      if (mode === 'remove' && !has) {
        return refuse('not_in', `${personLabel(resolved.user)} is not on "${quest.title}".`, resolved.user);
      }
      return {
        change: withPreview({
          ...common,
          action: resolved.name,
          kind: 'participants',
          op: { type: 'participants', ops: [{ mode, user: resolved.user, ...also }] },
        }),
      };
    }
    case 'task_add_host':
    case 'task_remove_host': {
      if (!isEventQuest(quest)) {
        return refuse('not_event', `"${quest.title}" is not a calendar event — only events have hosts.`);
      }
      const has = isHost(quest, ids ?? resolved.user.id ?? []);
      const mode: ParticipantOp['mode'] = resolved.name === 'task_add_host' ? 'add' : 'remove';
      if (mode === 'add' && has) {
        return refuse('already_host', `${personLabel(resolved.user)} already hosts "${quest.title}".`, resolved.user);
      }
      if (mode === 'remove' && !has) {
        return refuse('not_host', `${personLabel(resolved.user)} does not host "${quest.title}".`, resolved.user);
      }
      return {
        change: withPreview({
          ...common,
          action: resolved.name,
          kind: 'hosts',
          op: { type: 'hosts', ops: [{ mode, user: resolved.user, ...also }] },
        }),
      };
    }
    case 'task_lock':
    case 'task_unlock':
    case 'task_share':
    case 'task_unshare': {
      const verb: PrivacyVerb =
        resolved.name === 'task_lock' ? 'lock' : resolved.name === 'task_unlock' ? 'unlock' : resolved.name === 'task_share' ? 'share' : 'unshare';
      const op: PrivacyOp = { type: 'privacy', verb, ...('withHolon' in resolved ? { withHolon: resolved.withHolon } : {}) };
      return { change: withPreview({ ...common, action: resolved.name, kind: 'privacy', op }) };
    }
    case 'task_complete': {
      if (quest.status === 'completed') return refuse('completed', `"${quest.title}" is already completed.`);
      if (quest.status === 'stopped') return refuse('stopped', `"${quest.title}" was stopped and cannot be completed.`);
      return {
        change: withPreview({
          ...common,
          action: resolved.name,
          kind: 'complete',
          op: { type: 'complete', completer: resolved.completer },
        }),
      };
    }
  }
}

/** A loan is checked against the bookings the user sees; the write checks again. */
function stageLoan(
  resolved: Extract<ResolvedAction, { name: 'library_borrow' | 'library_return' }>,
  base: Pick<StagedChange, 'id' | 'warnings' | 'diff'>,
): StageOutcome {
  const { item, actor } = resolved;
  const title = itemTitle(item);
  // An item is not a quest: the preview only needs its name and its bookings.
  const record = { ...item, title } as unknown as Quest;
  const op: LoanOp =
    resolved.name === 'library_borrow'
      ? { type: 'loan', verb: 'borrow', actor, start: resolved.start, end: resolved.end }
      : { type: 'loan', verb: 'return', actor };
  if (op.verb === 'borrow' && findOverlappingBooking(item, op.start!, op.end!)) {
    return { code: 'item_out', title, error: `"${title}" is already booked in that time.` };
  }
  if (op.verb === 'return' && !returnableBooking(item, actor)) {
    return { code: 'item_not_yours', title, error: `"${title}" is not out with the speaker.` };
  }
  return {
    change: withPreview({
      ...base,
      ...targetOf(record, resolved.holon),
      lens: 'library',
      action: resolved.name,
      localId: String(item.id),
      kind: 'loan',
      title,
      op,
      before: record,
      after: record,
    }),
  };
}

// ── Changeset ───────────────────────────────────────────────────────────────

const sameTarget = (a: StagedChange, b: StagedChange): boolean =>
  a.holon === b.holon && a.lens === b.lens && a.key === b.key;

function mergeParticipantOps(existing: ParticipantOp[], incoming: ParticipantOp[]): ParticipantOp[] {
  const ops = [...existing];
  for (const o of incoming) {
    const idx = ops.findIndex((e) => isOneOf(e.user.id, idsOf(o)));
    if (idx < 0) {
      ops.push(o);
    } else if (ops[idx].mode === o.mode) {
      /* idempotent */
    } else {
      ops.splice(idx, 1); // add + remove cancel out
    }
  }
  return ops;
}

/**
 * Merge a newly staged change into the set. Returns the new set; the change
 * may have been folded into an earlier one or cancelled out entirely.
 */
export function mergeChange(set: Changeset, change: StagedChange): Changeset {
  const changes = [...set.changes];

  // An edit to a task that is itself still staged folds into its creation. A
  // completion or a lock is not part of the record, so it stays its own change.
  const creation = changes.findIndex((c) => c.kind === 'create' && sameTarget(c, change));
  if (creation >= 0 && change.kind !== 'complete' && change.kind !== 'privacy') {
    const c = changes[creation];
    const task = applyOp((c.op as { task: Quest }).task, change.op);
    changes[creation] = withPreview({
      ...c,
      op: { type: 'create', task },
      warnings: [...c.warnings, ...change.warnings],
    });
    return { changes };
  }

  if (change.kind === 'privacy') {
    // "Share with Forno" twice is one change; lock then unlock cancel out.
    const op = change.op as PrivacyOp;
    const same = (c: StagedChange) => c.kind === 'privacy' && sameTarget(c, change);
    const opposite: Record<PrivacyVerb, PrivacyVerb> = { lock: 'unlock', unlock: 'lock', share: 'unshare', unshare: 'share' };
    const twin = changes.findIndex((c) => {
      if (!same(c)) return false;
      const o = c.op as PrivacyOp;
      return (o.verb === op.verb || o.verb === opposite[op.verb]) && (o.withHolon?.id ?? '') === (op.withHolon?.id ?? '');
    });
    if (twin < 0) return { changes: [...changes, change] };
    const prev = changes[twin];
    if ((prev.op as PrivacyOp).verb === op.verb) {
      changes[twin] = { ...change, before: prev.before, warnings: [...prev.warnings, ...change.warnings] };
    } else {
      changes.splice(twin, 1);
    }
    return { changes };
  }

  const idx = changes.findIndex((c) => c.kind === change.kind && sameTarget(c, change));
  if (idx < 0) return { changes: [...changes, change] };
  const prev = changes[idx];
  const warnings = [...prev.warnings, ...change.warnings];
  switch (change.kind) {
    case 'update': {
      const fields = {
        ...(prev.op as { fields: Partial<Quest> }).fields,
        ...(change.op as { fields: Partial<Quest> }).fields,
      };
      changes[idx] = withPreview({ ...prev, op: { type: 'patch', fields }, warnings });
      return { changes };
    }
    case 'participants':
    case 'hosts': {
      const ops = mergeParticipantOps(
        (prev.op as { ops: ParticipantOp[] }).ops,
        (change.op as { ops: ParticipantOp[] }).ops,
      );
      if (ops.length === 0) {
        changes.splice(idx, 1);
        return { changes };
      }
      changes[idx] = withPreview({ ...prev, op: { type: change.kind, ops } as ChangeOp, warnings });
      return { changes };
    }
    default:
      changes[idx] = { ...change, before: prev.before, warnings };
      changes[idx] = withPreview(changes[idx]);
      return { changes };
  }
}

export function removeChange(set: Changeset, id: string): Changeset {
  return { changes: set.changes.filter((c) => c.id !== id) };
}

/**
 * The person corrects a proposal by hand: the fields given replace the staged
 * ones (a task's on a creation or an edit, `start`/`end` on a loan). An edit
 * that ends up changing nothing leaves the set. People are changed by staging
 * an add or a remove, which merges on its own.
 */
export function amendChange(
  set: Changeset,
  id: string,
  fields: Partial<Quest> & Pick<LoanOp, 'start' | 'end'>,
): Changeset {
  const changes = set.changes.flatMap((c) => {
    if (c.id !== id) return [c];
    let op: ChangeOp;
    switch (c.op.type) {
      case 'create':
        op = { type: 'create', task: { ...c.op.task, ...fields } };
        break;
      case 'patch':
        op = { type: 'patch', fields: { ...c.op.fields, ...fields } };
        break;
      case 'loan':
        op = { ...c.op, start: fields.start ?? c.op.start, end: fields.end ?? c.op.end };
        break;
      default:
        return [c];
    }
    const next = withPreview({ ...c, op });
    return next.kind === 'update' && next.diff.length === 0 ? [] : [next];
  });
  return { changes };
}

/**
 * The tasks as they would look with the set applied — what the next action
 * resolves against, so "create X, then add Marco to it" composes.
 */
export function projectQuests(quests: Quest[], set: Changeset): Quest[] {
  let out = [...quests];
  for (const c of set.changes) {
    const i = out.findIndex((q) => String(q.id ?? '') === c.localId);
    if (i < 0) {
      if (c.kind === 'create') out.push(c.after);
      continue;
    }
    // Re-apply onto the projected record so several changes to one task stack.
    out[i] = applyOp(out[i], c.op);
  }
  return out;
}

/** One human line per change, for the tool result and the spoken summary. */
export function describeChange(c: StagedChange): string {
  const t = `"${c.title}"`;
  switch (c.kind) {
    case 'create': {
      const when = scheduleLabel(c.after);
      const people = names(c.after);
      const hosts = hostNames(c.after);
      return (
        `Create task ${t}` +
        (when ? ` on ${when}` : '') +
        (people.length ? ` with ${people.join(', ')}` : '') +
        (hosts.length ? ` hosted by ${hosts.join(', ')}` : '')
      );
    }
    case 'update':
      return (
        `Change ${t}: ` +
        c.diff
          .map((d) =>
            d.field === 'schedule'
              ? `schedule ${d.before || 'unscheduled'} → ${d.after || 'unscheduled'}`
              : `${d.field} "${String(d.before ?? '')}" → "${String(d.after ?? '')}"`,
          )
          .join('; ')
      );
    case 'participants': {
      const ops = (c.op as { ops: ParticipantOp[] }).ops;
      const adds = ops.filter((o) => o.mode === 'add').map((o) => personLabel(o.user));
      const removes = ops.filter((o) => o.mode === 'remove').map((o) => personLabel(o.user));
      return [
        adds.length ? `Add ${adds.join(', ')} to ${t}` : '',
        removes.length ? `Remove ${removes.join(', ')} from ${t}` : '',
      ]
        .filter(Boolean)
        .join('; ');
    }
    case 'hosts': {
      const ops = (c.op as { ops: ParticipantOp[] }).ops;
      const adds = ops.filter((o) => o.mode === 'add').map((o) => personLabel(o.user));
      const removes = ops.filter((o) => o.mode === 'remove').map((o) => personLabel(o.user));
      return [
        adds.length ? `${adds.join(', ')} ${adds.length > 1 ? 'host' : 'hosts'} ${t}` : '',
        removes.length ? `${removes.join(', ')} no longer ${removes.length > 1 ? 'host' : 'hosts'} ${t}` : '',
      ]
        .filter(Boolean)
        .join('; ');
    }
    case 'complete':
      return `Complete ${t} (credits ${(c.after ? creditedMembers(c.after) : []).map((p) => personLabel(p)).join(', ') || 'nobody'})`;
    case 'loan': {
      const op = c.op as LoanOp;
      return op.verb === 'borrow' ? `Borrow ${t} ${loanLabel(op)}` : `Return ${t}`;
    }
    case 'privacy': {
      const op = c.op as PrivacyOp;
      const who = op.withHolon ? op.withHolon.name ?? op.withHolon.id : '';
      switch (op.verb) {
        case 'lock':
          return `Lock ${t} (only this holon and the holons it is shared with can read it)`;
        case 'unlock':
          return `Unlock ${t} (anyone can read it)`;
        case 'share':
          return `Share ${t} with ${who}`;
        case 'unshare':
          return `Stop sharing ${t} with ${who}`;
      }
    }
  }
}

export function describeChangeset(set: Changeset): string {
  return set.changes.map((c, i) => `${i + 1}. ${describeChange(c)}`).join('\n');
}
