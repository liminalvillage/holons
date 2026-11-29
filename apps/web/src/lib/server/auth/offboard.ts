// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Offboarding on the SHARED tier. A private tenant relay publishes a NIP-43
// removal that the signer follows; a shared community relay has no gateway,
// so the admin flow does it: after an admin removes a member's seat, the web
// server checks (against the organization's own `_members` fold) that the
// caller still ranks to do it and that the key really is unseated, then asks
// the signer to suspend that key (its clients are revoked and it cannot sign
// in again). The rule is core's (`whyNotOffboard`); this only wires it.

import { signerSubjectId, type SignerControlClient } from "@holons/core/auth";
import { whyNotOffboard, type RbacRole } from "@holons/core/org";
import { custodialSubjectOf } from "@holons/auth-server";
import type { SessionIdentity } from "./session";

const HEX64 = /^[0-9a-f]{64}$/;

export class OffboardRefused extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface OffboardInput {
  signer: SignerControlClient;
  /** The caller's session identity (must be a custodial one: it names a signer subject). */
  identity: SessionIdentity;
  target: unknown;
  /** The organization's current seats (folded from its `_members` log). */
  seats: () => Promise<ReadonlyMap<string, RbacRole>>;
  /** The keys that joined the organization by their own signature (core `joinedKeysOf`). */
  joined: () => Promise<ReadonlySet<string>>;
}

export async function offboardSignerKey(
  input: OffboardInput,
): Promise<{ ok: boolean; revoked: number }> {
  const target = String(input.target ?? "")
    .trim()
    .toLowerCase();
  if (!HEX64.test(target))
    throw new OffboardRefused("pubkey must be 64 hex characters", 400);
  const subject = custodialSubjectOf(input.identity);
  if (!subject)
    throw new OffboardRefused(
      "Offboarding needs a signed-in custodial member.",
      403,
    );
  const caller = (await input.signer.ensure(signerSubjectId(subject))).pubkey;
  const why = whyNotOffboard(
    await input.seats(),
    caller,
    target,
    await input.joined(),
  );
  if (why)
    throw new OffboardRefused(why, /still holds a seat/.test(why) ? 409 : 403);
  return input.signer.suspendPubkey(target);
}
