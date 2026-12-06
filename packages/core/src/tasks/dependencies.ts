// Dependency-graph helpers for tasks/quests. Pure and UI-agnostic.
//
// A task's `dependencies` array lists the ids of its predecessors (the tasks
// that must come first). For the graph to read as a sequence — and to render
// cleanly top→bottom on the canvas — it must stay a DAG (no cycles). These
// helpers let callers reject an edge before it closes a loop, and audit an
// existing set for any cycle.

import type { Quest } from './types.js';

/**
 * Build an `id → predecessor-ids` map from a list of quests, dropping
 * self-references and ids that aren't present in the set.
 */
function dependencyMap(quests: Quest[]): Map<string, string[]> {
  const ids = new Set(quests.map((q) => String(q.id)));
  const map = new Map<string, string[]>();
  for (const q of quests) {
    const id = String(q.id);
    const deps = ((q.dependencies as string[] | undefined) ?? [])
      .map(String)
      .filter((d) => d !== id && ids.has(d));
    map.set(id, deps);
  }
  return map;
}

/**
 * Is this quest settled — completed, cancelled, or deleted — so it neither
 * blocks its successors nor is actionable itself? Stopped (vetoed) quests are
 * NOT settled: the work never happened, so successors keep waiting.
 */
export function isQuestSettled(quest: Quest): boolean {
  const s = String(quest.status ?? '').toLowerCase();
  return (
    s === 'completed' ||
    s === 'cancelled' ||
    quest.completed === true ||
    quest._deleted === true
  );
}

/**
 * For every open quest, the ids of its predecessors that are still open — the
 * dependencies actually standing in its way. An empty array means the quest is
 * actionable *now*: self-standing, or every predecessor already settled.
 * Settled quests are omitted entirely, and dangling/self references never
 * block (`dependencyMap` drops them). Only direct predecessors are consulted:
 * a chain blocks each link on the one before it, not transitively.
 */
export function unmetDependencies(quests: Quest[]): Map<string, string[]> {
  const settled = new Set(
    quests.filter(isQuestSettled).map((q) => String(q.id)),
  );
  const map = dependencyMap(quests);
  const out = new Map<string, string[]>();
  for (const [id, deps] of map) {
    if (settled.has(id)) continue;
    out.set(
      id,
      deps.filter((d) => !settled.has(d)),
    );
  }
  return out;
}

/**
 * Would making `fromId` depend on `newDepId` introduce a cycle? True when they
 * are the same task, or when `newDepId` already (transitively) depends on
 * `fromId` — in which case adding the edge would close a loop.
 */
export function wouldCreateDependencyCycle(
  quests: Quest[],
  fromId: string,
  newDepId: string,
): boolean {
  if (fromId === newDepId) return true;
  const map = dependencyMap(quests);
  // Walk newDepId's predecessors; reaching fromId means the edge closes a loop.
  const stack = [newDepId];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === fromId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const p of map.get(cur) ?? []) stack.push(p);
  }
  return false;
}

/**
 * Find the first dependency cycle in a set of quests, returned as the ordered
 * ids that form the loop, or `null` if the graph is acyclic.
 */
