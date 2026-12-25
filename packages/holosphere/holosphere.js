/**
 * @module holosphere
 * @version 3.0.0-alpha.1
 * @description Holonic Geospatial Communication Infrastructure
 * @author Roberto Valenti
 * @license AGPL-3.0-or-later
 *
 * Holosphere keeps every record as a signed Nostr event: the relays are the
 * wire and the durable copy, a local event-sourced store (store/) is the
 * cache that makes reads instant and subscriptions fire. See STORE.md and
 * NOSTR-BACKEND.md.
 */

import Ajv2019 from 'ajv/dist/2019.js';
import * as Federation from './federation.js';
import * as SchemaOps from './schema.js';
import * as ContentOps from './content.js';
import * as NodeOps from './node.js';
import * as GlobalOps from './global.js';
import * as HologramOps from './hologram.js';
import * as ComputeOps from './compute.js';
import * as Utils from './utils.js';
import { createStore, createAppendWire, CAPABILITIES_HOLON } from './store/index.js';
import { mayFound } from './genesis.js';
import * as LogOps from './log.js';
import { createSigner, MEMBERSHIP_LENS as MEMBERS_LENS } from './signing.js';
import { isRole, wireRole, GUARDED_LENSES, HOLON_OWNED_GLOBAL_TABLES } from './capabilities.js';
import { createRelayTransport } from './relay-transport.js';
import { createPrivacy, VAULT_LENS } from './privacy.js';
import { generateSecretKey, normalizeSecretKey } from './nostr-events.js';
import { assertRemoteSigner, isRemoteSigner } from './remote-signer.js';

// Named exports (v2-compatible)
import { nostrUtils } from './nostr-utils-shim.js';
import { subscriptions, buildLensPath } from './subscriptions-shim.js';
import { registry } from './registry-shim.js';

const HOLOSPHERE_VERSION = '3.0.0-alpha.2';
const version = HOLOSPHERE_VERSION;

const HOLONS_REGISTRY_TABLE = 'holons_registry';

class HoloSphere {
    /**
     * v2: new HoloSphere({ appName, privateKey, relays, nostr: {…}, store: {…}, signing: {…}, strict })
     * v1: new HoloSphere(appname, strict)
     *
     * With `relays` the relay set is the wire; without, the instance is
     * local-only (offline, tests). With a `privateKey` every write is signed;
     * with relays but no key an ephemeral key is generated (identity does not
     * survive a restart).
     */
    // The third positional slot once took an OpenAI key; it is ignored (AI
    // lives in @holons/core/ai, not the data layer) and kept so the slot
    // after it doesn't shift.
    constructor(appnameOrConfig, strict = false, _unused = null, legacyOptions = undefined) {
        if (typeof appnameOrConfig === 'object' && appnameOrConfig !== null) {
            const config = appnameOrConfig;
            this.config = config;
            this.appname = config.appName || config.appname || 'holosphere';
            this.strict = config.strict || false;
            this._privateKey = config.privateKey ? normalizeSecretKey(config.privateKey) : null;
            // A remote signer (NIP-46 bunker, see remote-signer.js) in place
            // of a key: the secret never enters this process.
            this._remoteSigner = config.signer ? assertRemoteSigner(config.signer) : null;
            if (this._remoteSigner) this._privateKey = null;
            if (config.backend && config.backend !== 'nostr') {
                console.warn(`[holosphere] backend '${config.backend}' is no longer supported — the relay is the wire (or the instance is local-only without relays)`);
            }
            if (config.gunOptions) {
                console.warn('[holosphere] gunOptions are ignored: Gun has been removed (see STORE.md for store options)');
            }
        } else {
            this.appname = appnameOrConfig;
            this.config = { appName: appnameOrConfig };
            this.strict = strict;
            this._privateKey = null;
            this._remoteSigner = null;
            if (legacyOptions && typeof legacyOptions === 'object' && Object.keys(legacyOptions).length) {
                console.warn('[holosphere] the 4th constructor argument (gun options) is ignored: Gun has been removed');
            }
        }
        const cfg = this.config;
        this._relays = [...(cfg.relays || cfg.nostr?.relays || cfg.nostr?.peers || [])]
            .map((r) => String(r).trim()).filter(Boolean);

        if (!this._privateKey && !this._remoteSigner && this._relays.length) {
            this._privateKey = generateSecretKey();
            console.warn('[holosphere] no privateKey configured — generated an ephemeral device key (identity will not survive a restart)');
        }
        this.client = { publicKey: this._remoteSigner ? this._remoteSigner.pubkey : this._privateKey ? this._derivePubKey(this._privateKey) : '' };


        this.validator = new Ajv2019({
            allErrors: true,
            strict: false,
            validateSchema: true
        });

        // The local store (see STORE.md). Adapter defaults to IndexedDB in a
        // browser and memory elsewhere; Node hosts pass `store: { adapter:
        // 'file', dir }` for durability.
        const storeCfg = cfg.store || {};
        this.store = createStore({
            appName: this.appname,
            adapter: storeCfg.adapter,
            dir: storeCfg.dir,
            compactAfter: storeCfg.compactAfter,
            // Which kinds this store consumes. Omitted → the kind-30078
            // envelope alone, which is every lens without a standard codec.
            wire: storeCfg.wire,
        });
        // Who may found which holon (genesis.js): the deployment's Telegram
        // authorities (bot keys) and where an ignored backdated genesis is
        // reported. Every `_members` fold this instance runs reads it.
        this.store.genesisPolicy = {
            authorities: () => this._genesisAuthorities(),
            // Trust on first use only on a COMPLETE view: a reader that folds a
            // holon before its `_members` pull finished (a live event, another
            // relay, a backfill still walking back from the newest page) would
            // otherwise pin whoever it happened to see first, for good.
            mayPin: (holon) => {
                const t = this._relayTransport;
                if (t) return t.isSynced(holon, MEMBERS_LENS);
                return !(this._relays?.length);
            },
            onConflict: typeof cfg.genesis?.onConflict === 'function' ? cfg.genesis.onConflict : null,
        };
        // Append-only lenses (see log.js): every entry its own record on the
        // log kind, never replaced. Registered up front so the transport's
        // filters and the store's decode know them from the first sync.
        for (const lens of storeCfg.appendLenses || cfg.appendLenses || []) this.registerAppendLens(lens);
        // Private scopes (see privacy.js / PRIVACY.md): the keyring that opens
        // sealed content is the store's unseal hook, so every read path sees
        // plaintext it has keys for and locked stubs for the rest.
        this._privacy = createPrivacy(this);
        this.store.setUnseal(this._privacy.unseal);

        this.subscriptions = {};
        this.schemaCache = new Map();
        // Holon-name cache so resolveHologram + getFederated don't refetch
        // `settings/<holon>` for every hologram from the same source.
        this._holonNameCache = new Map();
        // Allowed authors (canWrite + the default enforce read-list)
        this._allowedAuthors = new Set();
        // Live watches held by subscribers: "holon|lens" -> { holon, lens, n, release }
        this._relayWatches = new Map();
        this._closed = false;

        // Signing: every write is a signed event when a key is present.
        this._signer = null;
        this._readSpace = null;
        const signing = cfg.signing || {};
        if (this._privateKey || this._remoteSigner) {
            this._readSpace = this.client.publicKey || this.appname;
            this._signer = createSigner({
                privateKey: this._privateKey,
                remote: this._remoteSigner,
                shadow: signing.shadow,
                enforce: signing.enforce,
                authority: signing.authority,
                vouch: signing.vouch,
                perActorLenses: signing.perActorLenses,
                verbose: signing.verbose,
            });
        }

        // Open the store, then (with relays) bring the transport up. Every
        // read/write path awaits this.
        this._relayTransport = null;
        // A store that cannot open is fatal and the caller's to hear: `ready()`
        // and every read and write reject with it (see `_awaitBackend`) — the
        // alternative is writes that report success and are kept nowhere. A
        // relay transport that cannot start is not: the instance stays local.
        this._initError = null;
        this._ready = this.store.open().then(
            () => {
                if (!this._relays.length) return;
                try { this._startTransport(this._relays); } catch (e) {
                    console.warn('[holosphere] the relay transport did not start — local-only:', e?.message);
                }
            },
            (e) => {
                this._initError = e instanceof Error ? e : new Error(String(e));
                console.warn('[holosphere] init failed:', this._initError.message);
            },
        );
    }

