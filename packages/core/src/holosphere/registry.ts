// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
/**
 * Global holon registry — the maintained index of every holon.
 *
 * The relay has no "enumerate all holons" operation: a fresh peer can
 * only see the nodes it happens to have synced. So the global view relies on
 * a single enumerable table (`holons_registry`) that every holon writes
 * itself into at creation time. `registerHolon` is that write.
 *
 * Two properties matter:
 *   1. **Idempotent** — keyed by holon id (`writeGlobal` derives the key from
 *      `entry.id`), so re-registering an existing holon just refreshes its
 *      record rather than duplicating it.
 *   2. **Best-effort** — it never throws. Registration is a side-channel for
 *      discoverability; a registry hiccup must not block holon creation.
 *
 * Both `apps/web` and `packages/telegram-ui` call this so every surface seeds
 * the registry with the same record shape.
 */

import type { HoloSphere } from 'holosphere';
import { normalizePubkey } from '../users/keys.js';

/** Global table holding the holon index. */
export const HOLONS_REGISTRY_TABLE = 'holons_registry';

/** The canonical record stored per holon in {@link HOLONS_REGISTRY_TABLE}. */
export interface HolonRegistryEntry {
  /** Holon id — also the table key. */
  id: string;
  name: string;
  purpose: string;
  /** Canonical creation timestamp (ISO string). */
  created: string;
  /** Loose classifier, e.g. `'personal'` | `'community'`. */
  type: string;
}

/** Loosely-typed input accepted by {@link registerHolon}. */
export interface RegisterHolonInput {
  id: string | number;
  name?: string | null;
  purpose?: string | null;
  /** ISO string or ms-epoch number; coerced to canonical ISO. */
  created?: string | number | null;
  type?: string | null;
}

/** Coerce a legacy `createdAt` (ms epoch) or ISO `created` to canonical ISO. */
function toCreatedIso(created?: string | number | null): string {
  if (typeof created === 'string' && created) return created;
  if (typeof created === 'number' && Number.isFinite(created)) {
    return new Date(created).toISOString();
  }
  return new Date().toISOString();
}

/**
 * Normalise raw input into a {@link HolonRegistryEntry}, or `null` when the
 * id is missing/blank (nothing useful can be written without a key).
 */
export function buildRegistryEntry(input: RegisterHolonInput): HolonRegistryEntry | null {
  const id = input.id == null ? '' : String(input.id).trim();
  if (!id) return null;

  const name = (input.name ?? '').toString().trim() || `Holon ${id}`;

  return {
    id,
    name,
    purpose: (input.purpose ?? '').toString(),
    created: toCreatedIso(input.created),
    type: (input.type ?? 'community').toString(),
  };
}

/**
 * Write a holon's record into the global registry. Returns `true` on success,
 * `false` if the input had no usable id or the write failed (never throws).
 */
export async function registerHolon(
  holosphere: Pick<HoloSphere, 'writeGlobal'>,
  input: RegisterHolonInput,
): Promise<boolean> {
  const entry = buildRegistryEntry(input);
  if (!entry) return false;

  try {
    await holosphere.writeGlobal(HOLONS_REGISTRY_TABLE, entry);
    return true;
  } catch (err) {
    console.warn(
      '[registerHolon] failed to write registry entry for',
      entry.id,
      '—',
      (err as Error)?.message ?? err,
    );
    return false;
  }
}

