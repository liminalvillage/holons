// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the bridge remembers between runs: its salt (the secret that keeps
// published note refs unguessable), when it last scanned, what waits for
// review, and what the person turned down. Kept OUTSIDE the vault, so a
// synced or shared vault never carries the salt along.

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Changeset } from '@holons/core/actions';

export interface BridgeState {
  salt: string;
  /** ms since epoch of the last full scan; 0 = never. */
  lastScan: number;
  /** Proposals waiting for the person. */
  pending: Changeset;
  /** Which note each pending proposal came from (vault-relative path; stays local). */
  origins: Record<string, string>;
  /** Proposal ids the person turned down: never proposed again. */
  dismissed: string[];
}

export const freshState = (): BridgeState => ({
  salt: randomBytes(32).toString('hex'),
  lastScan: 0,
  pending: { changes: [] },
  origins: {},
  dismissed: [],
});

/** The default state file for a vault: one per vault path, under the home folder. */
export function defaultStatePath(vault: string, home = homedir()): string {
  const id = createHash('sha256').update(resolve(vault)).digest('hex').slice(0, 16);
  return join(home, '.holons-notes', id, 'state.json');
}

export async function loadState(path: string): Promise<BridgeState> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return freshState();
    throw err;
  }
  const raw = JSON.parse(text) as Partial<BridgeState>;
  if (typeof raw.salt !== 'string' || raw.salt.length < 32) {
    // Never mint a new salt over an old state: every published ref would change.
    throw new Error(`${path}: the state has no salt; refusing to start`);
  }
  return {
    salt: raw.salt,
    lastScan: typeof raw.lastScan === 'number' ? raw.lastScan : 0,
    pending: raw.pending && Array.isArray(raw.pending.changes) ? raw.pending : { changes: [] },
    origins: raw.origins && typeof raw.origins === 'object' ? { ...raw.origins } : {},
    dismissed: Array.isArray(raw.dismissed) ? raw.dismissed.map(String) : [],
  };
}

/** Written to a temporary file then renamed, so a crash never leaves half a state. */
export async function saveState(path: string, state: BridgeState): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  await rename(tmp, path);
}