    _startTransport(relays) {
        if (this._relayTransport || this._closed || !relays.length) return;
        const cfg = this.config || {};
        const signing = cfg.signing || {};
        this._relays = [...relays];
        this._relayTransport = createRelayTransport(this, {
            relays,
            privateKey: this._privateKey,
            remoteSigner: this._remoteSigner,
            syncTimeoutMs: cfg.nostr?.syncTimeoutMs,
            pageSize: cfg.nostr?.pageSize,
            freshnessMs: cfg.nostr?.freshnessMs,
            maxConcurrentQueries: cfg.nostr?.maxConcurrentQueries,
            maxFiltersPerReq: cfg.nostr?.maxFiltersPerReq,
            heartbeatMs: cfg.nostr?.heartbeatMs,
            probeTimeoutMs: cfg.nostr?.probeTimeoutMs,
            reopenBackoffMs: cfg.nostr?.reopenBackoffMs,
            verbose: signing.verbose || cfg.nostr?.verbose,
            projections: cfg.nostr?.projections,
            signerFor: cfg.nostr?.signerFor,
            providerKey: cfg.nostr?.providerKey,
            reverseSync: cfg.nostr?.reverseSync,
            trustedAuthors: cfg.nostr?.trustedAuthors,
            reverseLookbackSec: cfg.nostr?.reverseLookbackSec,
            // NIP-42: relays that guard reads/writes get our signed AUTH.
            auth: cfg.nostr?.auth,
            authSigner: cfg.nostr?.authSigner,
            // NIP-43: join those relays with this ticket on first connect.
            claim: cfg.nostr?.claim,
            nip43: cfg.nostr?.nip43,
        });
        // Subscriptions taken before the wire was up hold their watch now.
        for (const w of this._relayWatches.values()) {
            if (!w.release) w.release = this._relayTransport.watch(w.holon, w.lens);
        }
        // Read-list hydration after init settles: goes through the normal read
        // path, so it can pull the saved federation list over the relay.
        Promise.resolve().then(() => this._hydrateReadKeys()).catch(() => { /* nothing saved yet */ });
        // Key grants addressed to this identity arrive as NIP-17 DMs.
        if (cfg.nostr?.grants !== false) this._privacy.startGrants();
    }

    /** Wait for the keys a private lens needs before reading it. */
    _privacyKeys(holon, lens) {
        const p = this._privacy;
        if (!p || !p.wantsKeys(holon, lens)) return Promise.resolve();
        return p.ensureKeys(holon, lens);
    }

    /** Await store + transport init before touching data. */
    async _awaitBackend() {
        await this._ready;
        if (this._initError) {
            throw new Error(`holosphere: the store did not open (${this._initError.message}) — nothing can be read or written`, { cause: this._initError });
        }
    }

    /**
     * Hold (holon, lens) live on the wire until the returned release is
     * called. Subscribers own the live REQ: a read never opens one. Counted
     * per pair, so the transport sees one watch however many subscribers a
     * pair has, and a watch taken before the transport is up is honoured
     * when it starts.
     */
    _relayWatch(holon, lens) {
        if (!lens || holon === CAPABILITIES_HOLON) return () => {};
        const key = `${holon ?? ''}|${lens}`;
        let w = this._relayWatches.get(key);
        if (!w) {
            w = { holon, lens, n: 0, release: null };
            this._relayWatches.set(key, w);
        }
        w.n++;
        if (w.n === 1 && this._relayTransport) w.release = this._relayTransport.watch(holon, lens);
        let done = false;
        return () => {
            if (done) return;
            done = true;
            w.n--;
            if (w.n > 0) return;
            this._relayWatches.delete(key);
            try { w.release?.(); } catch { /* transport gone */ }
            w.release = null;
        };
    }

    /** Catch a (holon, lens) up from the relays (a pull; nothing stays open). */
    _relaySync(holon, lens, { await: awaited = false } = {}) {
        const t = this._relayTransport;
        if (!t || !lens || holon === CAPABILITIES_HOLON) return awaited ? Promise.resolve() : undefined;
        let p = t.ensureSync(holon, lens);
        // The holon's vault is the privacy flag of every lens in it: a read
        // must see the current flag before it shows a thing (a lens locked
        // since the last look hides its plain records). One pull per holon
        // per freshness window, whatever the lens.
        const scoped = holon !== null && holon !== undefined;
        if (this._privacy && scoped && String(lens) !== VAULT_LENS) {
            p = Promise.all([p, t.ensureSync(holon, VAULT_LENS)]);
        }
        // The holon's `_members` log decides who counts — on an enforced read,
        // and for the vault itself (a vault stands only when a member signed
        // it). A cold store that has not seen it yet would otherwise answer
        // "nobody speaks for this holon": an enforced read would show every
        // claim, and a stranger's stale vault would lock the lens so every
        // write throws "no key" before it is stored. So the vault pull brings
        // the roster along. One pull per holon per freshness window.
        const judgesRoles = this._signer?.enforce || (this._privacy && String(lens) === VAULT_LENS);
        if (judgesRoles && scoped && String(lens) !== MEMBERS_LENS) {
            p = Promise.all([p, t.ensureSync(holon, MEMBERS_LENS)]);
        }
        if (awaited) return p.catch(() => { /* relay unreachable — read local */ });
        p.catch(() => { /* fire-and-forget */ });
    }

    /**
     * Resolves once the store is open and the relay transport (if any) is up.
     * @returns {Promise<HoloSphere>}
     */
    async ready() {
        await this._awaitBackend();
        return this;
    }

    // ================================ SCHEMA FUNCTIONS ================================

    async setSchema(lens, schema) {
        return SchemaOps.setSchema(this, lens, schema);
    }

