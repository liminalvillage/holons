// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Everyone has a name, and it lives in their own kind 0. This is the rule
// for how a key's holder comes by it, whichever way they signed in:
//
//  - `set`  — they typed it for themselves (making a key, renaming): their
//    word wins, and is published whenever it differs from what is there.
//  - `fill` — it was only brought along (the name Telegram knows them by, a
//    name asked for because none was found): it is published when the key
//    has NO published name, and never stands over one that does.
//
// Either way the write is `publishProfile`'s read-merge-write, so every
// other field of the profile (nip05, lud16, picture…) is kept. A kind 0 is
// signed by its holder: nobody can do this for someone else's key.
//
// `ensureOwnName` reads back what the relays hold afterwards. `confirmed`
// false means no relay showed the name yet — unreachable, or slow — and the
// caller keeps the name and asks again later; asking again is free once the
// name is there (nothing is written twice).

import type { NostrSigner } from '../holosphere/signers.js';
import { cleanName, isPlaceholderName } from './ids.js';
import { fetchProfiles, profileDisplayName } from './profiles.js';
import { publishProfile, type ProfilePatch, type ProfilePublishHost } from './publish.js';

export const OWN_NAME_MAX = 60;

/** How a name came to be offered: typed by its holder (`set`), or brought along (`fill`). */
export type OwnNameMode = 'set' | 'fill';

/** A name as a person gives it: one line, capped, and never a stand-in for their key. */
export function cleanOwnName(raw: unknown, pubkey: string | null | undefined): string {
  const name = cleanName(String(raw ?? ''), OWN_NAME_MAX);
  return name && !isPlaceholderName(name, pubkey) ? name : '';
}

/**
 * The name a sign-in brings with it (a Telegram user, say) as a profile
 * edit: first and last name, else the handle. Null when all it carries is
 * an id.
 */
export function offeredName(
  user: { id?: string | number | null; first_name?: string | null; last_name?: string | null; username?: string | null } | null | undefined,
): Pick<ProfilePatch, 'first_name' | 'last_name' | 'username'> | null {
  if (!user) return null;
  const id = user.id != null ? String(user.id) : '';
  const first = cleanName(user.first_name ?? '', OWN_NAME_MAX);
  const last = cleanName(user.last_name ?? '', OWN_NAME_MAX);
  const raw = cleanName(user.username ?? '', OWN_NAME_MAX).replace(/^@/, '');
  const handle = raw && raw !== id && !/^\d+$/.test(raw) ? raw : '';
  if (!first && !last && !handle) return null;
  return {
    first_name: first || last || handle,
    ...(first && last ? { last_name: last } : {}),
    ...(handle ? { username: handle } : {}),
  };
}

/** The whole name an offered edit shows as. */
const shownName = (patch: Pick<ProfilePatch, 'first_name' | 'last_name'> | null | undefined, pubkey: string): string =>
  cleanOwnName([patch?.first_name, patch?.last_name].filter((s) => typeof s === 'string' && s.trim()).join(' '), pubkey);

export interface OwnNameDecision {
  /** What the person is called from here on; '' when nothing names them. */
  name: string;
  /** Whether their kind 0 needs writing for that to be so. */
  publish: boolean;
}

/** Which name wins — the published one or the offered one — and whether to write it. */
export function decideOwnName(input: {
  pubkey: string;
  mode: OwnNameMode;
  offered: string | null | undefined;
  published: string | null | undefined;
}): OwnNameDecision {
  const published = cleanName(input.published ?? '', OWN_NAME_MAX);
  const offered = cleanOwnName(input.offered, input.pubkey);
  if (!offered) return { name: published, publish: false };
  if (input.mode === 'fill' && published) return { name: published, publish: false };
  return { name: offered, publish: offered !== published };
}

export interface EnsuredOwnName extends OwnNameDecision {
  /** A kind 0 was signed and handed to the relays by this call. */
  published: boolean;
  /** The relays hold the name now (it was there, or it was read back). */
  confirmed: boolean;
}

/**
 * Make `patch` the signer's published name by the rule above. Returns what
 * they are called, whether this call wrote, and whether the relays show it.
 */
export async function ensureOwnName(
  hs: ProfilePublishHost,
  signer: NostrSigner,
  patch: Pick<ProfilePatch, 'first_name' | 'last_name' | 'username'> | null | undefined,
  opts: { mode: OwnNameMode; now?: () => number },
): Promise<Omit<EnsuredOwnName, 'publish'>> {
  const me = String(signer.pubkey).toLowerCase();
  const read = async () => profileDisplayName((await fetchProfiles(hs, [me])).get(me));
  const before = await read();
  const decided = decideOwnName({ pubkey: me, mode: opts.mode, offered: shownName(patch, me), published: before });
  if (!decided.publish) return { name: decided.name, published: false, confirmed: !!decided.name && decided.name === before };
  const event = await publishProfile(hs, signer, patch ?? {}, { now: opts.now });
  if (!event) return { name: before, published: false, confirmed: !!before };
  return { name: decided.name, published: true, confirmed: (await read()) === decided.name };
}
