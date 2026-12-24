/**
 * @fileoverview Factory functions for HoloSphere and KeyManager instances.
 *
 * The HoloSphere instance is now built by `@holons/core/holosphere`; this
 * file is a thin Node wrapper that resolves a private key (env / file /
 * generate) and wires the bot-only KeyManager.
 *
 * @module src/createHoloSphere
 */
import {
  createHoloSphere as coreCreateHoloSphere,
  resolveEnforce,
  resolveRelays,
  signerFromSecretKey,
} from '@holons/core/holosphere';
import { tenantFactoryOptions } from '@holons/core/tenant';
import { getOrCreateKey } from '../utils/key-storage.js';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { cellToLatLng } from 'h3-js';
import {
  nsecToHex,
  buildProjections,
  parseProjectionList,
  buildGroupState,
  groupStateHash,
  wrapDirectMessage,
} from '@holons/core/nostr';
import { botKeys } from './custody.js';
import { isKeyId, normalizeId } from '@holons/core/identity';
import { createLinkedKeysResolver, linkedKeysOf } from '@holons/core/users';
import { syncMembersLog } from '@holons/core/protocol';
import { approvedJoinKeys } from '@holons/core/holons';
import { GENES_LENS, purposeAbout, readGenes } from '@holons/core/dna';
import { bridgeTelegramRoster, linkedAmbassadors } from '@holons/core/linking';
import { sync as syncPrivacy } from '@holons/core/privacy';
import KeyManager from './KeyManager.js';
import { isTelegramHolon } from 'holosphere/genesis.js';

/**
 * Generates a hex-encoded private key for Nostr.
 * @private
 * @returns {string} Hex-encoded private key
 */
function generatePrivateKey() {
  const secretKey = generateSecretKey();
  return Buffer.from(secretKey).toString('hex');
}

/**
 * Creates and configures a HoloSphere instance.
 *
 * Uses persistent private key so the same identity is maintained across restarts.
 * This allows the bot to access its previous data from Nostr relays.
 *
 * Priority for the signing key (nsec1… or 64-char hex):
 * 1) .env HOLOSPHERE_NSEC
 * 2) stored key from utils/key-storage
 * 3) generate new key
 *
 * The relays are the wire (HOLOSPHERE_RELAYS, default: the production
 * relays): every write is published as a signed kind-30078 event and every
 * touched (holon, lens) is synced into a local file-backed store under
 * HOLOSPHERE_STORE_DIR (default `./holosphere-store`), so a restart only
 * catches up from its cursor instead of re-downloading the network.
 *
 * @param {string} [appName] - Application name (defaults to env HOLONS_APP or 'Holons')
 * @param {Object} [options] - Additional HoloSphere configuration options
 * @param {string} [options.privateKey] - Override private key
 * @param {string[]} [options.relays] - Override relay list
 * @param {{adapter?: string, dir?: string}} [options.store] - Override the local store
 * @param {string} [options.logLevel] - Log level (default: 'INFO')
 * @returns {HoloSphere} Configured HoloSphere instance
 *
 * @example
 * import createHoloSphere from './createHoloSphere.js';
 * const holosphere = createHoloSphere('MyApp');
 * await holosphere.put(holonId, 'quests', questData);
 */
