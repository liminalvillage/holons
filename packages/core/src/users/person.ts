// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Who is who: every id one person goes by.
 *
 * A person IS their personal holon: the Telegram id for someone who came
 * through Telegram. They also act under keys: the one the service derives for
 * them, and any of their own they linked. A record can name them by any of
 * these, so "is this them?" is never a comparison of two ids. It is asked of
 * the kind-31926 directory, where the identity provider lists the keys of
 * each person (see `./keys.ts` for how a key gets there).
 *
 * This is the "one key per person" model (docs/plans/person-key.md) for
 * records that name people; it moves no seats and changes no sign-in.
 */

import { trustedIdentityProviders } from '../protocol/bootstrap.js';
import { attestationsFrom, SHIFT_IDENTITY_LENS } from '../shifts/wire.js';
import { parseIdentifier, resolveAttestations, type IdentityAttestation } from '../shifts/attestation.js';

const HEX64 = /^[0-9a-f]{64}$/i;

/** One id, or every id a person goes by. */
export type PersonIds = string | number | readonly (string | number)[];

/** Is this id one of theirs? `7` and `"7"` are the same id. */
export function isOneOf(id: unknown, ids: PersonIds): boolean {
  if (id == null || String(id) === '') return false;
  return (Array.isArray(ids) ? ids : [ids]).some((own) => own != null && String(own) === String(id));
}

/** An id as the directory writes it: keys in lower case, anything else as given. */
const written = (id: unknown): string => {
  const s = String(id ?? '');
  return HEX64.test(s) ? s.toLowerCase() : s;
};

/**
 * Key → the person it belongs to. A key two people claim belongs to neither:
 * folding on a wrong link would take someone off a record, while missing one
 * only leaves them listed as they are.
 */
export function peopleByKey(attestations: Iterable<IdentityAttestation>): Map<string, string> {
  const people = new Map<string, string>();
  const disputed = new Set<string>();
  for (const a of resolveAttestations(attestations).values()) {
    const person = parseIdentifier(a.identifier)?.id;
    if (!person) continue;
    for (const raw of a.pubkeys) {
      const key = written(raw);
      const known = people.get(key);
      if (known !== undefined && known !== person) disputed.add(key);
      else people.set(key, person);
    }
  }
  for (const key of disputed) people.delete(key);
  return people;
}

/** Every id a person goes by, the one asked with first. */
export function idsOfPerson(byKey: ReadonlyMap<string, string>, id: string | number): string[] {
  const asked = written(id);
  const person = byKey.get(asked) ?? asked;
  const ids = new Set([asked, person]);
  for (const [key, owner] of byKey) if (owner === person) ids.add(key);
  return [...ids];
}

/** The slice of a HoloSphere instance the directory is read through. */
export interface PersonDirectoryHost {
  getAllGlobal?(lens: string): Promise<unknown>;
  get?(holon: string, lens: string, id: string): Promise<unknown>;
  /** holosphere's store; only `wire.isStandardPrimary` is consulted. */
  store?: unknown;
}

/**
 * Who is who, as a holon sees it: anyone can publish a link, so only the
 * identity providers that holon trusts count (`trustedIdentityProviders`).
 */
export interface PersonDirectory {
  /** Every id this person goes by, the one asked with first; just that one when nobody linked it. */
  idsOf(holon: string, id: string | number): Promise<string[]>;
  /** Key → person, as last read. */
  byKey(holon: string): Promise<ReadonlyMap<string, string>>;
  /**
   * Hand a screen the key → person map now and whenever it is read anew, so
   * it can answer "is this me?" (`idsOfPerson`) without waiting. Returns the
   * stop function.
   */
  watch(holon: string, onRead: (byKey: ReadonlyMap<string, string>) => void): () => void;
}

/** How long an answer is reused. A link is rare; a card is saved all the time. */
const KEEP_MS = 5 * 60_000;
/** An empty answer is usually a cold start, so it is asked again soon. */
const KEEP_EMPTY_MS = 15_000;
/** Nobody waits longer than this for a relay: unknown keys stand for themselves. */
const WAIT_MS = 4_000;

/** A read that is shared while it runs, reused while fresh, and never replaced by an empty answer. */
function remembered<T>(empty: T, isEmpty: (v: T) => boolean, read: () => Promise<T>): () => Promise<T> {
  let last = empty;
  let readAt = -Infinity;
  let reading: Promise<T> | null = null;
  return async () => {
    if (Date.now() - readAt < (isEmpty(last) ? KEEP_EMPTY_MS : KEEP_MS)) return last;
    reading ??= read()
      .then(
        (v) => (last = isEmpty(v) ? last : v),
        () => last,
      )
      .finally(() => {
        readAt = Date.now();
        reading = null;
      });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(last), WAIT_MS);
    });
    try {
      return await Promise.race([reading, late]);
    } finally {
      clearTimeout(timer);
    }
  };
}

async function readLinks(host: PersonDirectoryHost): Promise<IdentityAttestation[]> {
  if (typeof host.getAllGlobal !== 'function') return [];
  // Without the wire this lens is not the public directory, just an empty one.
  const store = host.store as { wire?: { isStandardPrimary?(lens: string): boolean } } | undefined;
  if (store && !store.wire?.isStandardPrimary?.(SHIFT_IDENTITY_LENS)) return [];
  const raw = await host.getAllGlobal(SHIFT_IDENTITY_LENS);
  return attestationsFrom((Array.isArray(raw) ? raw : Object.values((raw ?? {}) as object)) as never);
}

const directories = new WeakMap<object, PersonDirectory>();

/** The directory as this instance reads it: one per instance, cached. */
export function personDirectory(host: PersonDirectoryHost): PersonDirectory {
  const known = directories.get(host);
  if (known) return known;

  const links = remembered<IdentityAttestation[]>([], (l) => l.length === 0, () => readLinks(host));
  const perHolon = new Map<string, () => Promise<ReadonlyMap<string, string>>>();

  const byKey: PersonDirectory['byKey'] = (holon) => {
    const h = String(holon ?? '').trim();
    let read = perHolon.get(h);
    if (!read) {
      read = remembered<ReadonlyMap<string, string>>(new Map(), (m) => m.size === 0, async () => {
        const [all, settings] = await Promise.all([links(), host.get?.(h, 'settings', h)]);
        const trusted = trustedIdentityProviders(settings as Record<string, unknown> | null);
        return peopleByKey(all.filter((a) => trusted.has(a.provider.toLowerCase())));
      });
      perHolon.set(h, read);
    }
    return read();
  };

  const watch: PersonDirectory['watch'] = (holon, onRead) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let given: ReadonlyMap<string, string> | undefined;
    let wait = KEEP_EMPTY_MS;
    const ask = async () => {
      const people = await byKey(holon);
      if (stopped) return;
      if (people !== given) onRead((given = people));
      // A holon may trust no provider at all: ask it less and less often.
      timer = setTimeout(ask, people.size ? KEEP_MS : wait);
      wait = Math.min(wait * 2, KEEP_MS);
    };
    void ask();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  };

  const directory: PersonDirectory = {
    byKey,
    watch,
    idsOf: async (holon, id) => idsOfPerson(await byKey(holon), id),
  };
  directories.set(host, directory);
  return directory;
}
