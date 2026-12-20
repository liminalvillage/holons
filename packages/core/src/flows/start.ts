// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Starting a fund or a project from scratch, with the key a person signed in
 * with: mint the holon's id, found it (that key becomes its first admin —
 * `protocol/founding.ts`), name it, and give it a split to edit.
 *
 * Fund and project are not two kinds of record: a holon is drawn as a fund
 * when its split seats other holons and as a project otherwise
 * (`classifyParty`). So every new holon starts with the same split — it
 * keeps nothing and has three empty rings — and becomes what it seats.
 *
 * Seating, admins and every later split change go through the usual paths:
 * the split editor, `addHolonMember`, split proposals.
 *
 * It is also written into the global registry (`registerHolon`), so others
 * can find it by name before anyone has seated it.
 */

import { holonRole } from '../holosphere/authority.js';
import { HOLONS_REGISTRY_TABLE, registerHolon } from '../holosphere/registry.js';
import { foundHolon, newHolonId, type RandomBytes } from '../protocol/founding.js';
import type { AllocationConfig } from './allocation.js';
import { saveAllocationConfig } from './settings.js';

export const HOLON_NAME_MAX = 120;
export const HOLON_DESCRIPTION_MAX = 1000;

/** The split a new holon starts with: nothing kept, three rings to seat on. */
export const STARTER_SPLIT: AllocationConfig = {
  interiorPercent: 0,
  steepness: 50,
  nzones: 3,
  interiorMode: 'equation',
};

export interface StartHolonInput {
  name: string;
  description?: string;
  /** Injectable so specs can pin the id. */
  randomBytes?: RandomBytes;
}

export interface StartedHolon {
  holon: string;
  /** The key that founded it: its first admin. */
  anchor: string;
}

/** A name as it is stored: trimmed, on one line, and cut at a word when it runs past the limit. */
export function cleanHolonName(raw: unknown): string {
  const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (name.length <= HOLON_NAME_MAX) return name;
  const cut = name.slice(0, HOLON_NAME_MAX + 1);
  const at = cut.lastIndexOf(' ');
  return (at > 0 ? cut.slice(0, at) : name.slice(0, HOLON_NAME_MAX)).trim();
}

/** Found a new holon, named, with the starter split. */
export async function startHolon(holosphere: any, input: StartHolonInput): Promise<StartedHolon> {
  const name = cleanHolonName(input?.name);
  if (!name) throw new Error('A new holon needs a name');
  const description = String(input?.description ?? '').trim().slice(0, HOLON_DESCRIPTION_MAX);
  const holon = newHolonId(input.randomBytes);
  const founded = await foundHolon(holosphere, holon, { name, ...(description ? { description } : {}) });
  await saveAllocationConfig(holosphere, holon, STARTER_SPLIT);
  // Best effort: being findable must not cost the start.
  await registerHolon(holosphere, { id: holon, name, purpose: description, type: 'pot' });
  return { holon, anchor: founded.anchor };
}

/**
 * Rename a holon, or say anew what it is for. Its admins only: the name is
 * what everyone finds and reads it by. A field left out stays as it is; an
 * empty description clears it, an empty name is refused. The registry entry
 * follows (best effort), keeping when the holon was first registered.
 */
export async function renameHolon(
  holosphere: any,
  holonId: string,
  input: { name?: string; description?: string },
): Promise<{ name: string; description: string }> {
  const holon = String(holonId ?? '').trim();
  if (!holon) throw new Error('renameHolon: a holon id is required');
  // An open holon takes anyone's write, but nobody keeps it: only a seated admin names it.
  if ((await holonRole(holosphere, holon)) !== 'admin') throw new Error('Only an admin of the holon renames it');
  let existing: Record<string, unknown> = {};
  try {
    const raw = await holosphere.get(holon, 'settings', holon);
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) existing = raw as Record<string, unknown>;
  } catch {
    // Unreadable: an admin's write still names it.
  }
  const name = input.name === undefined ? cleanHolonName(existing.name) : cleanHolonName(input.name);
  if (!name) throw new Error('A holon needs a name');
  const description =
    input.description === undefined
      ? String(existing.description ?? '').trim()
      : String(input.description ?? '').trim().slice(0, HOLON_DESCRIPTION_MAX);
  const next: Record<string, unknown> = { ...existing, id: holon, name };
  if (description) next.description = description;
  else delete next.description;
  await holosphere.put(holon, 'settings', next);

  let entry: { created?: string; type?: string } | null = null;
  try {
    entry = await holosphere.getGlobal(HOLONS_REGISTRY_TABLE, holon);
  } catch {
    entry = null;
  }
  await registerHolon(holosphere, { id: holon, name, purpose: description, created: entry?.created, type: entry?.type ?? 'pot' });
  return { name, description };
}