    async getSchema(lens, options = {}) {
        return SchemaOps.getSchema(this, lens, options);
    }

    clearSchemaCache(lens = null) {
        return SchemaOps.clearSchemaCache(this, lens);
    }

    // ================================ CONTENT FUNCTIONS ================================

    /**
     * Stores content in the specified holon and lens.
     *   v1: put(holon, lens, data, password, options)
     *   v2: put(holon, lens, data, { actingAs, … }) or put(holon, lens, data)
     */
    async put(holon, lens, data, passwordOrOptions = null, options = {}) {
        let password = null;
        if (typeof passwordOrOptions === 'object' && passwordOrOptions !== null) {
            options = passwordOrOptions;
            password = options.password || null;
        } else {
            password = passwordOrOptions;
        }
        await this._awaitBackend();
        // Writing implies interest — open the live relay sync for this lens.
        if (!password && !options.local) this._relaySync(holon, lens);
        return ContentOps.put(this, holon, lens, data, password, options);
    }

    /**
     * Retrieves content from the specified holon and lens.
     *   v1: get(holon, lens, key, password, options)
     *   v2: get(holon, lens) or get(holon, lens, key)
     */
    async get(holon, lens, key = null, password = null, options = {}) {
        await this._awaitBackend();
        // Catch this lens up from the relay before reading, so a cold read
        // sees the wire's current state (bounded by the sync timeout).
        if (!password) {
            await this._relaySync(holon, lens, { await: true });
            await this._privacyKeys(holon, lens);
        }
        if (key === null || key === undefined) {
            // v2-style 2-arg call: get entire lens (return first/only item).
            const items = await this.getAll(holon, lens, password, options);
            return items && items.length > 0 ? items[0] : null;
        }
        const raw = await ContentOps.get(this, holon, lens, key, password, options);
        // Private (password) reads bypass the signing layer: the encrypted
        // space is access-controlled by the password itself and never signed.
        const signer = this._signer;
        if (signer && signer.enforce && !password && holon && lens && key && lens !== '_members' && !options._skipAuthorize) {
            if (signer.isPerActor(lens)) {
                return signer.aggregate(this, holon, lens, key);
            }
            const claim = await signer.resolveItem(this, holon, lens, key, { includeDeleted: !!options.includeDeleted });
            if (claim === undefined) return raw;   // nobody speaks for this holon: plain read
            if (claim && options.resolveHolograms !== false && this.isHologram(claim) && !claim._deleted) {
                // The authorized claim is a pointer: resolve it like the plain
                // read does, threading the cycle guard.
                const res = await this.resolveHologramDetailed(claim, {
                    followHolograms: true,
                    visited: options.visited,
                    maxDepth: options.maxDepth || 10,
                    currentDepth: options.currentDepth || 0,
                });
                if (res.status === 'resolved') return res.data;
                if (res.status === 'deleted' && options.includeDeleted) {
                    return { id: claim.id, _deleted: true, _hologram: { isHologram: true, soul: res.soul, deleted: true } };
                }
                return null;
            }
            return claim;
        }
        return raw;
    }

    /**
     * Read a whole lens.
     *
     * `options.includeUnverified` returns a provenance-annotated view:
     * signed/authorized items tagged `_verified: true`, unsigned/untrusted
     * items tagged `_verified: false, _unverified: true` (display only —
     * never trust `_unverified` items for auth/ownership).
     */
    async getAll(holon, lens, password = null, options = {}) {
        await this._awaitBackend();
        if (!password) {
            await this._relaySync(holon, lens, { await: true });
            await this._privacyKeys(holon, lens);
        }
        const items = await ContentOps.getAll(this, holon, lens, password, options);
        const signer = this._signer;
        if (signer && !password && holon && lens && lens !== '_members' && !options._skipAuthorize) {
            if (options.includeUnverified) {
                if (signer.isPerActor(lens)) {
                    const recs = await signer.aggregate(this, holon, lens);
                    return recs.map((r) => ({ ...r, _verified: true }));
                }
                const { items: ok, pending } = await signer.authorizedView(this, holon, lens, items);
                return [
                    ...ok.map((i) => ({ ...i, _verified: true })),
                    ...pending.map((i) => ({ ...i, _verified: false, _unverified: true })),
                ];
            }
            if (signer.enforce) {
                if (signer.isPerActor(lens)) {
                    return signer.aggregate(this, holon, lens);
                }
                const { items: view } = await signer.authorizedView(this, holon, lens, items, {
                    includeDeleted: !!options.includeDeleted,
                });
                return view;
            }
            if (signer.shadow && !options._skipShadow) {
                Promise.resolve()
                    .then(() => signer.shadowCheck(this, holon, lens, items))
                    .catch(() => {});
            }
        }
        return items;
    }

    async parse(rawData) {
        return ContentOps.parse(this, rawData);
    }

    async delete(holon, lens, key, password = null, options = {}) {
        await this._awaitBackend();
        return ContentOps.deleteFunc(this, holon, lens, key, password, options);
    }

    async deleteAll(holon, lens, password = null, options = {}) {
        await this._awaitBackend();
        return ContentOps.deleteAll(this, holon, lens, password, options);
    }

    // ================================ STORE VIEWS ================================

    /**
     * Every holon this instance holds records for, unioned with the global
     * holons registry (`holons_registry`), so a cold client can list holons
     * it has never opened.
     */
    async listHolons() {
        await this._awaitBackend();
        const out = new Set(this.store.listHolons());
        try {
            const entries = await this.getAllGlobal(HOLONS_REGISTRY_TABLE);
            for (const e of entries || []) if (e && e.id != null) out.add(String(e.id));
        } catch { /* no registry */ }
        return Array.from(out);
    }

    /** Lenses this instance holds records for in a holon. */
    listLenses(holon) {
        return this.store.listLenses(holon);
    }

    /** Ids of the live records in a lens (no relay round-trip). */
    listKeys(holon, lens, options = {}) {
        return this.store.listKeys(holon, lens, options);
    }

    /** Souls of the hologram pointers that reference a record. */
    getBacklinks(holon, lens, key) {
        return this.store.getBacklinks(this.store.soulOf(holon, lens, key));
    }

    /** Signed events held locally (oldest first), optionally narrowed. */
    exportEvents(filter = {}) {
        return this.store.exportEvents(filter);
    }

    /**
     * Apply a batch of signed events (signatures verified). With `publish`
     * they are also republished to the relay set — a verbatim migration.
     */
    async importEvents(events, { publish = false } = {}) {
        await this._awaitBackend();
        const result = this.store.importEvents(events);
        if (publish && this._relayTransport) this._relayTransport.publishEvents(events);
        return result;
    }

    // ================================ APPEND-ONLY LOGS ================================
    // See log.js. A log lens keeps every signed entry (regular kind 1808,
    // addressed by event id); what the log MEANS is the reader's reduce.

    /** Carry `lens` on the append-only log kind from now on (idempotent). */
    registerAppendLens(lens) {
        if (!lens || this.store.wire.isAppend?.(lens)) return;
        this.store.wire.register(createAppendWire({ lens, appName: this.appname }));
    }

