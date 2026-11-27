// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Who may FOUND a holon — the one rule every reader applies before folding a
// `_members` log (see GENESIS.md).
//
// A holon's membership is anchored on the genesis of its signed `_members`
// log. `created_at` is the author's to choose, so "the earliest genesis
// wins" alone lets anyone who can write to a relay publish a backdated
// genesis for an existing holon and become its owner in every reader's fold.
// A relay we run can refuse that write (deploy/relay/); a public relay
// cannot. So the reader decides, from the holon id first:
//
//   personal   the id is a 64-hex pubkey: only that key founds it.
//   certified  `holon_` + 30 symbols, minted by `mintHolonId`: the id commits
//              to its founder's pubkey (a salt and a hash of the pubkey with
//              that salt). Only the committed key founds it; anyone can check
//              that from the id alone.
//   telegram   a Telegram chat id: founded by its bot. When the deployment
//              names the bot keys (`authorities`), only those found it;
//              otherwise it is `open`.
//   open       every other id (the first `holon_`/`hub_` ids, slugs, h3
//              cells): any key may have founded it, so the reader pins the
//              first founder it folds (trust on first use) and ignores — and
//              reports — a genesis by another key that turns up later, even
//              an earlier-dated one.
//
// A genesis by a key the rule refuses is dropped before the fold; the fold
// itself (signing.js `buildTimeline`) is unchanged. Holosphere's reads
// (authority.js, the signer), core's read enforcement and the tenant relay's
// membership fold (deploy/relay/membership.mjs) all go through
// `chooseFounder` / `admitMembersLog`.

import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';

export const MEMBERS_LENS = '_members';

/** Prefix of every holon id this codebase mints. */
export const HOLON_ID_PREFIX = 'holon_';
// 32 unambiguous lowercase symbols, 5 bits each.
export const HOLON_ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
/** Symbols of salt in a certified id (40 bits: distinct holons per founder). */
export const CERTIFIED_SALT_LENGTH = 8;
/**
 * Symbols of commitment in a certified id (110 bits: forging an id for
 * another key is a second-preimage search of 2^110). The whole id stays at
 * 36 characters, so it still fits a Telegram `/start` payload beside a
 * 22-character token (core/linking: `link_<holon>_<token>` ≤ 64).
 */
export const CERTIFIED_DIGEST_LENGTH = 22;
/** A self-certifying holon id: `holon_` + salt + commitment (30 symbols). */
export const CERTIFIED_HOLON_ID_RE = /^holon_[abcdefghijkmnpqrstuvwxyz23456789]{30}$/;
const COMMIT_DOMAIN = 'holons/holon-id/v1';
const HEX64 = /^[0-9a-f]{64}$/i;
const TELEGRAM_ID_RE = /^-?\d{1,20}$/;
const lower = (v) => String(v ?? '').toLowerCase();

/** The id classes of the rule. */
export const HOLON_ID_CLASSES = Object.freeze(['personal', 'certified', 'telegram', 'open']);

/** Is this holon id a pubkey (a personal holon)? */
export function isPubkeyHolon(holon) {
    return typeof holon === 'string' && HEX64.test(holon);
}

/** Is this a Telegram chat id (a user's, or a group's negative one)? */
export function isTelegramHolon(holon) {
    return typeof holon === 'string' && TELEGRAM_ID_RE.test(holon.trim());
}

/** Is this id shaped like a self-certifying one (`holon_` + 30 symbols)? */
export function isCertifiedHolonId(holon) {
    return typeof holon === 'string' && CERTIFIED_HOLON_ID_RE.test(holon);
}

function encode(bytes, n) {
    let out = '';
    for (let i = 0; i < n; i++) out += HOLON_ID_ALPHABET[bytes[i] & 31];
    return out;
}

/** The commitment a certified id carries for `founder` and `salt`. */
function commitment(founder, salt) {
    return encode(sha256(utf8ToBytes(`${COMMIT_DOMAIN}:${lower(founder)}:${salt}`)), CERTIFIED_DIGEST_LENGTH);
}

