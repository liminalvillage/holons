// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Who signs an entry of a signed log (claims, gives, votes, verdicts). A
// host that acts for many people (a chat bot) holds one key of its own and
// can sign as each member it acts for (`ToolDeps.getActorSigner`). The
// protocol counts a signature per key: a claim the member signs waits for an
// attester like anyone's, and two admins attesting are two attestations —
// signed by the host's key they would all be ONE signer, and that key is an
// ambassador whose signature attests its own entries. So an entry is signed
// by the member whenever the host can; the host's own key signs only what is
// its own word (a record made for someone else, marked `onBehalfOf`).

import { logTemplate } from '@holons/core/protocol';
import { signWith, type AnySigner } from '@holons/core/holosphere';
import type { ToolDeps } from './index.js';

interface Appendable {
  item: object;
  refs?: object;
}

interface LogHost {
  currentPubkey?: string | null;
  appname?: string;
  append(holon: string, lens: string, item: unknown, opts: { refs?: unknown }): Promise<LoggedEvent>;
  appendSigned(event: unknown): Promise<unknown>;
}

export interface LoggedEvent {
  id: string;
  pubkey: string;
  created_at: number;
}

/**
 * The acting member's own signer, or null when this call has none — no
 * custody, or the actor IS the instance key (then the instance signs, as
 * always).
 */
export function memberSignerOf(deps: ToolDeps, hs: LogHost): AnySigner | null {
  const signer = deps.getActorSigner?.() ?? null;
  if (!signer) return null;
  const own = String(hs.currentPubkey ?? '').toLowerCase();
  return String(signer.pubkey).toLowerCase() === own ? null : signer;
}

/** Whether `signer` is the key of `party` (a member whose id is their key). */
export function signsFor(signer: AnySigner | null, party: unknown): signer is AnySigner {
  return !!signer && String(party ?? '').trim().toLowerCase() === String(signer.pubkey).toLowerCase();
}

/** Append to a log lens: signed by `signer` when given, else by the instance key. */
export async function appendLog(hs: LogHost, holon: string, lens: string, a: Appendable, signer: AnySigner | null): Promise<LoggedEvent> {
  if (!signer) return hs.append(holon, lens, a.item, { refs: a.refs });
  const event = (await signWith(
    signer,
    logTemplate({ holon: String(holon), lens, appName: String(hs.appname ?? ''), item: a.item as Record<string, unknown>, refs: a.refs as never }),
  )) as unknown as LoggedEvent;
  await hs.appendSigned(event);
  return event;
}

/**
 * An attester's word with no member key to sign it: the instance key would
 * be speaking. Fine for a stand-alone server (its key IS the caller) and for
 * a chat admin; refused for a chat member, whose word it is not. `isAdmin`
 * is what the chat sandbox knows about the caller (absent outside a chat).
 */
export function mayUseInstanceKey(isAdmin: boolean | undefined): boolean {
  return isAdmin !== false;
}