export default function createHoloSphere(appName, options = {}) {
  const resolvedAppName =
    appName || process.env.HOLONS_APP || process.env.APPNAME || 'Holons';
  const {
    privateKey: pkOverride,
    logLevel,
    relays: relaysOption,
    store: storeOption,
    ...extra
  } = options;
  const privateKey = nsecToHex(
    pkOverride ||
      process.env.HOLOSPHERE_NSEC ||
      getOrCreateKey(resolvedAppName, generatePrivateKey)
  );

  // The relays and, for an organisation tenant (HOLONS_EDITION=org…), its
  // profile: own relay, NIP-42 AUTH, sealed by default, nothing public.
  const { relays, tenant, genesis } = tenantFactoryOptions({
    env: process.env,
    relays: Array.isArray(relaysOption) ? relaysOption : null,
  });
  const store = storeOption || {
    adapter: 'file',
    dir: process.env.HOLOSPHERE_STORE_DIR || './holosphere-store',
  };

  // Standard-kind projections: every write is ALSO published as its standard
  // Nostr kind (NIP-52 / NIP-99 / kind 0 / NIP-51 / NIP-58 / NIP-29) so
  // third-party clients can read it. ON for every lens by default;
  // HOLOSPHERE_PROJECTIONS=off|quests,events,… narrows or disables it. See
  // packages/holosphere/NOSTR-BACKEND.md.
  const projectionLenses = parseProjectionList(
    process.env.HOLOSPHERE_PROJECTIONS
  );
  const projectionOptions = projectionLenses.length
    ? buildProjectionOptions(resolvedAppName, privateKey, projectionLenses)
    : {};
  // Reverse sync (HOLOSPHERE_PROJECTIONS_SYNC=on|off, default on): external
  // edits of those standard kinds — by the holon key, a member's derived key
  // or a pubkey listed in the holon's settings.nostrTrustedPubkeys — are
  // folded back into the records. HOLOSPHERE_PROJECTIONS_LOOKBACK=7d bounds
  // the cold-start catch-up.
  if (projectionLenses.length) {
    const sync = (process.env.HOLOSPHERE_PROJECTIONS_SYNC || 'on')
      .trim()
      .toLowerCase();
    projectionOptions.reverseSync = !['off', 'false', '0', 'no'].includes(sync);
    const lookback = parseDuration(process.env.HOLOSPHERE_PROJECTIONS_LOOKBACK);
    if (lookback) projectionOptions.reverseLookbackSec = lookback;
  }

  // Callers depend on this factory staying synchronous: the instance is
  // returned before its store has opened and its relay sync is up. Writes
  // queue behind `ready()` inside holosphere; HolonsBotCore awaits it
  // before launching the bot.
  projectionHost.privateKey = privateKey;
  const instance = coreCreateHoloSphere({
    appName: resolvedAppName,
    privateKey,
    relays,
    ...(tenant ? { tenant } : {}),
    // The genesis rule's Telegram authorities (HOLONS_GENESIS_AUTHORITIES):
    // this bot's key belongs on that list everywhere its holons are read.
    ...(genesis ? { genesis } : {}),
    store,
    // Shifts are NOT carried on the kind-30078 envelope: occurrences, signups
    // and the identity directory are the standard NIP-52 / kind-31926 events
    // Elinor already publishes, decoded straight into lenses. Reading them
    // needs relay.commonshub.dev in HOLOSPHERE_RELAYS — it is in the default
    // set, so only an explicit override has to include it.
    standardWires: {
      shifts: {
        coordinatorPubkey: process.env.SHIFTS_COORDINATOR_PUBKEY || undefined,
      },
      shiftIdentity: {},
    },
    // Core registers its append-only logs (fund claims, mints, rights, votes —
    // kind 1808) itself: members append signed entries (/fundclaim, /vote),
    // every reader folds the same log (see FundClaims.js, GovernanceVotes.js).
    // Authorized reads (HOLOSPHERE_ENFORCE=off reads the open graph).
    enforce: resolveEnforce(process.env.HOLOSPHERE_ENFORCE),
    nostr: projectionOptions,
    extra: { logLevel: logLevel || 'INFO', ...extra },
  });
  projectionHost.instance = instance;
  attachGenesHook(instance);
  console.log(
    `[holosphere] relays → ${relays.join(', ')} (store: ${store.adapter}${store.dir ? ` ${store.dir}` : ''})`
  );

  return instance;
}

/**
 * Projection hooks + per-user signer for this bot.
 *
 * - `signerFor(telegramId)` derives the member's key with NOSTR_DERIVATION_SECRET
 *   (same rule as the web login and /shifts), enabling kind-0 profiles and
 *   NIP-52 RSVP companions signed by the member, not the holon. Without the
 *   secret those events are simply dropped.
 * - `timezoneFor(holon)` reads the holon's settings lens lazily (first call
 *   returns undefined and warms the cache).
 *
 * @param {string} appName
 * @param {string} privateKey hex
 * @param {string[]} lenses
 * @returns {{projections: object[], signerFor?: Function}}
 */