/** The certified id of `founder` (64-hex pubkey) with `salt` (8 symbols of the alphabet). */
export function certifiedHolonId(founder, salt) {
    if (!HEX64.test(String(founder ?? ''))) throw new Error('certifiedHolonId: the founder must be a 64-hex pubkey');
    const s = String(salt ?? '');
    if (s.length !== CERTIFIED_SALT_LENGTH || [...s].some((c) => !HOLON_ID_ALPHABET.includes(c))) {
        throw new Error(`certifiedHolonId: the salt must be ${CERTIFIED_SALT_LENGTH} symbols of the id alphabet`);
    }
    return `${HOLON_ID_PREFIX}${s}${commitment(founder, s)}`;
}

function defaultRandomBytes(n) {
    const buf = new Uint8Array(n);
    const c = globalThis.crypto;
    if (!c?.getRandomValues) throw new Error('No secure random source available');
    c.getRandomValues(buf);
    return buf;
}

/** Mint a new self-certifying holon id for `founder`. `randomBytes` is injectable for specs. */
export function mintHolonId(founder, randomBytes = defaultRandomBytes) {
    return certifiedHolonId(founder, encode(randomBytes(CERTIFIED_SALT_LENGTH), CERTIFIED_SALT_LENGTH));
}

/** Does the certified id `holon` commit to `pubkey`? False for any other id. */
export function certifies(holon, pubkey) {
    if (!isCertifiedHolonId(holon) || !HEX64.test(String(pubkey ?? ''))) return false;
    const body = holon.slice(HOLON_ID_PREFIX.length);
    return commitment(pubkey, body.slice(0, CERTIFIED_SALT_LENGTH)) === body.slice(CERTIFIED_SALT_LENGTH);
}

/** Which class of the rule an id falls in. */
export function holonIdClass(holon) {
    const h = String(holon ?? '').trim();
    if (isPubkeyHolon(h)) return 'personal';
    if (isCertifiedHolonId(h)) return 'certified';
    if (isTelegramHolon(h)) return 'telegram';
    return 'open';
}

const asSet = (keys) => new Set([...(keys ?? [])].map(lower).filter((k) => HEX64.test(k)));

/**
 * May `pubkey` found `holon` under this rule? `authorities` are the keys
 * that found Telegram-born holons (the deployment's bot keys); empty leaves
 * those ids open.
 */
export function mayFound(holon, pubkey, { authorities } = {}) {
    const pk = lower(pubkey);
    if (!HEX64.test(pk)) return false;
    const h = String(holon ?? '').trim();
    switch (holonIdClass(h)) {
        case 'personal': return pk === h.toLowerCase();
        case 'certified': return certifies(h, pk);
        case 'telegram': {
            const auth = asSet(authorities);
            return auth.size ? auth.has(pk) : true;
        }
        default: return true;
    }
}

/**
 * Is the founder of `holon` decided by its id (and the authorities) alone?
 * Otherwise a reader pins the first founder it folds.
 */
export function founderFixedById(holon, { authorities } = {}) {
    const cls = holonIdClass(holon);
    return cls === 'personal' || cls === 'certified' || (cls === 'telegram' && asSet(authorities).size === 1);
}

const isGenesis = (item) => !!item && item.op === 'genesis';
const byTime = (a, b) => (a.created_at - b.created_at) || (a.id < b.id ? -1 : 1);

function parseContent(e) {
    try { return JSON.parse(e.content); } catch { return null; }
}

/**
 * Pick a holon's founder from its `_members` envelopes.
 *
 *   authorities  bot keys for Telegram-born ids (see `mayFound`)
 *   pinned       the founder this reader recorded earlier (TOFU), if any
 *   prefer       keys whose genesis wins over an earlier one by another
 *                eligible key (the tenant relay's bootstrap keys)
 *   preferOnly   only a `prefer` key may found (when not pinned)
 *   decode       envelope → item (default: the JSON content)
 *
 * Returns `{ founder, pin, conflicts, refused }`:
 *   founder    the key whose genesis anchors the fold, or null
 *   pin        true when the reader should record `founder` now (first use
 *              of an `open`-class holon)
 *   conflicts  eligible genesis authors other than the founder whose genesis
 *              is dated EARLIER than the founder's — a backdated genesis
 *              after the pin, or a log this reader first saw in part
 *   refused    genesis authors the id rule refuses outright
 */