export function findDependencyCycle(quests: Quest[]): string[] | null {
  const map = dependencyMap(quests);
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  for (const id of map.keys()) color.set(id, WHITE);
  const path: string[] = [];

  const visit = (id: string): string[] | null => {
    color.set(id, GRAY);
    path.push(id);
    for (const p of map.get(id) ?? []) {
      if (color.get(p) === GRAY) {
        // Back-edge: slice the loop out of the current path.
        return path.slice(path.indexOf(p));
      }
      if (color.get(p) === WHITE) {
        const found = visit(p);
        if (found) return found;
      }
    }
    color.set(id, BLACK);
    path.pop();
    return null;
  };

  for (const id of map.keys()) {
    if (color.get(id) === WHITE) {
      const found = visit(id);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Outcome of `moveDependency`: the quests to write, or why the move is
 * refused. `edits: []` means the graph already looks like that (the target is
 * the only quest waiting on the card) — nothing to write, nothing wrong.
 */
export type MoveDependencyResult =
  | { ok: true; edits: Quest[] }
  | { ok: false; reason: 'self' | 'unknown' | 'cycle' };

/**
 * Re-parent a branch: make `targetId` wait on `depId`, and stop every OTHER
 * quest waiting on it. The card keeps its own predecessors, so the whole
 * branch above it moves along. Pure — returns copies of the quests whose
 * `dependencies` change, the target FIRST (so a caller writing them one by
 * one has the card briefly shared rather than briefly loose) with `depId`
 * appended last (a moved branch lands beside the target's existing
 * dependencies, never between them), then the quests it leaves.
 *
 * Checking the cycle against the graph as it stands is sound: the edges the
 * move removes all lie on `depId`'s successor side, and the walk that would
 * find a loop only follows predecessors.
 */
export function moveDependency(
  quests: Quest[],
  depId: string,
  targetId: string,
): MoveDependencyResult {
  const dep = String(depId);
  const target = String(targetId);
  if (dep === target) return { ok: false, reason: 'self' };
  const ids = new Set(quests.map((q) => String(q.id)));
  if (!ids.has(dep) || !ids.has(target)) return { ok: false, reason: 'unknown' };
  if (wouldCreateDependencyCycle(quests, target, dep))
    return { ok: false, reason: 'cycle' };

  const depsOf = (q: Quest): string[] =>
    ((q.dependencies as string[] | undefined) ?? []).map(String);
  const edits: Quest[] = [];
  for (const q of quests) {
    if (String(q.id) === target) {
      const deps = depsOf(q);
      if (deps.includes(dep)) continue;
      edits.push({ ...q, dependencies: [...deps, dep] });
    }
  }
  for (const q of quests) {
    const id = String(q.id);
    if (id === target || id === dep) continue;
    const deps = depsOf(q);
    if (!deps.includes(dep)) continue;
    edits.push({ ...q, dependencies: deps.filter((d) => d !== dep) });
  }
  return { ok: true, edits };
}

/**
 * Outcome of `editDependency`. `changed: false` means the task already looks
 * like that (the dependency was already there / already absent).
 */
export type EditDependencyResult =
  | { ok: true; task: Quest; changed: boolean }
  | { ok: false; reason: 'self' | 'unknown' | 'cycle' };

/**
 * Add one predecessor to a task, or remove one — the Telegram card's
 * "dependencies" menu, without the re-parenting {@link moveDependency} does
 * (the dependency's other successors keep waiting on it). Adding refuses an
 * id that is not a quest in `quests`, the task itself, and an edge that would
 * close a loop; removing only needs the task. Pure: returns a copy.
 */
export function editDependency(
  quests: Quest[],
  taskId: string,
  depId: string,
  mode: 'add' | 'remove',
): EditDependencyResult {
  const target = String(taskId);
  const dep = String(depId);
  const task = quests.find((q) => String(q.id) === target);
  if (!task) return { ok: false, reason: 'unknown' };
  const deps = ((task.dependencies as string[] | undefined) ?? []).map(String);
  if (mode === 'remove') {
    if (!deps.includes(dep)) return { ok: true, task, changed: false };
    return { ok: true, task: { ...task, dependencies: deps.filter((d) => d !== dep) }, changed: true };
  }
  if (dep === target) return { ok: false, reason: 'self' };
  if (!quests.some((q) => String(q.id) === dep)) return { ok: false, reason: 'unknown' };
  if (deps.includes(dep)) return { ok: true, task, changed: false };
  if (wouldCreateDependencyCycle(quests, target, dep)) return { ok: false, reason: 'cycle' };
  return { ok: true, task: { ...task, dependencies: [...deps, dep] }, changed: true };
}

/**
 * The steps of a task: the quests it waits on, in its own `dependencies`
 * order, each resolved to the record in `quests`. Ids that lead nowhere (a
 * deleted or foreign quest) and self-references are skipped, so the list is
 * exactly what a card can show as its sub-tasks.
 */
export function stepsOf(parent: Quest, quests: Quest[]): Quest[] {
  const parentId = String(parent.id);
  const byId = new Map(quests.map((q) => [String(q.id), q] as const));
  const out: Quest[] = [];
  const seen = new Set<string>();
  for (const raw of (parent.dependencies as unknown[] | undefined) ?? []) {
    const id = String(raw);
    if (id === parentId || seen.has(id)) continue;
    const step = byId.get(id);
    if (!step || step._deleted === true) continue;
    seen.add(id);
    out.push(step);
  }
  return out;
}