function buildProjectionOptions(appName, privateKey, lenses) {
  // Member and provider keys come from the bot's custody (./custody.js).
  // holosphere's projector signs inside a synchronous write, so it is handed
  // key lookups that answer at once.
  const keys = botKeys();
  const signerFor = keys
    ? id => keys.memberKey(id)?.privateKey ?? null
    : undefined;
  // Someone listed under their own key is that key.
  const pubkeyFor = keys
    ? id =>
        isKeyId(id) ? normalizeId(id) : (keys.memberPubkey(id) ?? undefined)
    : undefined;
  // Service-level identity provider: signs kind-31926 attestation companions
  // (Elinor's Telegram↔npub directory). Same custody → same provider key on
  // every surface, so republishes replace instead of duplicating.
  let providerKey = null;
  let providerPubkey;
  if (keys) {
    try {
      const provider = keys.providerKey();
      providerKey = provider.privateKey;
      providerPubkey = provider.publicKey;
    } catch {
      /* signing degrades to no attestations */
    }
  }
  const holonPubkey = getPublicKey(
    Uint8Array.from(Buffer.from(privateKey, 'hex'))
  );
  const trust = createTrustCache(holonPubkey, keys);
  projectionHost.trust = trust;
  // A member's linked keys (personal-holon `users` record) for the kind-31926
  // attestation companion; `invalidateLinkedKeys` after /key link|unlink.
  linkedKeys = createLinkedKeysResolver({
    get: (holon, lens, key) => {
      const hs = projectionHost.instance;
      if (!hs || typeof hs.get !== 'function')
        return Promise.reject(new Error('projection host not ready'));
      return hs.get(String(holon), lens, String(key));
    },
  });
  const tzCache = new Map();
  const timezoneFor = holon => {
    if (tzCache.has(holon)) return tzCache.get(holon) || undefined;
    tzCache.set(holon, ''); // warm once; later writes pick it up
    const hs = projectionHost.instance;
    if (hs && typeof hs.get === 'function') {
      hs.get(String(holon), 'settings', String(holon))
        .then(s => {
          if (s && typeof s.timezone === 'string')
            tzCache.set(holon, s.timezone);
        })
        .catch(() => {});
    }
    return undefined;
  };
  const projections = buildProjections(lenses, {
    appName,
    holonPubkey,
    cellToLatLng,
    timezoneFor,
    pubkeyFor,
    userIdFor: trust.userIdFor,
    providerPubkey,
    linkedKeysFor: linkedKeys.linkedKeysFor,
  });
  console.log(
    `[holosphere] projections on → ${lenses.join(', ')}${signerFor ? ' (+ per-user signer)' : ''}${providerKey ? ' (+ identity provider)' : ''}`
  );
  return {
    projections,
    ...(signerFor ? { signerFor } : {}),
    ...(providerKey ? { providerKey } : {}),
    trustedAuthors: trust.trustedAuthors,
  };
}

/**
 * Who may edit a holon's records over Nostr, and who a pubkey is.
 *
 * Per holon: the holon signer, every member's derived key (from the `users`
 * lens, via NOSTR_DERIVATION_SECRET), every key a member LINKED to
 * themselves (`linkedKeys` on their record here or on their personal-holon
 * record — `/key link`, proof-verified) and `settings.nostrTrustedPubkeys`.
 * A linked key resolves to its member like the derived one does, so a
 * profile edit or a shift signup from the member's own Nostr client folds
 * back as theirs. Cached 5 minutes; the reverse sync asks on every accepted
 * event, so a new member or link is trusted within that window. Without the
 * secret only the holon key is trusted (RSVPs / kind 0 cannot be attributed
 * to anyone).
 *
 * @param {string} holonPubkey
 * @param {import('./custody.js').BotKeys | null} keys the bot's keys (null = none)
 */