/** A registry hit, as a picker shows it. */
export interface HolonSearchHit {
  id: string;
  name: string;
  type: string;
  /** What the holon says it is for, when it says. */
  purpose?: string;
  /** The key that signed its registry entry — who started it — when the store knows. */
  by?: string;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

/**
 * Pure search over registry entries: an exact id (or an npub, which is a
 * personal holon's id) wins outright; otherwise a case-insensitive substring
 * match on the name, then on the id. Deduplicated by id, name order.
 */
export function searchRegistry(entries: readonly unknown[], query: string, limit = 20): HolonSearchHit[] {
  const q = String(query ?? '').trim();
  if (!q) return [];
  const exactId = normalizePubkey(q) ?? q;
  const seen = new Set<string>();
  const hits: HolonSearchHit[] = [];
  const push = (e: HolonRegistryEntry) => {
    if (seen.has(e.id)) return;
    seen.add(e.id);
    hits.push({ id: e.id, name: e.name, type: e.type, ...(e.purpose.trim() ? { purpose: e.purpose.trim() } : {}) });
  };
  const rows = entries
    .map((e) => buildRegistryEntry((e ?? {}) as RegisterHolonInput))
    .filter((e): e is HolonRegistryEntry => !!e);
  for (const e of rows) if (e.id === exactId) push(e);
  const needle = q.toLowerCase();
  const byName = rows.filter((e) => e.name.toLowerCase().includes(needle)).sort((a, b) => a.name.localeCompare(b.name));
  for (const e of byName) push(e);
  for (const e of rows) if (str(e.id).toLowerCase().includes(needle)) push(e);
  // An id typed in full that the registry does not know yet is still a holon
  // someone can share with: a personal holon (npub or hex) or a group id.
  const looksLikeId = /^(-?\d{4,}|[0-9a-f]{64}|(holon|hub)_[a-z0-9]{12,32})$/i.test(exactId);
  if (!seen.has(exactId) && looksLikeId) {
    hits.unshift({ id: exactId, name: exactId, type: /^[0-9a-f]{64}$/i.test(exactId) ? 'personal' : 'community' });
  }
  return hits.slice(0, limit);
}

/** What the registry reads need of holosphere: the table, and — when there is a store — who signed each entry. */
export interface RegistryReadHost extends Pick<HoloSphere, 'getAllGlobal'> {
  store?: { list?(holon: string | null, lens: string): Array<{ item?: unknown; pubkey?: string | null }> };
}

async function readRegistry(holosphere: RegistryReadHost): Promise<unknown[]> {
  try {
    const raw = await holosphere.getAllGlobal(HOLONS_REGISTRY_TABLE);
    return Array.isArray(raw) ? raw : Object.values(raw ?? {});
  } catch {
    return [];
  }
}

/**
 * Search the global registry by name or id (never a key field: an npub is a
 * personal holon's id). A hit says who started it (`by`) when the store
 * knows who signed its entry: two holons of one name are told apart by that.
 */
export async function searchHolons(
  holosphere: RegistryReadHost,
  query: string,
  limit = 20,
): Promise<HolonSearchHit[]> {
  const hits = searchRegistry(await readRegistry(holosphere), query, limit);
  if (!hits.length) return hits;
  const signer = new Map<string, string>();
  try {
    for (const rec of holosphere.store?.list?.(null, HOLONS_REGISTRY_TABLE) ?? []) {
      const id = String((rec?.item as { id?: unknown } | null)?.id ?? '').trim();
      const key = String(rec?.pubkey ?? '').toLowerCase();
      if (id && key) signer.set(id, key);
    }
  } catch {
    // No store to ask: the hits stand without their signer.
  }
  return hits.map((h) => (signer.has(h.id) ? { ...h, by: signer.get(h.id)! } : h));
}

/**
 * The names the registry holds for these holon ids: what to call a holon
 * no map reaches yet — one a proposal would seat, one just started. An id
 * the registry does not know, or knows only by its derived name, is left
 * out. Quiet: none when the registry cannot be read.
 */
export async function registeredNames(holosphere: RegistryReadHost, ids: Iterable<string>): Promise<Record<string, string>> {
  const wanted = new Set([...ids].map((id) => String(id ?? '').trim()).filter(Boolean));
  const out: Record<string, string> = {};
  if (!wanted.size) return out;
  for (const raw of await readRegistry(holosphere)) {
    const doc = (raw ?? {}) as RegisterHolonInput;
    const id = doc.id == null ? '' : String(doc.id).trim();
    const name = (doc.name ?? '').toString().trim();
    if (wanted.has(id) && name) out[id] = name;
  }
  return out;
}

/** What `holonsRegisteredBy` needs of holosphere: the table, and who signed each entry. */
export type RegistryAuthorHost = RegistryReadHost;

/**
 * The holons whose registry entry `pubkey` signed: the ones that key started
 * (`startHolon` registers what it founds), found again on any device the key
 * signs in on, oldest first. Whether the key still steers one is the holon's
 * own word — ask it (`holonRole`). Quiet: none when the registry cannot be read.
 */
export async function holonsRegisteredBy(holosphere: RegistryAuthorHost, pubkey: string | null | undefined): Promise<HolonRegistryEntry[]> {
  const key = String(pubkey ?? '').trim().toLowerCase();
  if (!key) return [];
  try {
    // The read is what pulls the table from the relays; the store says who signed what.
    await holosphere.getAllGlobal(HOLONS_REGISTRY_TABLE);
  } catch {
    return [];
  }
  const out: HolonRegistryEntry[] = [];
  for (const rec of holosphere.store?.list?.(null, HOLONS_REGISTRY_TABLE) ?? []) {
    if (String(rec?.pubkey ?? '').toLowerCase() !== key) continue;
    const entry = buildRegistryEntry((rec.item ?? {}) as RegisterHolonInput);
    if (entry) out.push(entry);
  }
  // Oldest first: the first pot a person started is where their map begins.
  return out.sort((a, b) => a.created.localeCompare(b.created) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