    /** Is this lens an append-only log? */
    isAppendLens(lens) {
        return !!this.store.wire.isAppend?.(lens);
    }

    /**
     * Append a signed entry with the instance key. `refs` = `{ prev, basis,
     * attests, disputes }` (ids or id arrays). Returns the signed event.
     */
    async append(holon, lens, item, options = {}) {
        await this._awaitBackend();
        this._relaySync(holon, lens);
        return LogOps.append(this, holon, lens, item, options);
    }

    /** Apply + publish a log entry signed elsewhere (e.g. a host signing as a member). */
    async appendSigned(event) {
        await this._awaitBackend();
        return LogOps.appendSigned(this, event);
    }

    /** Every verified entry of a log lens, oldest first (`{ id, pubkey, created_at, refs, item, event }`). */
    async getLog(holon, lens, options = {}) {
        await this._awaitBackend();
        await this._relaySync(holon, lens, { await: true });
        return LogOps.getLog(this, holon, lens, options);
    }

    /** Watch a log lens: ordered replay, then each new entry. Returns the unsubscribe function. */
    subscribeLog(holon, lens, callback, options = {}) {
        this._ready.then(() => this._relaySync(holon, lens)).catch(() => {});
        const release = this._relayWatch(holon, lens);
        let off;
        // A refused subscription (not a log lens, no callback) holds no watch.
        try { off = LogOps.subscribeLog(this, holon, lens, callback, options); } catch (e) { release(); throw e; }
        return () => { release(); off(); };
    }

    // ================================ NODE FUNCTIONS ================================

    async getNode(holon, lens, key) {
        await this._awaitBackend();
        return NodeOps.getNode(this, holon, lens, key);
    }

    async getNodeBySoul(soul) {
        await this._awaitBackend();
        return NodeOps.getNodeBySoul(this, soul);
    }

    async deleteNode(holon, lens, key) {
        await this._awaitBackend();
        return NodeOps.deleteNode(this, holon, lens, key);
    }

    // ================================ GLOBAL FUNCTIONS ================================
    //
    // A "global" is just a holon-less get/put: data at appname/_g/table/key
    // instead of appname/holon/lens/key. Global tables hold infrastructure
    // like the federation config, so they skip signing enforcement.

    async putGlobal(tableName, data, password = null, options = {}) {
        return this.put(null, tableName, data, password, options);
    }

    /** v2-compatible alias for putGlobal (no password param). Contract is
     *  Promise<void> — don't leak put's result object. */
    async writeGlobal(tableName, data, options = {}) {
        await this.put(null, tableName, data, null, options);
    }

    async getGlobal(tableName, key, password = null) {
        return this.get(null, tableName, key, password, { _skipAuthorize: true });
    }

    async getAllGlobal(tableName, password = null) {
        return this.getAll(null, tableName, password, { _skipAuthorize: true });
    }

    async deleteGlobal(tableName, key, password = null) {
        return this.delete(null, tableName, key, password);
    }

    async deleteAllGlobal(tableName, password = null) {
        return this.deleteAll(null, tableName, password);
    }

    /**
     * Subscribe to real-time changes in a global table.
     *   subscribeGlobal(lens, key, callback, options) | subscribeGlobal(lens, callback)
     * Returns synchronously — see {@link subscribe}.
     */
    subscribeGlobal(lens, keyOrCallback, callbackOrOptions, options = {}) {
        let key, callback;
        if (typeof keyOrCallback === 'function') {
            callback = keyOrCallback;
            key = null;
            options = callbackOrOptions || {};
        } else {
            key = keyOrCallback;
            callback = callbackOrOptions;
        }
        this._ready.then(() => this._relaySync(null, lens)).catch(() => {});
        const release = this._relayWatch(null, lens);
        let sub;
        try { sub = GlobalOps.subscribeGlobal(this, lens, key, callback, options); } catch (e) { release(); throw e; }
        const unsubscribe = () => { release(); sub.unsubscribe(); };
        return { unsubscribe, stop: unsubscribe };
    }

    // ================================ REFERENCE FUNCTIONS ================================

    createHologram(holon, lens, data) {
        return HologramOps.createHologram(this, holon, lens, data);
    }

    parseSoulPath(soul) {
        return HologramOps.parseSoulPath(soul);
    }

    isHologram(data) {
        return HologramOps.isHologram(data);
    }

    async resolveHologram(hologram, options = {}) {
        return HologramOps.resolveHologram(this, hologram, options);
    }

    /**
     * Like {@link resolveHologram} but returns a typed
     * `{ status, data, soul, reason }` envelope so callers can distinguish a
     * DELETION (`status: 'deleted'`) from LATENCY (`status: 'unresolved'`).
     */
    async resolveHologramDetailed(hologram, options = {}) {
        return HologramOps.resolveHologramDetailed(this, hologram, options);
    }

    attachHologramMeta(originalData, hologramSoul) {
        return HologramOps.attachHologramMeta(originalData, hologramSoul);
    }

    // ================================ COMPUTE FUNCTIONS ================================

    async computeHierarchy(holon, lens, options, maxLevels = 15, password = null) {
        return ComputeOps.computeHierarchy(this, holon, lens, options, maxLevels, password);
    }

    async compute(holon, lens, options, password = null) {
        return ComputeOps.compute(this, holon, lens, options, password);
    }

    async upcast(holon, lens, content, maxLevels = 15) {
        return ComputeOps.upcast(this, holon, lens, content, maxLevels);
    }

    async propagate(holon, lens, data, options = {}) {
        return Federation.propagate(this, holon, lens, data, options);
    }

    /**
     * Retract a record (or every record this holon propagated, when `key` is
     * null) from the parent hexagons `propagate` copied it to.
     */
    async propagateDeletion(holon, lens, key = null, options = {}) {
        return Federation.propagateDeletion(this, holon, lens, key, options);
    }

    /**
     * Place a record on every H3-cell partner this holon sends `lens` to, and
     * let each cell carry it up its configured scalespace reach. Called
     * automatically after an ordinary `put`; exposed for backfills, which need
     * to await the result.
     */
    async maybeMirrorToHexPartners(holon, lens, data) {
        return Federation.maybeMirrorToHexPartners(this, holon, lens, data);
    }

    /** The retraction half of {@link maybeMirrorToHexPartners}. */
    async retractFromHexPartners(holon, lens, key = null) {
        return Federation.retractFromHexPartners(this, holon, lens, key);
    }

    async getHolon(lat, lng, resolution) {
        return Utils.getHolon(lat, lng, resolution);
    }

    getScalespace(lat, lng) {
        return Utils.getScalespace(lat, lng);
    }

    getHolonScalespace(holon) {
        return Utils.getHolonScalespace(holon);
    }