export function createTrustCache(
  holonPubkey,
  keys,
  ttlMs = 5 * 60 * 1000,
  { ctx = null, publish = null } = {}
) {
  const byPubkey = new Map(); // pubkey -> telegram user id (all holons)
  const perHolon = new Map(); // holon -> { at, list }
  let providerPubkey = null;
  try {
    if (keys) providerPubkey = keys.providerKey().publicKey;
  } catch {
    providerPubkey = null;
  }
  const groupHashes = new Map(); // holon -> [hash of 39000, 39001, 39002]
  const abouts = new Map(); // holon -> the purpose gene's blurb ('' = none)
  const lastState = new Map(); // holon -> { settings, memberIds } last published from
  let warned = false;

  /** The holon's purpose gene's blurb, read again (undefined: not readable). */
  async function readAbout(holon) {
    const hs = projectionHost.instance;
    if (!hs || typeof hs.getAll !== 'function') return undefined;
    try {
      const about = purposeAbout(await readGenes(hs, String(holon)));
      abouts.set(String(holon), about);
      return about;
    } catch {
      return undefined;
    }
  }

  /**
   * Republish the holon's NIP-29 state when (and only when) it changed. The
   * 39000 `about` is the purpose gene's blurb, else the settings
   * description (never a settings purpose).
   */
  function publishGroupState(holon, settings, memberIds) {
    lastState.set(String(holon), { settings, memberIds });
    if (!ctx || !publish) return;
    try {
      const templates = buildGroupState(
        ctx,
        String(holon),
        settings || {},
        memberIds,
        [],
        abouts.get(String(holon)) ?? ''
      );
      const hashes = templates.map(groupStateHash);
      const prev = groupHashes.get(String(holon)) || [];
      const changed = templates.filter((_, i) => hashes[i] !== prev[i]);
      groupHashes.set(String(holon), hashes);
      if (changed.length) publish(changed);
    } catch (e) {
      console.warn('[holosphere] group state publish failed:', e?.message);
    }
  }

  async function refresh(holon) {
    const list = new Set([holonPubkey]);
    const hs = projectionHost.instance;
    if (!hs || typeof hs.getAll !== 'function') return [...list];
    const memberIds = [];
    // Whether the `users` lens was actually read. A cold start (or a relay
    // that has not caught up yet) reads it as empty — that is "unknown", not
    // "nobody": the signed log must never be pruned from such a read.
    let rosterKnown = false;
    if (keys) {
      let users = [];
      try {
        users = (await hs.getAll(String(holon), 'users')) || [];
      } catch {
        users = [];
      }
      rosterKnown = users.length > 0;
      const derived = new Set();
      for (const u of users) {
        if (!u || u.id === undefined || u.id === null) continue;
        // A record whose id IS a key (a person let in on their own Nostr
        // key) has no Telegram id to derive from; their key is seated by
        // the approval below.
        if (/^[0-9a-f]{64}$/i.test(String(u.id))) continue;
        memberIds.push(u.id);
        try {
          const pk = keys.memberPubkey(u.id);
          byPubkey.set(pk, u.id);
          list.add(pk);
          derived.add(pk);
        } catch {
          /* skip */
        }
      }
      // Linked keys, second pass, from each member's PERSONAL record only:
      // that holon's writers are the person and this bot, while the group's
      // `users` record is last-writer-wins by any member — read from there,
      // a member could annex a fresh key to someone else and give their
      // access away. A derived key always outranks a link, and a key two
      // members both claim stays with whoever mapped it first (mirrors the
      // read-side attestation guard — never remapped).
      for (const u of users) {
        if (!u || u.id === undefined || u.id === null) continue;
        if (/^[0-9a-f]{64}$/i.test(String(u.id))) continue;
        let personal = null;
        try {
          personal = await hs.get(String(u.id), 'users', String(u.id));
        } catch {
          /* no personal record */
        }
        for (const pk of new Set(linkedKeysOf(personal))) {
          if (derived.has(pk)) continue;
          const owner = byPubkey.get(pk);
          if (owner !== undefined && String(owner) !== String(u.id)) continue;
          byPubkey.set(pk, u.id);
          list.add(pk);
        }
      }
    } else if (!warned) {
      warned = true;
      console.warn(
        '[holosphere] NOSTR_DERIVATION_SECRET unset — reverse sync trusts the holon key only (no member RSVPs / profiles)'
      );
    }
    let settings = null;
    try {
      settings = await hs.get(String(holon), 'settings', String(holon));
      for (const k of Array.isArray(settings?.nostrTrustedPubkeys)
        ? settings.nostrTrustedPubkeys
        : [])
        if (typeof k === 'string' && /^[0-9a-f]{64}$/i.test(k))
          list.add(k.toLowerCase());
    } catch {
      /* no settings yet */
    }
    // Keys a chat admin let in from the group (JoinRequests.js): nobody in the
    // `users` lens derives to them, so without this the prune below would
    // unseat them at the next sync.
    try {
      for (const k of await approvedJoinKeys(hs, String(holon))) list.add(k);
    } catch {
      /* no approvals readable */
    }
    // Only a Telegram chat's roster is this bot's to keep. Any other holon
    // (founded from a screen, or by the WhatsApp / Signal bot, which signs
    // with this same key) is trusted for reading but never synced: its
    // `users` lens derives to no Telegram member, so the prune below would
    // unseat every seat this key wrote there — the other bot's included.
    if (!isTelegramHolon(String(holon))) return [...list];
    await readAbout(holon);
    publishGroupState(holon, settings, memberIds);
    // A dashboard hub linked to this chat (@holons/core/linking) seats its
    // ambassador here; the signed log must keep that seat through every sync.
    let linked = new Map();
    try {
      linked = await linkedAmbassadors(hs, String(holon));
    } catch {
      /* no links readable */
    }
    for (const k of linked.keys()) list.add(k);
    const memberKeys = [...list].filter(
      k => k !== holonPubkey && !linked.has(k)
    );
    syncMembership(holon, settings, list, rosterKnown, linked, memberKeys);
    return [...list];
  }

  /**
   * The same roster, signed: the holon key founds its `_members` log once
   * and keeps it in line with the keys trusted here (members; the
   * ambassador's key in the ambassador seat, stored as role 'admin'). This is what turns "who is in the users lens" into a
   * signed, as-of-time fact every reader folds the same way (see
   * @holons/core/protocol membership). Readers without the derivation
   * secret pin the trust anchor from `settings.holonPubkey`, written once.
   * Fire-and-forget; a failed sync is retried on the next refresh.
   *
   * `rosterKnown` is false when the `users` lens read as empty: then keys
   * are only ever ADDED, never unseated — removal is as-of-time, and a cold
   * read once emptied 57 hubs' logs in one restart (2026-09-26).
   */
  function syncMembership(
    holon,
    settings,
    keys,
    rosterKnown = true,
    linked = new Map(),
    memberKeys = []
  ) {
    const hs = projectionHost.instance;
    if (!keys || !hs || !hs.signingEnabled) return;
    const desired = new Map();
    for (const k of keys) if (k !== holonPubkey) desired.set(k, 'member');
    const ambassadorId =
      settings?.admin != null ? String(settings.admin).trim() : '';
    if (ambassadorId) {
      try {
        desired.set(keys.memberPubkey(ambassadorId), 'admin');
      } catch {
        /* no ambassador key */
      }
      // The keys the ambassador linked to themselves are ambassador too (the
      // same rule the bootstrap applies): an ambassador on their own Nostr
      // key seats people from a screen without passing through Telegram.
      for (const k of keys)
        if (k !== holonPubkey && String(byPubkey.get(k)) === ambassadorId)
          desired.set(k, 'admin');
    }
    // Ambassadors of linked dashboard hubs keep their seat (a prune would
    // otherwise unseat them: they are not in the `users` lens).
    for (const [k, role] of linked) desired.set(k, role);
    syncMembersLog(hs, String(holon), desired, { prune: rosterKnown })
      .then(r => {
        if (r.founded)
          console.log(
            `[holosphere] founded ${holon}: membership log signed by the holon key`
          );
        // The roster bridge: this chat's members count in the hubs it is
        // linked to — only where the bot key is already seated as ambassador
        // there, adding only, never founding or pruning.
        if (linked.size && memberKeys.length)
          return bridgeTelegramRoster(hs, String(holon), memberKeys).then(b => {
            if (b.length)
              console.log(
                `[holosphere] ${holon}: members bridged into ${b.join(', ')}`
              );
          });
      })
      .catch(e =>
        console.warn('[holosphere] membership sync failed:', e?.message)
      );
    // Members read the holon's private scopes through their own keys: the
    // audience of every scope the holon key owns is re-synced against the
    // roster just published (see @holons/core/privacy).
    syncPrivacy(hs, String(holon)).catch(e =>
      console.warn('[holosphere] privacy sync failed:', e?.message)
    );
    // The trust anchor and the identity provider readers may believe:
    // written once by the holon key (an ambassador), so a browser folding the
    // claims log counts this bot's kind-31926 attestations and nobody
    // else's. (Readers take these fields from an ambassador's envelope only.)
    const providers = Array.isArray(settings?.identityProviders)
      ? settings.identityProviders
      : [];
    const needsProvider = providerPubkey && !providers.includes(providerPubkey);
    if (
      settings &&
      typeof settings === 'object' &&
      (!settings.holonPubkey || needsProvider)
    ) {
      hs.put(String(holon), 'settings', {
        ...settings,
        id: settings.id ?? String(holon),
        holonPubkey: settings.holonPubkey || holonPubkey,
        ...(needsProvider
          ? { identityProviders: [...providers, providerPubkey] }
          : {}),
      }).catch(e =>
        console.warn(
          '[holosphere] could not record holonPubkey / identityProviders in settings:',
          e?.message
        )
      );
    }
  }

  return {
    async trustedAuthors(holon) {
      // An address (`<holon>/settings`) is not a holon: refreshing it would
      // read lenses that do not exist and found a membership log for it.
      if (holon == null || String(holon).includes('/')) return [holonPubkey];
      const cached = perHolon.get(String(holon));
      if (cached && Date.now() - cached.at < ttlMs) return cached.list;
      const list = await refresh(holon);
      perHolon.set(String(holon), { at: Date.now(), list });
      return list;
    },
    userIdFor: pubkey => byPubkey.get(pubkey),
    /**
     * A gene of `holon` was written or removed: read its purpose again and
     * republish the group state from what it was last built of.
     */
    async genesChanged(holon) {
      if (holon == null || String(holon).includes('/')) return;
      await readAbout(holon);
      const last = lastState.get(String(holon));
      if (last) publishGroupState(holon, last.settings, last.memberIds);
    },
  };
}