export function chooseFounder(holon, events, { authorities, pinned = null, prefer = null, preferOnly = false, decode = parseContent } = {}) {
    const h = String(holon ?? '').trim();
    const geneses = (events ?? []).filter((e) => e && isGenesis(decode(e))).slice().sort(byTime);
    const refused = new Set();
    const eligible = [];
    for (const e of geneses) {
        if (mayFound(h, e.pubkey, { authorities })) eligible.push(e);
        else refused.add(lower(e.pubkey));
    }
    const fixed = founderFixedById(h, { authorities });
    const pin = !fixed && pinned && mayFound(h, pinned, { authorities }) ? lower(pinned) : null;
    let founder = null;
    let first = null;
    if (pin) {
        founder = pin;
        first = eligible.find((e) => lower(e.pubkey) === pin) ?? null;
    } else {
        const pref = prefer ? asSet(prefer) : null;
        first = (pref && eligible.find((e) => pref.has(lower(e.pubkey)))) || (preferOnly ? null : eligible[0]) || null;
        founder = first ? lower(first.pubkey) : null;
    }
    const conflicts = [];
    if (founder) {
        const at = first ? first.created_at : Number.MAX_SAFE_INTEGER;
        for (const e of eligible) {
            const pk = lower(e.pubkey);
            if (pk !== founder && e.created_at < at && !conflicts.includes(pk)) conflicts.push(pk);
        }
    }
    return { founder, pin: !fixed && !pin && !!founder, conflicts, refused: [...refused] };
}

/**
 * The envelopes of a `_members` log a reader folds: every op, and only the
 * founder's genesis. A log whose founder the rule cannot name keeps no
 * genesis at all, so it folds to "nobody founded this holon".
 */
export function admitGenesis(events, founder, decode = parseContent) {
    const f = founder ? lower(founder) : null;
    return (events ?? []).filter((e) => !isGenesis(decode(e)) || (f && lower(e.pubkey) === f));
}

/**
 * The genesis policy a store carries: the Telegram authorities, the reader's
 * pins (persisted in the store), whether a pin may be taken now (`mayPin`:
 * the holon's `_members` log is fully pulled), and where conflicts are reported. A store
 * without one has no authorities, and pins in memory only.
 */
export function genesisPolicyOf(store) {
    return store?.genesisPolicy ?? null;
}

const warned = new WeakMap();

/**
 * Choose, pin and report through a store's policy; returns the founder (or null)
 * and the admitted envelopes.
 */
export function admitMembersLog(store, holon, events, decode = parseContent) {
    const h = String(holon ?? '').trim();
    const policy = genesisPolicyOf(store);
    const authorities = typeof policy?.authorities === 'function' ? policy.authorities() : policy?.authorities;
    const pinned = store?.getGenesisPin?.(h) ?? null;
    const res = chooseFounder(h, events, { authorities, pinned, decode });
    // A pin is recorded only once the reader holds the whole log (`mayPin`);
    // before that the fold still names the earliest founder it sees, but
    // nothing is remembered.
    const complete = typeof policy?.mayPin === 'function' ? !!policy.mayPin(h) : true;
    if (res.pin && res.founder && complete) store?.setGenesisPin?.(h, res.founder);
    if (res.conflicts.length) {
        let seen = warned.get(store ?? warned);
        if (!seen) { seen = new Set(); warned.set(store ?? warned, seen); }
        const fresh = res.conflicts.filter((pk) => !seen.has(`${h}|${pk}`));
        for (const pk of fresh) seen.add(`${h}|${pk}`);
        if (fresh.length) {
            const report = { holon: h, founder: res.founder, ignored: fresh };
            if (typeof policy?.onConflict === 'function') {
                try { policy.onConflict(report); } catch { /* a reporter never breaks a read */ }
            } else {
                console.warn(`[holosphere] ${h}: ignored an earlier-dated _members genesis by ${fresh.map((k) => k.slice(0, 8)).join(', ')}; the founder pinned here is ${res.founder.slice(0, 8)} (see GENESIS.md)`);
            }
        }
    }
    return { founder: res.founder, events: admitGenesis(events, res.founder, decode), conflicts: res.conflicts, refused: res.refused };
}

export default {
    HOLON_ID_PREFIX, HOLON_ID_ALPHABET, CERTIFIED_HOLON_ID_RE, HOLON_ID_CLASSES,
    isPubkeyHolon, isTelegramHolon, isCertifiedHolonId, certifiedHolonId, mintHolonId, certifies,
    holonIdClass, mayFound, founderFixedById, chooseFounder, admitGenesis, genesisPolicyOf, admitMembersLog,
};