    /**
     * Subscribe to real-time changes for a holon/lens.
     *
     * Synchronous return: `{ unsubscribe: () => void }`. Every subscriber
     * gets the current snapshot replayed, then one callback per change.
     */
    subscribe(holon, lens, callback, options = {}) {
        this._ready
            .then(() => this._relaySync(holon, lens, { await: true }))
            .then(() => this._privacyKeys(holon, lens))
            .catch(() => {});
        const release = this._relayWatch(holon, lens);
        let sub;
        try { sub = this._subscribeStore(holon, lens, callback, options); } catch (e) { release(); throw e; }
        return { unsubscribe: () => { release(); sub.unsubscribe(); } };
    }

    /** The store-fed subscription behind `subscribe` (no wire concerns). */
    _subscribeStore(holon, lens, callback, options = {}) {
        const signer = this._signer;
        const annotate = !!options.includeUnverified;
        // In enforce mode, resolve each update through the signing layer so
        // subscribers see the authorized value (or null when an update isn't
        // from a trusted, valid signature, or the item was deleted) —
        // symmetric with get/getAll. With `includeUnverified`, unsigned/
        // untrusted updates are surfaced tagged `_unverified` instead of
        // dropped (display-only). The record and its envelope land in the
        // store together, so a resolve is never a race against the write.
        if (signer && holon && lens !== '_members' && (signer.enforce || annotate)) {
            const self = this;
            let active = true;
            const resolved = async (raw, key) => {
                const id = key ?? raw?.id;
                if (id == null || !active) return;
                try {
                    if (signer.isPerActor(lens)) {
                        const agg = await signer.aggregate(self, holon, lens, id);
                        if (active) callback(agg, id);
                        return;
                    }
                    let verified = await signer.resolveItem(self, holon, lens, id);
                    if (verified === undefined) {
                        // Nobody speaks for this holon: the plain update stands.
                        if (active) callback(raw && raw._deleted ? null : (annotate && raw ? { ...raw, _verified: true } : raw), id);
                        return;
                    }
                    if (verified && self.isHologram(verified) && !verified._deleted) {
                        // Utils.subscribe already resolved this pointer for us.
                        if (raw && raw._hologram?.soul === verified.soul) verified = raw;
                        else {
                            const res = await self.resolveHologramDetailed(verified, { followHolograms: true });
                            verified = res.status === 'resolved' ? res.data : null;
                        }
                    }
                    if (!active) return;
                    if (verified) {
                        callback(annotate ? { ...verified, _verified: true } : verified, id);
                    } else if (raw && !raw._deleted) {
                        callback(annotate ? { ...raw, _verified: false, _unverified: true } : null, id);
                    } else {
                        callback(null, id); // genuine tombstone/delete/absent
                    }
                } catch { /* ignore */ }
            };
            const sub = Utils.subscribe(this, holon, lens, resolved, { includeDeletes: true });
            return { unsubscribe: () => { active = false; sub.unsubscribe(); } };
        }
        return Utils.subscribe(this, holon, lens, callback, options);
    }

    /** @deprecated no-op: the store's change feed notifies subscribers. */
    notifySubscribers(data) {
        return Utils.notifySubscribers(this, data);
    }

    /** Re-pull every watched lens, mark the rest stale and resend the outbox (e.g. from an `online` handler). */
    async resyncSubscriptions() {
        await this._awaitBackend();
        if (this._relayTransport) await this._relayTransport.resync();
    }

    /**
     * Events this instance published that not every relay has acknowledged
     * yet (oldest first). Empty when every write has reached the wire; the
     * transport keeps resending these on reconnect, wake and a backoff timer.
     */
    async getOutbox() {
        await this._awaitBackend();
        return this.store.outboxList();
    }

    /** Resend the outbox now; resolves to how many events every relay now holds. */
    async flushOutbox() {
        await this._awaitBackend();
        return this._relayTransport ? this._relayTransport.flushOutbox() : 0;
    }

    /**
     * Resolve a holon's display name from its `settings/<holon>` record.
     * Cached per-instance. Returns `null` when no name is set.
     */
    async getHolonName(holonId) {
        if (!holonId) return null;
        const key = String(holonId);
        if (this._holonNameCache.has(key)) return this._holonNameCache.get(key);
        try {
            const settings = await this.get(key, 'settings', key);
            let name = null;
            if (settings) {
                if (Array.isArray(settings)) {
                    const found = settings.find(s => s && typeof s.name === 'string' && s.name.trim() !== '');
                    name = found ? found.name : null;
                } else if (typeof settings.name === 'string' && settings.name.trim() !== '') {
                    name = settings.name;
                }
            }
            this._holonNameCache.set(key, name);
            return name;
        } catch {
            this._holonNameCache.set(key, null);
            return null;
        }
    }

    generateId() {
        return Utils.generateId();
    }

    // ================================ FEDERATION FUNCTIONS ================================

    async federate(holonId1, holonId2, password1 = null, password2 = null, bidirectional = true, lensConfig = {}) {
        return Federation.federate(this, holonId1, holonId2, password1, password2, bidirectional, lensConfig);
    }

    /**
     * Convenience wrapper around federate() for the common bidirectional case.
     */
    async federateHolon(sourceHolon, targetHolon, options = {}) {
        const lensConfig = options.lensConfig || {};
        const inbound  = Array.isArray(lensConfig.inbound)  ? lensConfig.inbound  : [];
        const outbound = Array.isArray(lensConfig.outbound) ? lensConfig.outbound : [];

        const ok = await Federation.federate(this, sourceHolon, targetHolon, null, null, true, {
            inbound,
            outbound,
            // Scalespace reach for an H3-cell partner. Rebuilding the config
            // field-by-field is what keeps a caller's stray keys out of the
            // record, so a new one has to be named here to survive.
            hops: lensConfig.hops
        });

        if (ok && options.partnerName) {
            try {
                const fedInfo = await this.getFederation(sourceHolon);
                // Only onto the holon's real record: the empty one a holon
                // without a (counted) record reads as has no id, and saving
                // it would file a stray record under a generated one.
                if (fedInfo && fedInfo.id) {
                    if (!fedInfo.partnerNames) fedInfo.partnerNames = {};
                    fedInfo.partnerNames[targetHolon] = options.partnerName;
                    await this.putGlobal('federation', fedInfo);
                }
            } catch (e) {
                console.warn('Failed to store partner name:', e.message);
            }
        }

        return ok;
    }

    async unfederateHolon(sourceHolon, targetHolon) {
        return Federation.unfederate(this, sourceHolon, targetHolon, null, null);
    }

    async subscribeFederation(holonId, password, callback, options = {}) {
        return Federation.subscribeFederation(this, holonId, password, callback, options);
    }

    /**
     * Gets federation info for a holon (v2-compatible shape).
     */
    async getFederation(holonId, password = null) {
        const result = await Federation.getFederation(this, holonId, password);
        if (!result) return { federated: [], inbound: [], outbound: [], lensConfig: {}, partnerNames: {} };
        if (!result.federated) result.federated = result.federation || [];
        if (!result.partnerNames) result.partnerNames = {};
        if (!result.lensConfig) result.lensConfig = {};
        return result;
    }

    /**
     * The federation record with its standing: what counts (`record`), the
     * plain last-writer-wins record (`raw`) and whether `record` is an
     * ambassador's (`endorsed`). See federation.js `federationStanding`.
     */
    async getFederationStanding(holonId, password = null) {
        return Federation.federationStanding(this, holonId, password);
    }

