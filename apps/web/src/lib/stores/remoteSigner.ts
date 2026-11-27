// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// The session's remote signer (org edition: the tenant NIP-46 signer). Set
// by authStore.adoptRemote; the layout builds HoloSphere with it instead of
// a private key. Null in the community edition.

import { writable, get } from "svelte/store";
import type { RemoteSigner } from "@holons/core/holosphere";

export const remoteSignerStore = writable<RemoteSigner | null>(null);

export function getRemoteSigner(): RemoteSigner | null {
  return get(remoteSignerStore);
}