/**
 * After this instance writes or removes a gene, the trust cache re-reads the
 * holon's purpose and republishes its group state (the 39000 `about` is the
 * purpose gene). Fire-and-forget: the write is never held up.
 */
function attachGenesHook(instance) {
  if (!instance || instance.__genesHook) return;
  const rawPut = instance.put?.bind(instance);
  const rawDelete = instance.delete?.bind(instance);
  const changed = holon => {
    const p = projectionHost.trust?.genesChanged?.(holon);
    if (p && typeof p.catch === 'function')
      p.catch(e =>
        console.warn('[holosphere] group state after a DNA change:', e?.message)
      );
  };
  if (rawPut)
    instance.put = async (holon, lens, ...rest) => {
      const result = await rawPut(holon, lens, ...rest);
      if (lens === GENES_LENS) changed(holon);
      return result;
    };
  if (rawDelete)
    instance.delete = async (holon, lens, ...rest) => {
      const result = await rawDelete(holon, lens, ...rest);
      if (lens === GENES_LENS) changed(holon);
      return result;
    };
  Object.defineProperty(instance, '__genesHook', { value: true });
}

/** `7d`, `12h`, `30m`, `3600` (seconds) → seconds; undefined when unparsable. */
export function parseDuration(raw) {
  const m = /^\s*(\d+)\s*([smhd]?)\s*$/i.exec(String(raw ?? ''));
  if (!m) return undefined;
  const n = Number(m[1]);
  const unit = { '': 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2].toLowerCase()];
  return n > 0 ? n * unit : undefined;
}

