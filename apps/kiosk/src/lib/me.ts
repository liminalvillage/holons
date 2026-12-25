// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// "Is this me?" A card can list the signed-in person under any id they go by:
// their Telegram id, or a key they signed in with before linking it. Which
// ids are one person is core's (`personDirectory`, @holons/core/users), as the
// holon the card lives in sees it. The id they are signed in with always
// counts, so the answer is right before the directory has been read.

import { derived, writable, type Readable } from "svelte/store";
import { idsOfPerson, isOneOf, personDirectory } from "@holons/core/users";
import { currentUser } from "./auth";
import { getHolosphere } from "./holosphere";
import { holonId } from "./stores";

const people = writable<Map<string, ReadonlyMap<string, string>>>(new Map());
const watched = new Set<string>();

/** Follow a holon's directory for as long as the app runs (once per holon). */
function follow(holon: string): void {
  if (watched.has(holon)) return;
  watched.add(holon);
  getHolosphere().then(
    (hs) =>
      personDirectory(hs).watch(holon, (byKey) =>
        people.update((all) => new Map(all).set(holon, byKey)),
      ),
    () => watched.delete(holon),
  );
}

export type IsMe = (
  id: string | number | null | undefined,
  /** The holon the card lives in, when it is not the one on screen. */
  owner?: string | null,
) => boolean;

/** Is this id the signed-in person's? Nobody's, signed out. */
export const isMe: Readable<IsMe> = derived(
  [currentUser, people, holonId],
  ([$user, $people, $holonId]): IsMe =>
    (id, owner) => {
      if ($user?.id == null || id == null) return false;
      if (String(id) === String($user.id)) return true;
      const holon = String(owner ?? $holonId ?? "");
      if (!holon) return false;
      follow(holon);
      const byKey = $people.get(holon);
      return !!byKey && isOneOf(id, idsOfPerson(byKey, $user.id));
    },
);