    async getFederatedConfig(holonId, targetHolonId, password = null) {
        return Federation.getFederatedConfig(this, holonId, targetHolonId, password);
    }

    async unfederate(holonId1, holonId2, password1, password2 = null, bidirectional = true) {
        return await Federation.unfederate(this, holonId1, holonId2, password1, password2, bidirectional);
    }

    async removeNotify(holonId1, holonId2, password1 = null) {
        try {
            return await Federation.removeNotify(this, holonId1, holonId2, password1);
        } catch (error) {
            console.error('HoloSphere.removeNotify failed:', error);
            throw error;
        }
    }

    async getFederated(holon, lens, options = {}) {
        return Federation.getFederated(this, holon, lens, options);
    }

    /**
     * Live federated read — the streaming equivalent of {@link getFederated}.
     */
    subscribeFederated(holon, lens, callback, options = {}) {
        return Federation.subscribeFederated(this, holon, lens, callback, options);
    }

    async federateMessage(originalChatId, messageId, federatedChatId, federatedMessageId, type = 'generic') {
        return Federation.federateMessage(this, originalChatId, messageId, federatedChatId, federatedMessageId, type);
    }

    async getFederatedMessages(originalChatId, messageId) {
        return Federation.getFederatedMessages(this, originalChatId, messageId);
    }

    async updateFederatedMessages(originalChatId, messageId, updateCallback) {
        return Federation.updateFederatedMessages(this, originalChatId, messageId, updateCallback);
    }

    async resetFederation(holonId, password = null) {
        return Federation.resetFederation(this, holonId, password);
    }

    // ================================ AUTHORIZATION FUNCTIONS ================================

    /**
     * Check if a public key can write to a holon/lens.
     * @returns {Promise<{ canWrite: boolean, reason: string, accessType: string }>}
     */
    async canWrite(holonId, lensName, actingAs, options = {}) {
        if (actingAs === this.client?.publicKey || actingAs === holonId) {
            return { canWrite: true, reason: 'owner', accessType: 'owner' };
        }
        if (this._allowedAuthors.has(actingAs)) {
            return { canWrite: true, reason: 'allowed_author', accessType: 'allowed' };
        }
        try {
            const fed = await Federation.getFederation(this, holonId);
            if (fed && fed.federation && fed.federation.includes(actingAs)) {
                return { canWrite: true, reason: 'federated', accessType: 'federation' };
            }
        } catch (e) { /* ignore */ }
        return { canWrite: false, reason: 'not_authorized', accessType: 'none' };
    }

    addAllowedAuthor(pubkey) {
        this._allowedAuthors.add(pubkey);
    }

    removeAllowedAuthor(pubkey) {
        this._allowedAuthors.delete(pubkey);
    }

    listAllowedAuthors() {
        return Array.from(this._allowedAuthors);
    }

    // ================================ SIGNING ================================
    //
    // Every write is a signed NIP-01 event when the instance has a key. The
    // modes below only change how READS treat those signatures. See SIGNING.md.

    /**
     * (Re)configure signing: shadow / enforce / per-actor lenses / read keys.
     * Pass `privateKey` to sign with a different identity; pass `relays` to
     * bring the relay transport up on an instance created without them.
     * @returns {Promise<object>} the signer
     */
    async enableSigning(opts = {}) {
        await this._awaitBackend();
        // `opts.signer`: a remote signer; otherwise a key, else what we hold.
        const remote = opts.signer ? assertRemoteSigner(opts.signer)
            : opts.privateKey ? null : this._remoteSigner;
        const privateKey = remote ? null : (opts.privateKey ? normalizeSecretKey(opts.privateKey) : this._privateKey);
        if (!privateKey && !remote) throw new Error('enableSigning: a privateKey is required');
        if (remote && remote !== this._remoteSigner) {
            this._remoteSigner = remote;
            this._privateKey = null;
            this.client = { publicKey: remote.pubkey };
        }
        if (opts.privateKey && privateKey !== this._privateKey) {
            this._privateKey = privateKey;
            this._remoteSigner = null;
            this.client = { publicKey: this._derivePubKey(privateKey) };
        }
        // Your read-list lives under your "read space" (default: your own key).
        // Hydrate it from the SAVED federation list, then add any explicit seeds.
        this._readSpace = opts.federationSpace || this.client?.publicKey || this.appname;
        await this._hydrateReadKeys();
        if (Array.isArray(opts.readKeys)) opts.readKeys.forEach((k) => this._addReadKeyLocal(k));
        const prev = this._signer;
        // The configured read modes survive a re-login: a session key adopted
        // on a kiosk must not silently drop the enforcement its instance was
        // built with. Explicit options still win.
        const base = (this.config && this.config.signing) || {};
        this._signer = createSigner({
            privateKey,
            remote,
            verbose: opts.verbose ?? base.verbose,
            shadow: opts.shadow ?? base.shadow,
            enforce: opts.enforce ?? base.enforce,
            authority: opts.authority ?? base.authority,
            vouch: opts.vouch ?? base.vouch,
            perActorLenses: opts.perActorLenses ?? prev?.getPerActorLenses?.() ?? base.perActorLenses ?? [],
        });
        // A transport already up was started with whatever key the instance had
        // then (an ephemeral device key, the previous login): it signs as the
        // identity that is signing in now.
        this._relayTransport?.setIdentity({ privateKey, remoteSigner: remote });
        const relays = (opts.relays || []).map((r) => String(r).trim()).filter(Boolean);
        if (relays.length && !this._relayTransport) {
            const cfg = this.config || {};
            this.config = {
                ...cfg,
                nostr: {
                    ...(cfg.nostr || {}),
                    projections: opts.projections ?? cfg.nostr?.projections,
                    signerFor: opts.signerFor ?? cfg.nostr?.signerFor,
                    providerKey: opts.providerKey ?? cfg.nostr?.providerKey,
                    reverseSync: opts.reverseSync ?? cfg.nostr?.reverseSync,
                    trustedAuthors: opts.trustedAuthors ?? cfg.nostr?.trustedAuthors,
                    reverseLookbackSec: opts.reverseLookbackSec ?? cfg.nostr?.reverseLookbackSec,
                },
            };
            this._startTransport(relays);
        }
        return this._signer;
    }

    /**
     * Publish already-signed Nostr events of any kind on the relay set. No-op
     * without relays. Used for group state (NIP-29), gift wraps (NIP-17) and
     * other events the host builds itself.
     */
    publishNostrEvents(events) {
        this._awaitBackend().then(() => {
            if (this._relayTransport) return this._relayTransport.publishEvents(events);
        }).catch(() => {});
    }

    /**
     * One bounded relay query (any kinds) on the relay set, closed on EOSE and
     * run through the transport's REQ budget. `[]` when local-only or closed.
     * For reads of standard kinds that are not carried on a lens — a person's
     * kind-0 profile, say — where a live REQ would be wasted.
     */
    async queryNostr(filter) {
        await this._awaitBackend();
        if (this._closed || !this._relayTransport || !filter) return [];
        try { return (await this._relayTransport.query(filter)) || []; } catch { return []; }
    }

