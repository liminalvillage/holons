// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
// SPDX-License-Identifier: AGPL-3.0-or-later

/** Reading vouchers from the store: one issuer's ledger, or a market of several. */

import {
  FLOW_CLAIMS_LENS,
  foldClaimsFromLenses,
  loadMints,
  type ClaimsContext,
  type MintsContext,
} from '../flows/index.js';
import { MEMBERS_LENS, POLICY_LENS, importPartnerLogs, lensContext, readMembersLog, signerParty } from '../protocol/index.js';
import { SHIFT_IDENTITY_LENS, attestationsFrom } from '../shifts/wire.js';
import { VOUCHERS_LENS, normalizeVoucherDef, type VoucherDef } from './catalog.js';
import { buildVoucherBook, voucherRights, type VoucherPosition } from './book.js';
import { VOUCHER_SWAPS_LENS, normalizeSwap, swapState, type IssuerLogs, type SwapState, type VoucherSwap } from './swaps.js';

export interface VoucherLedger {
  issuer: string;
  defs: VoucherDef[];
  mints: MintsContext | null;
  claims: ClaimsContext | null;
  book: VoucherPosition[];
}

type Store = any;

const quiet = <T>(p: Promise<T> | undefined, fallback: T): Promise<T> =>
  Promise.resolve(p)
    .then((v) => v ?? fallback)
    .catch(() => fallback);

/** One issuer's vouchers: declarations, both logs folded, the book. */
export async function loadVoucherLedger(hs: Store, issuer: string, opts: { now?: number } = {}): Promise<VoucherLedger> {
  const rawDefs = await quiet<unknown[]>(hs.getAll(issuer, VOUCHERS_LENS), []);
  const defs = rawDefs.map((r) => normalizeVoucherDef(r, issuer)).filter((d): d is VoucherDef => !!d && d.issuer === issuer);
  if (!defs.length) return { issuer, defs, mints: null, claims: null, book: [] };

  await quiet(hs.getAll(issuer, FLOW_CLAIMS_LENS), []);
  const [mints, entries, policyEntries, settings, users, dir] = await Promise.all([
    quiet<MintsContext | null>(loadMints(hs, issuer), null),
    quiet<unknown[]>(hs.getLog(issuer, FLOW_CLAIMS_LENS), []),
    quiet<unknown[]>(hs.getLog(issuer, POLICY_LENS), []),
    quiet<unknown>(hs.get(issuer, 'settings', issuer), null),
    quiet<unknown[]>(hs.getAll(issuer, 'users'), []),
    quiet<unknown[]>(hs.getAllGlobal(SHIFT_IDENTITY_LENS), []),
  ]);
  await quiet(hs.getAll(issuer, MEMBERS_LENS), []);
  const membersLog = await quiet(readMembersLog(hs, issuer), []);
  const base = { holonId: issuer, policyEntries, membersLog, settings, users, attestations: attestationsFrom((dir ?? []) as never) } as never;
  // Partner holons the issuer's policy pins act for themselves in their own logs.
  const imports = await quiet(importPartnerLogs(hs, FLOW_CLAIMS_LENS, lensContext(base).policyFor(FLOW_CLAIMS_LENS)), []);
  const claims = foldClaimsFromLenses({
    ...(base as object),
    entries: entries as never,
    imports,
    rights: voucherRights(mints?.folded),
  } as never);
  return { issuer, defs, mints, claims, book: buildVoucherBook({ defs, mints: mints?.folded, claims: claims.folded, now: opts.now }) };
}

export interface VoucherMarket {
  ledgers: VoucherLedger[];
  swaps: { swap: VoucherSwap; state: SwapState }[];
}

/**
 * The market a holon's board shows: its own vouchers and its partners'
 * (`issuers`, bounded by the caller), and the swaps posted on it.
 */
export async function loadVoucherMarket(hs: Store, holonId: string, issuers: readonly string[] = [], opts: { now?: number } = {}): Promise<VoucherMarket> {
  const ids = [...new Set([holonId, ...issuers].map(String).filter(Boolean))];
  const [ledgers, rawSwaps] = await Promise.all([
    Promise.all(ids.map((id) => loadVoucherLedger(hs, id, opts).catch(() => ({ issuer: id, defs: [], mints: null, claims: null, book: [] }) as VoucherLedger))),
    quiet<unknown[]>(hs.getAll(holonId, VOUCHER_SWAPS_LENS), []),
  ]);
  const byIssuer = new Map(ledgers.map((l) => [l.issuer, { mints: l.mints?.folded ?? null, claims: l.claims?.folded ?? null } as IssuerLogs]));
  const swaps = rawSwaps
    .map(normalizeSwap)
    .filter((s): s is VoucherSwap => !!s)
    .sort((a, b) => (a.created < b.created ? 1 : -1))
    .map((swap) => ({ swap, state: swapState(swap, (issuer) => byIssuer.get(issuer)) }));
  return { ledgers: ledgers.filter((l) => l.defs.length), swaps };
}

/** May this key issue the issuer's vouchers (an attester under its mints policy)? */
export function canIssue(ledger: VoucherLedger, pubkey: string | null | undefined, now: number = Date.now()): boolean {
  if (!ledger.mints || !pubkey) return false;
  const role = ledger.mints.actors.roleAt(pubkey, Math.floor(now / 1000));
  return !!role && ledger.mints.policy.attesters.includes(role);
}

/**
 * The party a signing key acts for in an issuer's logs — the fold's own rule
 * (`signerParty`): an attested identity first, else the key itself when the
 * issuer seats it. Null when the issuer's logs would not count its entries.
 * Surfaces use it for "me", so a give is signed for the party it names.
 */
export function voucherPartyOf(ledger: VoucherLedger, pubkey: string | null | undefined, now: number = Date.now()): string | null {
  const ctx = ledger.claims ?? ledger.mints;
  if (!ctx || !pubkey) return null;
  return signerParty(ctx.parties.partyOf(String(pubkey).toLowerCase()), pubkey, ctx.actors.isAcceptedAt(String(pubkey).toLowerCase(), Math.floor(now / 1000)));
}
