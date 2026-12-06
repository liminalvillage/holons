// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: Roberto Valenti and the Holons contributors
//
// Standard-kind PROJECTIONS of HoloSphere writes.
//
// The canonical wire record stays the kind-30078 event built by
// nostr-events.js. When a lens has a registered projection hook (see
// @holons/core/nostr), every publish additionally emits the lens's standard
// Nostr kind (NIP-52 calendar, NIP-99 classified, kind-0 profile, NIP-51
// set) and every delete emits a NIP-09 retraction — so third-party clients
// can read Holons data without knowing HoloSphere. Projected kinds never
// enter the `_events` envelope sidecar; external edits of them come back
// through reverse-sync.js as merged 30078 writes.
//
// Hook shape (framework-free, supplied by the host):
//   { lens, kinds, requiresAuthor?, project(holon, lens, item) -> {primary, over?, companions?} | null,
//     retract(holon, lens, id) -> template[],
//     parse?(event) -> claim | null, merge?(current, claim) -> record | null }   // reverse-sync.js
//
// `over(current)` is for a primary that is ONE event per key for every app
// the person uses (kind 0): the template to sign in place of the event the
// relays hold for that key now. `projectWrite` asks them first (`currentOf`),
// so a field another app put there survives our write; when no relay
// answers, that primary waits for the next write instead of going out blind.

import { signEvent, getPublicKey } from './nostr-events.js';

/**
 * @param {object} opts
 * @param {Array} [opts.projections] hooks as above
 * @param {string|Uint8Array} opts.privateKey holon signing key
 * @param {(userId: string|number) => (string|Uint8Array|null|undefined)} [opts.signerFor]
 *        per-user key lookup; needed for kind 0 and RSVP companions
 * @param {string|Uint8Array} [opts.providerKey]
 *        service-level identity-provider key; signs companions hinted
 *        `{ role: 'provider' }` (kind-31926 identity attestations)
 * @param {boolean} [opts.verbose]
 */
