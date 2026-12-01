// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
/**
 * Shared contracts for the group-chat bots.
 */

/**
 * Minimal slice of the HoloSphere instance a bot touches directly (the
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
  /** Display name, when they set one. */
  name?: string;
  /** Chat admin (and so holon admin). */
  isAdmin: boolean;
}

type Meta = Record<string, unknown>;

/** The structured logger every bot passes in (winston-backed in the bots). */
export interface Log {
  error(message: string, meta?: Meta): void;
  warn(message: string, meta?: Meta): void;
  info(message: string, meta?: Meta): void;
  debug(message: string, meta?: Meta): void;
}
