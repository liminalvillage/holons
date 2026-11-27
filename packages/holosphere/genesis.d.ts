// SPDX-License-Identifier: AGPL-3.0-or-later
import type { GenesisPolicy } from './store/store.js';

export const MEMBERS_LENS: '_members';
export const HOLON_ID_PREFIX: 'holon_';
export const HOLON_ID_ALPHABET: string;
export const CERTIFIED_SALT_LENGTH: number;
export const CERTIFIED_DIGEST_LENGTH: number;
export const CERTIFIED_HOLON_ID_RE: RegExp;
export const HOLON_ID_CLASSES: readonly ['personal', 'certified', 'telegram', 'open'];
/** Which class of the genesis rule an id falls in. */
export type HolonIdClass = (typeof HOLON_ID_CLASSES)[number];

export interface GenesisRuleOptions {
  /** Keys that found Telegram-born holons. Empty leaves those ids open. */
  authorities?: Iterable<string> | null;
}

export function isPubkeyHolon(holon: unknown): holon is string;
export function isTelegramHolon(holon: unknown): boolean;
export function isCertifiedHolonId(holon: unknown): holon is string;
/** The self-certifying id of `founder` with an 8-symbol `salt`. */
export function certifiedHolonId(founder: string, salt: string): string;
/** Mint a new self-certifying holon id committing to `founder`. */
export function mintHolonId(founder: string, randomBytes?: (n: number) => Uint8Array): string;
/** Does the self-certifying id commit to `pubkey`? */
export function certifies(holon: string, pubkey: string): boolean;
export function holonIdClass(holon: unknown): HolonIdClass;
/** May `pubkey` found `holon` under the genesis rule? */
export function mayFound(holon: string, pubkey: string, opts?: GenesisRuleOptions): boolean;
/** Is the founder decided by the id (and the authorities) alone, so no pin applies? */
export function founderFixedById(holon: string, opts?: GenesisRuleOptions): boolean;

export interface FounderChoice {
  founder: string | null;
  /** True when the reader should pin `founder` now (first use of an open-class holon). */
  pin: boolean;
  /** Eligible genesis authors, other than the founder, dated earlier than the founder's genesis. */
  conflicts: string[];
  /** Genesis authors the id rule refuses outright. */
  refused: string[];
}

export function chooseFounder(
  holon: string,
  events: any[],
  opts?: GenesisRuleOptions & {
    pinned?: string | null;
    prefer?: Iterable<string> | null;
    preferOnly?: boolean;
    decode?: (event: any) => any;
  },
): FounderChoice;
/** The envelopes a fold sees: every op, and only `founder`'s genesis. */
export function admitGenesis<E = any>(events: E[], founder: string | null, decode?: (event: E) => any): E[];
export function genesisPolicyOf(store: unknown): GenesisPolicy | null;
/** Choose, pin and report through a store's policy. */
export function admitMembersLog<E = any>(store: unknown, holon: string, events: E[], decode?: (event: E) => any): {
  founder: string | null;
  events: E[];
  conflicts: string[];
  refused: string[];
};