    /** Raw live REQ on the relay set; returns a close function. */
    subscribeNostr(filter, onevent) {
        let close = null;
        let stopped = false;
        this._awaitBackend().then(() => {
            if (stopped) return;
            if (this._relayTransport) close = this._relayTransport.subscribeRaw(filter, onevent);
        }).catch(() => {});
        return () => { stopped = true; try { close?.(); } catch { /* ignore */ } };
    }

    /**
     * NIP-43: join the relays this instance authenticates to (that advertise
     * NIP-43) with a ticket `{ claim, proof? }` — see relay-access.js. One
     * `{ relay, ok, message }` per such relay; `[]` when local-only.
     */
    async joinRelays(ticket) {
        await this._awaitBackend();
        if (this._closed || !this._relayTransport) return [];
        return this._relayTransport.joinRelays(ticket);
    }

    /** NIP-43: ask those relays to revoke this key's access. */
    async leaveRelays() {
        await this._awaitBackend();
        if (this._closed || !this._relayTransport) return [];
        return this._relayTransport.leaveRelays();
    }

    /** NIP-43: a fresh claim (kind 28935) from a relay that mints one for this key; null when none does. */
    async requestRelayClaim(opts = {}) {
        await this._awaitBackend();
        if (this._closed || !this._relayTransport) return null;
        return this._relayTransport.requestClaim(opts);
    }

    /** Relay URLs of the wire ([] when local-only). */
    nostrRelays() {
        if (this._relayTransport) return [...this._relayTransport.relays];
        return [...this._relays];
    }

    /**
     * Stop signing (writes become raw, local-only records). The relay
     * transport stops signing with it: it was started with a key of its own
     * copy, and would otherwise keep publishing under an identity that left.
     */
    disableSigning() {
        try { this._signer?.close(); } catch { /* ignore */ }
        this._signer = null;
        try { this._relayTransport?.setIdentity({}); } catch { /* transport gone */ }
    }

    /**
     * Log in as a signing identity: every subsequent put/delete is signed
     * with it. If already signed in, switches identity cleanly.
     * @returns {Promise<{pubkey:string, signer:object}>}
     */
    async login(privateKey, opts = {}) {
        if (!privateKey) throw new Error('login: a privateKey is required');
        if (isRemoteSigner(privateKey)) {
            // A remote signer (NIP-46): sign as it; no key enters this process.
            const remote = assertRemoteSigner(privateKey);
            if (this._signer) this.disableSigning();
            this._privateKey = null;
            this._remoteSigner = remote;
            this.client = { publicKey: remote.pubkey };
            const signer = await this.enableSigning({ ...opts, signer: remote });
            await this._privacy.reload();
            return { pubkey: this.client.publicKey, signer };
        }
        privateKey = normalizeSecretKey(privateKey);
        if (this._signer) this.disableSigning();
        this._privateKey = privateKey;
        this._remoteSigner = null;
        this.client = { publicKey: this._derivePubKey(privateKey) };
        const signer = await this.enableSigning({ ...opts, privateKey });
        await this._privacy.reload();
        return { pubkey: this.client.publicKey, signer };
    }

    /**
     * Log out: stop signing and clear the active signing identity. Sealed
     * records lock again; the returned promise resolves once the store has
     * been compacted without their plaintext.
     */
    logout() {
        this.disableSigning();
        this._privateKey = null;
        this._remoteSigner = null;
        this.client = { publicKey: '' };
        return this._privacy.clear();
    }

    // ================================ PRIVACY ================================

    /** The privacy layer: vaults, keyring, grants (see PRIVACY.md). */
    get privacy() {
        return this._privacy;
    }

    /** Is this address private — the lens as a whole, or this one item? */
    isPrivate(holon, lens, item) {
        return this._privacy.isPrivate(holon, lens, item);
    }

    /**
     * The keys that found Telegram-born holons (`config.genesis.authorities`),
     * plus this instance's own key once any are named — a bot reads its own
     * founding. Empty: Telegram ids are open (pinned on first use).
     */
    _genesisAuthorities() {
        const named = Array.isArray(this.config?.genesis?.authorities) ? this.config.genesis.authorities : [];
        const keys = named.map((k) => String(k).trim().toLowerCase()).filter((k) => /^[0-9a-f]{64}$/.test(k));
        if (keys.length && this.currentPubkey) keys.push(String(this.currentPubkey).toLowerCase());
        return keys;
    }

    get currentPubkey() {
        return this.client?.publicKey || '';
    }

    get loggedIn() {
        return this._signer !== null && !!this.client?.publicKey;
    }

    _derivePubKey(privateKey) {
        try {
            return nostrUtils.getPublicKeyFromBytes
                ? nostrUtils.getPublicKeyFromBytes(privateKey)
                : nostrUtils.getPublicKey(
                    typeof privateKey === 'string'
                        ? privateKey
                        : nostrUtils.bytesToHex(privateKey)
                  );
        } catch (e) {
            console.warn('failed to derive public key:', e?.message);
            return '';
        }
    }

    get signingEnabled() {
        return this._signer !== null;
    }

    get enforceActive() {
        return !!this._signer?.enforce;
    }

    /** @deprecated relays belong to the transport — see nostrRelays(). */
    getSigningRelays() {
        return this.nostrRelays();
    }

    /** @deprecated relays are fixed at construction. */
    setSigningRelays() {
        console.warn('[holosphere] setSigningRelays is a no-op: relays are configured at construction');
    }

    /**
     * Shadow audit a lens: classify every item against its signed claims.
     * Output of the lens is unchanged.
     */
    async auditLens(holon, lens) {
        if (!this._signer) throw new Error('auditLens: signing not enabled');
        const items = await this.getAll(holon, lens, null, { _skipShadow: true });
        return this._signer.shadowCheck(this, holon, lens, items);
    }

    getShadowReport() {
        return this._signer ? this._signer.getReport() : null;
    }

    resetShadowReport() {
        this._signer?.resetReport();
    }

    // -------- Per-author aggregate (signed, filterable collaborative state) --------

    async aggregate(holon, lens, subject = null) {
        if (!this._signer) throw new Error('aggregate: signing not enabled');
        await this._awaitBackend();
        await this._relaySync(holon, lens, { await: true });
        return this._signer.aggregate(this, holon, lens, subject);
    }

    /** Mark a lens as per-author, so enforce-mode `getAll` aggregates it. */
    setPerActorLens(lens) {
        if (!this._signer) throw new Error('setPerActorLens: signing not enabled');
        this._signer.addPerActorLens(lens);
    }

    // -------- Federation read-list (default authorized read) --------

    _addReadKeyLocal(key) {
        const hex = (nostrUtils.parseNpubOrHex && nostrUtils.parseNpubOrHex(key)) || key;
        if (hex) this._allowedAuthors.add(hex);
        return hex;
    }