/** The most recent instance, so timezoneFor can read settings without a cycle. */
const projectionHost = {
  instance: null,
  notifier: null,
  privateKey: null,
  trust: null,
};

/**
 * The holon key as a signer, for what the bot publishes on a chat's behalf
 * outside the projection layer (seating a key: the NIP-29 put-user and the
 * group state). Null before the instance exists.
 */
export function holonSigner() {
  return projectionHost.privateKey
    ? signerFromSecretKey(projectionHost.privateKey)
    : null;
}

/**
 * The holon key's secret (hex), for the in-process Holons tools the
 * assistant runs (AIChat.ts) — the same key the bot writes with. Null before
 * the instance exists.
 */
export function holonSecretKey() {
  return projectionHost.privateKey ?? null;
}

/** Test seam: point the projection host at a fake instance (and, optionally, a trust cache). */
export function setProjectionHostForTests(instance, trust = null) {
  projectionHost.instance = instance;
  projectionHost.trust = trust;
  if (instance) attachGenesHook(instance);
}

let linkedKeys = null;

/**
 * Drop the cached linked-key list for a member (or everyone) so the next
 * profile projection attests the new key set at once.
 * @param {string|number} [userId]
 */
export function invalidateLinkedKeys(userId) {
  linkedKeys?.invalidate(userId);
}

