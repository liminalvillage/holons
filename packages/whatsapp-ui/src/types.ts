// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Shared contracts for the WhatsApp UI.
 */

/**
 * Minimal slice of the HoloSphere instance the bot touches directly (the
 * `(holon, lens, key)` access pattern every Holons UI uses). Everything else
 * goes through `@holons/core` functions that take the full instance.
 */
export interface HoloStore {
  get(holon: string, lens: string, key?: string | number): Promise<unknown>;
  getAll(holon: string, lens: string): Promise<unknown[]>;
  put(holon: string, lens: string, value: unknown): Promise<unknown>;
  currentPubkey?: string;
}

/** The person behind one message, as the sandbox sees them. */
export interface SandboxActor {
  /** Their derived member pubkey (or a pseudonymous fallback id). */
  id: string;
  /** WhatsApp display name, when they set one. */
  name?: string;
  /** Group admin (and so holon admin). */
  isAdmin: boolean;
}