    async _hydrateReadKeys() {
        if (!this._readSpace) return;
        try {
            const fed = await this.getFederation(this._readSpace);
            const list = (fed && (fed.federated || fed.federation)) || [];
            for (const k of list) this._addReadKeyLocal(k);
        } catch { /* nothing federated yet */ }
    }

    /** Trust a key (npub or hex): add it to your read-set AND your saved federation list. */
    async addReadKey(key) {
        const hex = this._addReadKeyLocal(key);
        if (this._readSpace && hex && hex !== this.client?.publicKey) {
            try { await this.federate(this._readSpace, hex, null, null, false); } catch { /* best-effort persist */ }
        }
        return hex;
    }

    /** Stop trusting a key: remove from the read-set AND your saved federation. */
    async removeReadKey(key) {
        const hex = (nostrUtils.parseNpubOrHex && nostrUtils.parseNpubOrHex(key)) || key;
        this._allowedAuthors.delete(hex);
        // One-sided, like `addReadKey`: your read-list is yours. Rewriting the
        // other key's federation record too would sign a change to THEIR list.
        if (this._readSpace && hex) { try { await this.unfederate(this._readSpace, hex, null, null, false); } catch { /* ignore */ } }
    }

    async refreshReadKeys() {
        await this._hydrateReadKeys();
        return this.getReadKeys();
    }

    /** Your effective read-list: your own key + your saved federation list. */
    getReadKeys() {
        const own = this.client?.publicKey;
        return [...(own ? [own] : []), ...this._allowedAuthors];
    }

    // -------- Membership (`enforce: 'membership'` holon-authority mode) --------

    /**
     * Pin who founded an `open`-class holon in this reader's store, over its
     * trust-on-first-use pin (genesis.js). Ids that name their founder
     * (personal, self-certifying, Telegram with authorities) ignore pins.
     */
    async setGenesis(holon, pubkey) {
        if (!this._signer) throw new Error('setGenesis: signing not enabled');
        await this._awaitBackend();
        this._signer.pinGenesis(this, holon, pubkey);
    }

    /** Found a holon: self-signed genesis making the local key the first ambassador. */
    async foundHolon(holon, opts = {}) {
        if (!this._signer) throw new Error('foundHolon: signing not enabled');
        await this._awaitBackend();
        if (!mayFound(String(holon), this._signer.pubkey, { authorities: this._genesisAuthorities() })) {
            throw new Error(`foundHolon: this key may not found ${holon} (see GENESIS.md)`);
        }
        // The founder is the first one this reader knows of, unless it already pinned another.
        if (!this.store.getGenesisPin(String(holon))) this._signer.pinGenesis(this, holon, this._signer.pubkey);
        await this._signer.signAndStore(this, holon, '_members', { id: 'genesis', op: 'genesis', role: 'admin' }, { at: opts.at });
        this._relaySync(holon, '_members');
        return this._signer.pubkey;
    }

    /**
     * The lenses an op that removes or re-seats a key may say it looked
     * through (`seen`): the log itself and the admin-only records — each one
     * only when this instance holds a relay's answer for it (all of them on a
     * local-only instance, whose store is the whole truth). Readers void what
     * the key dates before the op and the op does not name; an op that could
     * not look says nothing, and voids nothing.
     */
    async _lookedThrough(holon) {
        const lenses = [
            [holon, MEMBERS_LENS], [holon, 'settings'],
            ...GUARDED_LENSES.map((lens) => [holon, lens]),
            ...HOLON_OWNED_GLOBAL_TABLES.map((table) => [null, table]),
        ];
        const t = this._relayTransport;
        if (!t) return lenses.map(([, lens]) => lens);
        await Promise.all(lenses.map(([h, lens]) => this._relaySync(h, lens, { await: true })));
        return lenses.filter(([h, lens]) => t.isSynced(h, lens)).map(([, lens]) => lens);
    }

    /** Add a member (only effective if the local key is an ambassador of the holon). */
    async addMember(holon, pubkey, role = 'member', opts = {}) {
        if (!this._signer) throw new Error('addMember: signing not enabled');
        await this._awaitBackend();
        const at = opts.at;
        // The op carries the coarse role every reader folds, plus the finer
        // rank when there is one (capabilities.js): an older reader sees an
        // owner as an ambassador and a guest as a member.
        const coarse = wireRole(role) || 'member';
        const op = { id: `add:${pubkey}:${at ?? Date.now()}`, op: 'add', pubkey, role: coarse };
        if (isRole(role) && role !== coarse) op.rank = role;
        // Re-seating a seated key may be a demotion: it says what it saw, like a removal.
        const seated = (await this._signer.resolveMembership(this, holon)).currentRanks().has(String(pubkey).toLowerCase());
        if (seated) op.seen = await this._lookedThrough(holon);
        await this._signer.signAndStore(this, holon, '_members', op, { at });
    }

    /** Remove a member (only effective if the local key is an ambassador). */
    async removeMember(holon, pubkey, opts = {}) {
        if (!this._signer) throw new Error('removeMember: signing not enabled');
        await this._awaitBackend();
        const at = opts.at;
        const seen = await this._lookedThrough(holon);
        await this._signer.signAndStore(this, holon, '_members', { id: `remove:${pubkey}:${at ?? Date.now()}`, op: 'remove', pubkey, seen }, { at });
    }

    /** Current authorized members → Map(pubkey -> role). */
    async getMembers(holon) {
        if (!this._signer) throw new Error('getMembers: signing not enabled');
        await this._awaitBackend();
        await this._relaySync(holon, '_members', { await: true });
        const tl = await this._signer.resolveMembership(this, holon);
        return tl.currentMembers();
    }

    /** Current authorized members → Map(pubkey -> rank: owner … viewer). */
    async getMemberRanks(holon) {
        if (!this._signer) throw new Error('getMemberRanks: signing not enabled');
        await this._awaitBackend();
        await this._relaySync(holon, '_members', { await: true });
        const tl = await this._signer.resolveMembership(this, holon);
        return tl.currentRanks();
    }

    /** Items present in the lens but NOT backed by an authorized signature. */
    async getPending(holon, lens) {
        if (!this._signer) throw new Error('getPending: signing not enabled');
        const items = await this.getAll(holon, lens, null, { _skipAuthorize: true });
        const { pending } = await this._signer.authorizedView(this, holon, lens, items);
        return pending;
    }

    // ================================ LIFECYCLE ================================

    /**
     * Close the instance. Writes not yet taken by a relay get `drainMs`
     * (default 5 s) to get there first; `close({ drainMs: 0 })` skips the wait.
     */
    async close({ drainMs } = {}) {
        // Drain before anything is marked closed: the outbox lives in the store.
        try { await this._relayTransport?.close({ drainMs }); } catch { /* ignore */ }
        this._closed = true;
        try { this._privacy?.stop(); } catch { /* ignore */ }
        this._relayTransport = null;
        return Utils.close(this);
    }

    getVersion() {
        return HOLOSPHERE_VERSION;
    }
}

export default HoloSphere;
export { HoloSphere, nostrUtils, subscriptions, buildLensPath, registry, version };