/**
 * Best-effort NIP-17 DM to a member's derived key (reminders, need events).
 * The member reads it in any Nostr client holding the key the web login
 * exposes. No relays / no secret / non-numeric id → silently skipped.
 *
 * @param {string|number} userId Telegram user id
 * @param {string} text
 * @param {string} [subject]
 * @returns {Promise<boolean>} whether a wrap was published
 */
export async function notifyNostr(userId, text, subject = 'Holons') {
  const hs = projectionHost.instance;
  const n = projectionHost.notifier;
  if (!hs || !n?.keys || typeof hs.publishNostrEvents !== 'function')
    return false;
  if (userId == null || !/^\d+$/.test(String(userId))) return false;
  if (typeof hs.nostrRelays === 'function' && !hs.nostrRelays().length)
    return false;
  try {
    const publicKey = n.keys.memberPubkey(userId);
    hs.publishNostrEvents(
      wrapDirectMessage(n.holonSk, publicKey, text, subject)
    );
    return true;
  } catch (e) {
    console.warn('[holosphere] nostr DM failed:', e?.message);
    return false;
  }
}

/**
 * Creates a KeyManager instance for per-holon key management.
 *
 * The KeyManager assigns each Telegram holon its own unique keypair,
 * enabling cross-author federation between chats using capability tokens.
 *
 * @param {string} [appName] - Application name (defaults to env HOLONS_APP or 'Holons')
 * @param {Object} [options] - Configuration options
 * @param {string} [options.privateKey] - Override master private key
 * @param {string[]} [options.relays] - Override relay list
 * @param {string} [options.logLevel] - Log level (default: 'INFO')
 * @returns {KeyManager} Configured KeyManager instance
 *
 * @example
 * import { createKeyManager } from './createHoloSphere.js';
 * const keyManager = createKeyManager('MyApp');
 *
 * // Get HoloSphere for a specific holon (creates key if needed)
 * const holosphere = await keyManager.getHolosphere(chatId);
 *
 * // Federate two holons
 * await keyManager.federateHolons(chatA, chatB, 'quests');
 */
export function createKeyManager(appName, options = {}) {
  const resolvedAppName =
    appName || process.env.HOLONS_APP || process.env.APPNAME || 'Holons';

  // Create master HoloSphere (bot's identity)
  const masterHolosphere = createHoloSphere(resolvedAppName, options);

  // Add self-reference for backward compatibility
  masterHolosphere.holosphere = masterHolosphere;

  // Create KeyManager with master holosphere
  const keyManager = new KeyManager(resolvedAppName, masterHolosphere, {
    relays: resolveRelays(options.relays || process.env.HOLOSPHERE_RELAYS),
    logLevel: options.logLevel || 'INFO',
  });

  return keyManager;
}

// (There used to be a `export { createHologram } from 'holosphere'` here.
// `createHologram` is an INSTANCE METHOD on HoloSphere, never a module export,
// so that line made this file unimportable by any real ESM loader — it only
// survived because tsx transpiles to CJS, where a missing named export is
// undefined at runtime instead of a link error. Nothing imported it.)
