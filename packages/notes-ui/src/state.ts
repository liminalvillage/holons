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
import type { Draft, Received } from '@holons/core/negotiation';
import type { NoteCandidate } from '@holons/core/notes';

/** A record the person published from a note: where it came from, and the status last written there. */
export interface PublishedEntry {
  /** `<source>:<id>` of the note, as `origins`. */
  origin: string;
  title: string;
  /** Read out by a model, not declared: its status goes to the note's frontmatter list. */
  suggested?: boolean;
  /** The status last written into the note. */
  status?: string;
}

/** What the agent remembers of its conversations (all of it rebuildable from relays). */
export interface NegotiationState {
  /** Every negotiation message read or sent, both sides. */
  messages: Received[];
  /** Newest gift-wrap time seen (seconds), to resume listening from. */
  since: number;
  /** Agreement id → how settling it went on this side. */
  settlements: Record<string, { done: boolean; reason?: string; wrote?: { holon: string; id: string }; at: number }>;
  /** Suggested replies waiting for the person, one per thread, for the message they answer. */
  drafts: Array<{ thread: string; basedOn: string; draft: Draft }>;
}

export const freshNegotiation = (): NegotiationState => ({ messages: [], since: 0, settlements: {}, drafts: [] });

export interface BridgeState {
  salt: string;
  /** ms since epoch of the last full scan; 0 = never. */
  lastScan: number;
  /** Proposals waiting for the person. */
  pending: Changeset;
  /** Which note each pending proposal came from, as `<source>:<id>` (stays local). */
  origins: Record<string, string>;
  /** A model's suggestions per note, kept while the note's text is the same (so it is read once). */
  suggestions: Record<string, { hash: string; candidates: NoteCandidate[] }>;
  /** Record id → the note it came from, for status write-back. */
  published: Record<string, PublishedEntry>;
  /** Proposal ids the person turned down: never proposed again. */
  dismissed: string[];
  negotiation: NegotiationState;
}

export const freshState = (): BridgeState => ({
  salt: randomBytes(32).toString('hex'),
  lastScan: 0,
  pending: { changes: [] },
  origins: {},
  suggestions: {},
  published: {},
  dismissed: [],
  negotiation: freshNegotiation(),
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
    suggestions: raw.suggestions && typeof raw.suggestions === 'object' ? { ...raw.suggestions } : {},
    published: raw.published && typeof raw.published === 'object' ? { ...raw.published } : {},
    dismissed: Array.isArray(raw.dismissed) ? raw.dismissed.map(String) : [],
    negotiation: loadNegotiation(raw.negotiation),
  };
}

function loadNegotiation(raw: Partial<NegotiationState> | undefined): NegotiationState {
  const n = raw && typeof raw === 'object' ? raw : {};
  return {
    messages: Array.isArray(n.messages) ? n.messages : [],
    since: typeof n.since === 'number' ? n.since : 0,
    settlements: n.settlements && typeof n.settlements === 'object' ? { ...n.settlements } : {},
    drafts: Array.isArray(n.drafts) ? n.drafts : [],
  };
}

const writing = new Map<string, Promise<void>>();

/**
 * Written to a temporary file then renamed, so a crash never leaves half a
 * state; writes to one path queue, so the notes bridge and the negotiator
 * never race on the temporary file.
 */
export function saveState(path: string, state: BridgeState): Promise<void> {
  const write = async () => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    await rename(tmp, path);
  };
  const next = (writing.get(path) ?? Promise.resolve()).then(write, write);
  writing.set(path, next.catch(() => undefined));
  return next;
}