export function createProjector({ projections = [], privateKey, signerFor = null, providerKey = null, verbose = false } = {}) {
  const hooks = new Map();
  const kinds = new Set();
  for (const h of projections || []) {
    if (!h || !h.lens || typeof h.project !== 'function') continue;
    hooks.set(String(h.lens), h);
    for (const k of h.kinds || []) kinds.add(k);
  }
  const vlog = (...a) => { if (verbose) console.log('[projections]', ...a); };
  // Relays replace addressable events by created_at (second granularity):
  // keep every (kind, d | pubkey) strictly monotone across rapid re-puts.
  const lastAt = new Map();
  // Ids of every event we signed, so the reverse sync never folds our own
  // projections back in.
  const emitted = new Set();
  // Non-replaceable companions (reactions, awards): last published state per
  // dedupe key, so an unchanged record re-put does not re-emit them.
  const dedupeState = new Map();
  const trim = (m, cap) => { if (m.size > cap) m.delete(m.keys().next().value); };

  const dTag = (t) => (t.tags || []).find((x) => x[0] === 'd')?.[1];

  function sign(template, sk) {
    const key = `${template.kind}|${dTag(template) ?? getPublicKey(sk)}`;
    const prev = lastAt.get(key) || 0;
    const created_at = Math.max(template.created_at || 0, prev + 1, Math.floor(Date.now() / 1000));
    lastAt.set(key, created_at);
    trim(lastAt, 20000);
    const event = signEvent({ ...template, created_at }, sk);
    emitted.add(event.id);
    trim(emitted, 20000);
    return event;
  }

  /** An external edit was accepted for (kind, d|pubkey): our next projection must be strictly newer. */
  function noteExternal(kind, dOrPubkey, createdAt) {
    const key = `${kind}|${dOrPubkey}`;
    lastAt.set(key, Math.max(lastAt.get(key) || 0, createdAt || 0));
    trim(lastAt, 20000);
  }

  function userKey(userId) {
    if (!signerFor || userId === undefined || userId === null) return null;
    try { return signerFor(userId) || null; } catch { return null; }
  }

  function skip(holon, item) {
    return holon === null || holon === undefined || !item || typeof item !== 'object'
      || item._deleted || item._hologram || item._federation;
  }

  /** What a write projects to, unsigned: `{ hook, out, primarySk }`, or null when nothing applies. */
  function projected(holon, lens, item) {
    const hook = hooks.get(String(lens));
    if (!hook || skip(holon, item)) return null;
    let out;
    try { out = hook.project(String(holon), String(lens), item); } catch (e) { vlog('project failed:', lens, e?.message); return null; }
    if (!out || !out.primary) return null;
    return { hook, out, primarySk: hook.requiresAuthor === 'user' ? userKey(item.id) : privateKey };
  }

  /** Sign a projected write. `primary` is the template to sign first, or null to leave it out. */
  function signed({ out, primarySk }, lens, item, primary) {
    const events = [];
    try {
      if (primarySk && primary) events.push(sign(primary, primarySk));
      else if (!primarySk) vlog('no user key for', lens, item.id, '— primary dropped');
      for (const c of out.companions || []) {
        const sk = c.authorHint?.role === 'provider' ? providerKey
          : c.authorHint ? userKey(c.authorHint.userId) : privateKey;
        if (!sk) continue;
        if (c.dedupe) {
          if (dedupeState.get(c.dedupe.key) === c.dedupe.state) continue;
          dedupeState.set(c.dedupe.key, c.dedupe.state);
          trim(dedupeState, 20000);
        }
        events.push(sign(c.template, sk));
      }
    } catch (e) { vlog('sign failed:', lens, e?.message); }
    return events;
  }

  /** Signed standard-kind events for a write; [] when nothing applies. */
  function eventsForWrite(holon, lens, item) {
    const p = projected(holon, lens, item);
    return p ? signed(p, lens, item, p.out.primary) : [];
  }

  /**
   * As `eventsForWrite`, for a publisher that can ask the relays. A primary
   * with `over` is signed over what `currentOf(kind, pubkey)` — resolving to
   * `{ answered, event }` — says the key has now; that case alone is async
   * (a Promise of the events). Every other write is the array, at once.
   */
  function projectWrite(holon, lens, item, currentOf = null) {
    const p = projected(holon, lens, item);
    if (!p) return [];
    if (typeof p.out.over !== 'function' || !p.primarySk || typeof currentOf !== 'function') return signed(p, lens, item, p.out.primary);
    const kind = p.out.primary.kind;
    let author;
    try { author = getPublicKey(p.primarySk); } catch { return signed(p, lens, item, p.out.primary); }
    return Promise.resolve()
      .then(() => currentOf(kind, author))
      .then((now) => {
        if (!now?.answered) { vlog('no relay answered for', kind, author.slice(0, 8), '— primary waits for the next write'); return signed(p, lens, item, null); }
        // Ours must replace theirs: strictly newer than what is there.
        if (now.event) noteExternal(kind, author, now.event.created_at);
        let template = p.out.primary;
        try { template = p.out.over(now.event || null) || template; } catch (e) { vlog('over failed:', lens, e?.message); return signed(p, lens, item, null); }
        return signed(p, lens, item, template);
      })
      .catch((e) => { vlog('currentOf failed:', e?.message); return signed(p, lens, item, null); });
  }

  /** Signed NIP-09 retractions for a delete; [] when the lens has no projection. */
  function eventsForDelete(holon, lens, id) {
    const hook = hooks.get(String(lens));
    if (!hook || holon === null || holon === undefined || id === null || id === undefined) return [];
    try {
      return (hook.retract(String(holon), String(lens), String(id)) || []).map((t) => sign(t, privateKey));
    } catch (e) { vlog('retract failed:', lens, e?.message); return []; }
  }

  return {
    eventsForWrite,
    projectWrite,
    eventsForDelete,
    /** The holon signing key changed (login) or left (logout: null — nothing is projected). */
    setKey: (sk) => { privateKey = sk || null; },
    noteExternal,
    wasEmitted: (id) => emitted.has(id),
    hooks,
    kinds,
    lenses: [...hooks.keys()],
    get enabled() { return hooks.size > 0; },
  };
}
