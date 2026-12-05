/**
 * Federation functionality for HoloSphere
 * Provides methods for creating, managing, and using federated spaces
 */

import * as h3 from 'h3-js';
import { parseSoulPath } from './hologram.js';

/** Largest scalespace reach: res 15 → res 0 is 15 climbs. */
export const MAX_HOPS = 15;

/**
 * Does the deployment's publication policy allow this kind of cross-holon
 * fan-out? `config.publication = { federation, h3 }`; anything not set to
 * `false` is allowed, so a community deployment is unchanged. An
 * organisation edition turns both off unless an admin enables them:
 *   federation — links between holons and the fan-out to partners
 *   h3         — scalespace: parent-hexagon climbs and home-hex mirrors
 */
export function publicationAllows(holosphere, what) {
    return holosphere?.config?.publication?.[what] !== false;
}

/**
 * Coerce a stored/passed `hops` into `0..MAX_HOPS`. Anything unparseable reads
 * as 0 — "flat write at the partner", the behaviour every non-cell partner has.
 */
export function normalizeHops(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.min(MAX_HOPS, Math.max(0, Math.floor(n)));
}

/**
 * Is `id` an H3 cell, i.e. a holon that HAS a scalespace to climb?
 *
 * Deliberately the same shape test `parentHexagonsFor` applies, so a partner
 * this says yes to is a partner that walk can actually produce parents for.
 */
export function isHexHolon(id) {
    if (!(typeof id === 'string' && /^[8][0-9A-Fa-f]+$/.test(id) && id.length >= 15)) return false;
    try {
        const res = h3.getResolution(id);
        return res >= 0 && res <= MAX_HOPS;
    } catch {
        return false;
    }
}

/**
 * Outbound partners of `fedInfo` that are H3 cells configured to carry `lens`
 * up the scalespace — the set the automatic home-hex mirror writes to.
 *
 * @returns {Array<{cell: string, hops: number}>}
 */
export function hexPartnersFor(fedInfo, lens, holon) {
    if (!fedInfo || !Array.isArray(fedInfo.outbound)) return [];
    const lensConfig = fedInfo.lensConfig || {};
    const out = [];
    for (const space of fedInfo.outbound) {
        if (String(space) === String(holon)) continue;
        if (!isHexHolon(space)) continue;
        const cfg = lensConfig[space];
        const outbound = Array.isArray(cfg?.outbound) ? cfg.outbound : [];
        if (!outbound.includes(lens) && !outbound.includes('*')) continue;
        const hops = normalizeHops(cfg?.hops);
        if (hops <= 0) continue;
        out.push({ cell: space, hops });
    }
    return out;
}

// Federation-config read cache. `maybeMirrorToHexPartners` runs after EVERY
// ordinary put, so it must not cost a store read each time; a short TTL plus
// explicit invalidation on federate/unfederate keeps it a Map lookup. Only the
// automatic mirror path reads through this — propagate/getFederated still read
// live, because they are already per-call and must not act on a stale config.
const FED_CACHE_TTL_MS = 30_000;

export function invalidateFederationCache(holosphere, spaceId) {
    const cache = holosphere?._fedConfigCache;
    if (!cache) return;
    if (spaceId) cache.delete(String(spaceId));
    else cache.clear();
}

async function getFederationCached(holosphere, spaceId) {
    if (!holosphere._fedConfigCache) holosphere._fedConfigCache = new Map();
    const cache = holosphere._fedConfigCache;
    const key = String(spaceId);
    const hit = cache.get(key);
    const now = Date.now();
    if (hit && now - hit.at < FED_CACHE_TTL_MS) return hit.value;
    let value = null;
    try {
        value = await getFederation(holosphere, spaceId);
    } catch {
        value = null;
    }
    cache.set(key, { value, at: now });
    // The cache is keyed by holon and only holds federation configs, but an
    // app writing to thousands of holons should not grow it without bound.
    if (cache.size > 1000) {
        for (const [k, v] of cache) { if (now - v.at >= FED_CACHE_TTL_MS) cache.delete(k); }
    }
    return value;
}

/**
 * Look up a holon's display name from its `settings` lens.
 *
 * Returns the `name` field of the holon's settings document, or null if
 * settings are missing or unnamed. Callers should fall back to the bare
 * holon id when this returns null.
 *
 * @param {HoloSphere} holosphere
 * @param {string} space - holon id
 * @returns {Promise<string|null>}
 */
async function getHolonName(holosphere, space) {
    if (!holosphere || !space) return null;
    try {
        const settings = await holosphere.get(space, 'settings', space);
        if (!settings) return null;
        if (Array.isArray(settings)) {
            const found = settings.find(s => s && typeof s.name === 'string' && s.name.trim() !== '');
            return found ? found.name : null;
        }
        if (typeof settings.name === 'string' && settings.name.trim() !== '') {
            return settings.name;
        }
        return null;
    } catch {
        return null;
    }
}

/**
 * Creates a directional federation relationship between two spaces.
 *
 * Directions are stated from spaceId1's perspective:
 *  - `lensConfig.inbound`: lenses spaceId1 receives FROM spaceId2.
 *  - `lensConfig.outbound`: lenses spaceId1 sends TO spaceId2.
 *
 * When `bidirectional` is true (default), spaceId2's record is mirrored with
 * inverted directions so it agrees with the relationship from its own view.
 *
 * @param {object} holosphere - The HoloSphere instance
 * @param {string} spaceId1 - The first space ID
 * @param {string} spaceId2 - The second space ID
 * @param {string} [password1] - Optional password for the first space
 * @param {string} [password2] - Optional password for the second space
 * @param {boolean} [bidirectional=true] - Mirror the relationship onto spaceId2
 * @param {object} [lensConfig] - Lens-direction config from spaceId1's perspective
 * @param {string[]} [lensConfig.inbound]  - Lenses spaceId1 receives from spaceId2
 * @param {string[]} [lensConfig.outbound] - Lenses spaceId1 sends to spaceId2
 * @param {number}   [lensConfig.hops]     - Scalespace reach when the partner is an H3
 *   cell: how many parent levels an outbound write climbs above it. 0/absent = a flat
 *   write at the partner, which is the behaviour of every non-cell partner. Kept on the
 *   partner config (not the settings lens) so "which lenses" and "how far up" are read
 *   together, and mirrored unchanged so both records agree on the reach.
 * @returns {Promise<boolean>} - True if federation was created successfully
 */
export async function federate(holosphere, spaceId1, spaceId2, password1 = null, password2 = null, bidirectional = true, lensConfig = {}) {
    if (!spaceId1 || !spaceId2) {
        throw new Error('federate: Missing required space IDs');
    }
    if (spaceId1 === spaceId2) {
        throw new Error('Cannot federate a space with itself');
    }
    if (!publicationAllows(holosphere, 'federation')) {
        throw new Error('federate: federation is off in this deployment (publication policy) — an admin enables it');
    }

    const { inbound = [], outbound = [] } = lensConfig;
    if (!Array.isArray(inbound) || !Array.isArray(outbound)) {
        throw new Error('federate: lensConfig.inbound and lensConfig.outbound must be arrays');
    }
    const hops = normalizeHops(lensConfig.hops);

    const applyDirection = (fedInfo, partnerId, partnerInbound, partnerOutbound) => {
        if (!fedInfo.federated) fedInfo.federated = [];
        if (!fedInfo.inbound)   fedInfo.inbound   = [];
        if (!fedInfo.outbound)  fedInfo.outbound  = [];
        if (!fedInfo.lensConfig) fedInfo.lensConfig = {};

        // `federated` is the canonical list — partner is recorded regardless of
        // whether any lenses flow yet.
        if (!fedInfo.federated.includes(partnerId)) {
            fedInfo.federated.push(partnerId);
        }

        const hasInbound  = partnerInbound.length  > 0;
        const hasOutbound = partnerOutbound.length > 0;

        if (hasInbound && !fedInfo.inbound.includes(partnerId)) {
            fedInfo.inbound.push(partnerId);
        } else if (!hasInbound) {
            fedInfo.inbound = fedInfo.inbound.filter(id => id !== partnerId);
        }
        if (hasOutbound && !fedInfo.outbound.includes(partnerId)) {
            fedInfo.outbound.push(partnerId);
        } else if (!hasOutbound) {
            fedInfo.outbound = fedInfo.outbound.filter(id => id !== partnerId);
        }

        fedInfo.lensConfig[partnerId] = {
            inbound:  [...partnerInbound],
            outbound: [...partnerOutbound],
            // Reach is a property of the RELATIONSHIP, not of a direction, so it
            // is mirrored as-is rather than inverted with the lens arrays.
            ...(hops > 0 ? { hops } : {}),
            timestamp: Date.now()
        };
        fedInfo.timestamp = Date.now();
    };

    try {
        // Space 1: directions as given.
        let fedInfo1 = null;
        try { fedInfo1 = await federationBase(holosphere, spaceId1, password1); } catch {}
        if (fedInfo1 == null) {
            fedInfo1 = {
                id: spaceId1, name: spaceId1,
                federated: [], inbound: [], outbound: [],
                lensConfig: {}, partnerNames: {},
                timestamp: Date.now()
            };
        }
        applyDirection(fedInfo1, spaceId2, inbound, outbound);

        try {
            await holosphere.putGlobal('federation', fedInfo1, password1);
        } catch (error) {
            throw new Error(`Failed to create federation: ${error.message}`);
        }

        // Space 2 (mirrored): directions are inverted from its perspective.
        if (bidirectional) {
            let fedInfo2 = null;
            try { fedInfo2 = await federationBase(holosphere, spaceId2, password2); } catch {}
            if (fedInfo2 == null) {
                fedInfo2 = {
                    id: spaceId2, name: spaceId2,
                    federated: [], inbound: [], outbound: [],
                    lensConfig: {}, partnerNames: {},
                    timestamp: Date.now()
                };
            }
            // From spaceId2's view, spaceId1's outbound lenses arrive as inbound,
            // and spaceId1's inbound lenses go out as outbound.
            applyDirection(fedInfo2, spaceId1, outbound, inbound);

            try {
                await holosphere.putGlobal('federation', fedInfo2, password2);
            } catch {}
        }

        invalidateFederationCache(holosphere, spaceId1);
        invalidateFederationCache(holosphere, spaceId2);
        return true;
    } catch (error) {
        throw error;
    }
}

/**
 * Subscribes to federation notifications for a space
 * @param {object} holosphere - The HoloSphere instance
 * @param {string} spaceId - The space ID to subscribe to
 * @param {string} [password] - Optional password for the space
 * @param {function} callback - The callback to execute on notifications
 * @param {object} [options] - Subscription options
 * @param {string[]} [options.lenses] - Specific lenses to subscribe to (default: all)
 * @param {number} [options.throttle] - Throttle notifications in ms (default: 0)
 * @returns {Promise<object>} - Subscription object with unsubscribe() method
 */
export async function subscribeFederation(holosphere, spaceId, password = null, callback, options = {}) {
    if (!spaceId || !callback) {
        throw new Error('subscribeFederation: Missing required parameters');
    }

    const { lenses = ['*'], throttle = 0 } = options;
    
    // Get federation info
    const fedInfo = await getFederation(holosphere, spaceId, password);
    if (!fedInfo) {
        throw new Error('No federation info found for space');
    }

    // Create subscription for each federated space
    const subscriptions = [];
    let lastNotificationTime = {};
    
    // Cache partner display names once at setup. Each callback firing for
    // a given partner uses the same name without re-reading settings.
    const partnerNames = new Map();

    if (fedInfo.inbound && fedInfo.inbound.length > 0) {
        await Promise.all(
            fedInfo.inbound.map(async space => {
                const name = await getHolonName(holosphere, space);
                partnerNames.set(space, name);
            })
        );

        for (const federatedSpace of fedInfo.inbound) {
            // For each lens specified (or all if '*')
            for (const lens of lenses) {
                try {
                    const sub = await holosphere.subscribe(federatedSpace, lens, async (data) => {
                        try {
                            // Skip if data is missing or not from federated space
                            if (!data || !data.id) return;

                            // Apply throttling if configured
                            const now = Date.now();
                            const key = `${federatedSpace}_${lens}_${data.id}`;

                            if (throttle > 0) {
                                if (lastNotificationTime[key] &&
                                    (now - lastNotificationTime[key]) < throttle) {
                                    return; // Skip this notification (throttled)
                                }
                                lastNotificationTime[key] = now;
                            }

                            // Add federation metadata if not present.
                            // Use the canonical `_federation` envelope so it
                            // matches what propagate() and getFederated()
                            // produce, and what consumers (UI badges, etc.)
                            // already check for.
                            if (!data._federation) {
                                const partnerName = partnerNames.get(federatedSpace);
                                data._federation = {
                                    origin: federatedSpace,
                                    sourceLens: lens,
                                    timestamp: now,
                                    ...(partnerName ? { originName: partnerName } : {})
                                };
                            }

                            // Execute callback with the data
                            await callback(data, federatedSpace, lens);
                        } catch (error) {
                        }
                    });
                    
                    if (sub && typeof sub.unsubscribe === 'function') {
                        subscriptions.push(sub);
                    }
                } catch (error) {
                }
            }
        }
    }

    // Return combined subscription object
    return {
        unsubscribe: () => {
            subscriptions.forEach(sub => {
                try {
                    if (sub && typeof sub.unsubscribe === 'function') {
                        sub.unsubscribe();
                    }
                } catch (error) {
                }
            });
            // Clear the subscriptions array
            subscriptions.length = 0;
            // Clear throttling data
            lastNotificationTime = {};
        },
        getSubscriptionCount: () => subscriptions.length
    };
}

/**
 * Gets federation info for a space
 * @param {object} holosphere - The HoloSphere instance
 * @param {string} spaceId - The space ID
 * @param {string} [password] - Optional password for the space
 * @returns {Promise<object|null>} - Federation info or null if not found
 */
export async function getFederation(holosphere, spaceId, password = null) {
    if (!spaceId) {
        throw new Error('getFederation: Missing space ID');
    }
    return (await federationStanding(holosphere, spaceId, password)).record;
}

/**
 * A holon's federation record, resolved like everything else the holon
 * owns: under an authorized read it is the newest record an AMBASSADOR of that
 * holon signed (see capabilities.js — the global `federation` table is keyed
 * by the holon it describes, so whoever wrote last could otherwise decide
 * its partners and open its lenses). A holon nobody speaks for, a private
 * (password) space and an unsigned instance read the plain record.
 *
 * Returns `{ record, raw, endorsed }`: `record` is what counts (null when
 * nothing does), `raw` the plain last-writer-wins record, `endorsed` whether
 * `record` is an ambassador's. A raw record no ambassador ever signed — written before
 * the rule existed, or by a stranger — is not counted, but the first ambassador
 * write starts from it (`federationBase`), so a legacy link survives the
 * day its ambassador touches federation.
 */
export async function federationStanding(holosphere, spaceId, password = null) {
    const id = String(spaceId);
    const raw = await holosphere.getGlobal('federation', id, password);
    const signer = holosphere._signer;
    if (!signer?.enforce || password || typeof signer.resolveOwned !== 'function') {
        return { record: raw ?? null, raw: raw ?? null, endorsed: false };
    }
    // The owner's log decides who its ambassadors are: catch it up first, as an
    // enforced read of the holon itself would.
    try { await holosphere._relaySync?.(id, '_members', { await: true }); } catch { /* local view */ }
    const owned = await signer.resolveOwned(holosphere, id, 'federation', id);
    if (owned === undefined) return { record: raw ?? null, raw: raw ?? null, endorsed: false };   // nobody speaks for this holon: open
    return { record: owned ?? null, raw: raw ?? null, endorsed: owned != null };
}

/** The record a federation write starts from: what counts, else what is there to adopt. */
async function federationBase(holosphere, spaceId, password = null) {
    const { record, raw } = await federationStanding(holosphere, spaceId, password);
    return record ?? raw ?? null;
}

/**
 * Retrieves the lens-specific configuration for a federation link between two spaces.
 * @param {object} holosphere - The HoloSphere instance
 * @param {string} spaceId - The ID of the source space.
 * @param {string} targetSpaceId - The ID of the target space in the federation link.
 * @param {string} [password] - Optional password for the source space.
 * @returns {Promise<object|null>} - An object with 'inbound' and 'outbound' arrays, or null if not found.
 */
export async function getFederatedConfig(holosphere, spaceId, targetSpaceId, password = null) {
    if (!holosphere || !spaceId || !targetSpaceId) {
        throw new Error('getFederatedConfig: Missing required parameters');
    }

    try {
        const fedInfo = await getFederation(holosphere, spaceId, password);

        if (fedInfo && fedInfo.lensConfig && fedInfo.lensConfig[targetSpaceId]) {
            return {
                inbound:  fedInfo.lensConfig[targetSpaceId].inbound  || [],
                outbound: fedInfo.lensConfig[targetSpaceId].outbound || []
            };
        }
        return null;
    } catch (error) {
        console.error(`Error getting federated config for ${spaceId} -> ${targetSpaceId}: ${error.message}`);
        throw error;
    }
}

/**
 * Removes a federation relationship between spaces
 * @param {object} holosphere - The HoloSphere instance
 * @param {string} spaceId1 - The first space ID
 * @param {string} spaceId2 - The second space ID
 * @param {string} [password1] - Optional password for the first space
 * @param {string} [password2] - Optional password for the second space
 * @returns {Promise<boolean>} - True if federation was removed successfully
 */
export async function unfederate(holosphere, spaceId1, spaceId2, password1 = null, password2 = null, bidirectional = true) {
    if (!spaceId1 || !spaceId2) {
        throw new Error('unfederate: Missing required space IDs');
    }

    try {
        // Get federation info for first space
        let fedInfo1 = null;
        try {
            fedInfo1 = await federationBase(holosphere, spaceId1, password1);
        } catch (error) {
            console.error(`Error getting fedInfo1 for ${spaceId1} during unfederate: ${error.message}`);
            // If we can't get fedInfo1, we can't modify it. Decide if this is a critical failure.
            // For now, we'll let it proceed to attempt metadata cleanup, but a throw here might be valid.
        }
        
        if (!fedInfo1) {
            console.warn(`No federation info found for ${spaceId1}. Skipping its update.`);
        } else {
            if (!fedInfo1.federated) fedInfo1.federated = [];
            if (!fedInfo1.inbound)   fedInfo1.inbound   = [];
            if (!fedInfo1.outbound)  fedInfo1.outbound  = [];
            if (!fedInfo1.lensConfig) fedInfo1.lensConfig = {};
            if (!fedInfo1.partnerNames) fedInfo1.partnerNames = {};


            fedInfo1.federated = fedInfo1.federated.filter(id => id !== spaceId2);
            fedInfo1.inbound   = fedInfo1.inbound.filter(id => id !== spaceId2);
            fedInfo1.outbound  = fedInfo1.outbound.filter(id => id !== spaceId2);
            delete fedInfo1.lensConfig[spaceId2];
            delete fedInfo1.partnerNames[spaceId2];
            fedInfo1.timestamp = Date.now();


            try {
                await holosphere.putGlobal('federation', fedInfo1, password1);
            } catch (error) {
                console.error(`Failed to update fedInfo1 for ${spaceId1} during unfederate: ${error.message}`);
                throw error;
            }
        }

        // Mirror the removal on space2 — federate() records the link on BOTH
        // sides (even with null passwords), so removal must mirror too or the
        // partner's record keeps pointing back forever. Best-effort: if
        // space2's record is password-protected and we don't hold the
        // password, the local removal above still stands. One-sided
        // (`bidirectional: false`) leaves the partner's record to its own
        // ambassadors — the federation-request path asks them instead.
        if (bidirectional) {
            let fedInfo2 = null;
            try {
                fedInfo2 = await federationBase(holosphere, spaceId2, password2);
            } catch (error) {
                console.error(`Error getting fedInfo2 for ${spaceId2} during unfederate: ${error.message}`);
            }

            if (!fedInfo2) {
                console.warn(`No federation info found for ${spaceId2}. Skipping its update.`);
            } else {
                if (!fedInfo2.federated) fedInfo2.federated = [];
                if (!fedInfo2.inbound)   fedInfo2.inbound   = [];
                if (!fedInfo2.outbound)  fedInfo2.outbound  = [];
                if (!fedInfo2.lensConfig) fedInfo2.lensConfig = {};
                if (!fedInfo2.partnerNames) fedInfo2.partnerNames = {};

                fedInfo2.federated = fedInfo2.federated.filter(id => id !== spaceId1);
                fedInfo2.inbound   = fedInfo2.inbound.filter(id => id !== spaceId1);
                fedInfo2.outbound  = fedInfo2.outbound.filter(id => id !== spaceId1);
                delete fedInfo2.lensConfig[spaceId1];
                delete fedInfo2.partnerNames[spaceId1];
                fedInfo2.timestamp = Date.now();

                try {
                    await holosphere.putGlobal('federation', fedInfo2, password2);
                } catch (error) {
                    // Best-effort: the local removal succeeded; don't fail the
                    // whole unfederate over the partner-side mirror.
                    console.error(`Failed to update fedInfo2 for ${spaceId2} during unfederate: ${error.message}`);
                }
            }
        }

        // Update federation metadata
        const metaId = `${spaceId1}_${spaceId2}`;
        const altMetaId = `${spaceId2}_${spaceId1}`;
        
        try {
            const meta = await holosphere.getGlobal('federationMeta', metaId) || 
                         await holosphere.getGlobal('federationMeta', altMetaId);
            
            if (meta) {
                meta.status = 'inactive';
                meta.endedAt = Date.now();
                await holosphere.putGlobal('federationMeta', meta); // Not re-throwing here as it's metadata cleanup
            }
        } catch (error) {
            console.warn(`Failed to update federationMeta during unfederate: ${error.message}`);
        }

        invalidateFederationCache(holosphere, spaceId1);
        invalidateFederationCache(holosphere, spaceId2);
        return true;
    } catch (error) {
        // This will catch errors re-thrown from putGlobal or from getGlobal if they occur before specific catches.
        console.error(`Critical error during unfederate operation for ${spaceId1}-${spaceId2}: ${error.message}`);
        throw error; // Ensure the main operation failure is propagated
    }
}

/**
 * Stops outbound propagation from spaceId1 to spaceId2.
 * Removes spaceId2 from spaceId1's `outbound` list and clears the outbound
 * lens config for that partner. Inbound subscriptions are untouched.
 *
 * @param {object} holosphere - The HoloSphere instance
 * @param {string} spaceId1 - The space to modify
 * @param {string} spaceId2 - The partner to stop sending to
 * @param {string} [password1] - Optional password for the first space
 * @returns {Promise<boolean>} - True if outbound was removed
 */
export async function removeNotify(holosphere, spaceId1, spaceId2, password1 = null) {
    if (!spaceId1 || !spaceId2) {
        throw new Error('removeNotify: Missing required space IDs');
    }

    try {
        const fedInfo = await federationBase(holosphere, spaceId1, password1);
        if (!fedInfo) {
            throw new Error(`No federation info found for ${spaceId1}`);
        }
        if (!fedInfo.outbound) fedInfo.outbound = [];

        if (!fedInfo.outbound.includes(spaceId2)) return false;

        fedInfo.outbound = fedInfo.outbound.filter(id => id !== spaceId2);
        if (fedInfo.lensConfig?.[spaceId2]) {
            fedInfo.lensConfig[spaceId2].outbound = [];
        }
        fedInfo.timestamp = Date.now();

        await holosphere.putGlobal('federation', fedInfo, password1);
        return true;
    } catch (error) {
        throw error;
    }
}

/**
 * Get and combine data from local and federated sources.
 * If `options.queryIds` is provided, fetches only those specific IDs using `get()`.
 * Otherwise, falls back to fetching all data using `getAll()` (potentially inefficient).
 * 
 * @param {HoloSphere} holosphere The HoloSphere instance
 * @param {string} holon The local holon name (used as the space ID for federation info)
 * @param {string} lens The lens to query
 * @param {Object} options Options for data retrieval and aggregation
 * @param {string[]} [options.queryIds] Optional array of specific item IDs to fetch.
 * @param {boolean} [options.aggregate=false] Whether to aggregate results by ID
 * @param {string} [options.idField='id'] The field to use as ID
 * @param {string[]} [options.sumFields=[]] Fields to sum during aggregation
 * @param {string[]} [options.concatArrays=[]] Array fields to concatenate during aggregation
 * @param {boolean} [options.removeDuplicates=true] Whether to remove duplicates in concatenated arrays
 * @param {Function} [options.mergeStrategy=null] Custom merge function for aggregation
 * @param {boolean} [options.includeLocal=true] Whether to include local data
 * @param {boolean} [options.includeFederated=true] Whether to include federated data
 * @param {boolean} [options.resolveReferences=true] Whether to resolve federation references
 * @param {number} [options.maxFederatedSpaces=-1] Maximum number of federated spaces to query (-1 for all)
 * @param {number} [options.timeout=10000] Timeout in milliseconds for federated queries
 * @returns {Promise<Array>} Combined array of local and federated data
 */
export async function getFederated(holosphere, holon, lens, options = {}) {
    // Set default options and extract queryIds
    const {
        queryIds = null, // New option
        aggregate = false,
        idField = 'id',
        sumFields = [],
        concatArrays = [],
        removeDuplicates = true,
        mergeStrategy = null,
        includeLocal = true,
        includeFederated = true,
        resolveReferences = true,
        maxFederatedSpaces = -1,
        timeout = 10000,
        // When `resolveReferences` is on, source-soul fetches that fail get
        // replaced with `{ id, _hologram: { isHologram: false, error } }`
        // error stubs (federation.js around line 654). By default we filter
        // those out of the response so consumers never render broken-card
        // placeholders. Set `includeUnresolvedStubs: true` if you actually
        // want to surface the failure to the user (e.g. an admin/debug view).
        includeUnresolvedStubs = false,
        // Provenance-annotated dual-source read (signing shadow/enforce only):
        // surface unsigned items tagged `_unverified` instead of dropping them
        // under enforce, so a UI can gate them exactly like the local
        // subscribe path. No-op when signing is off. Display-only — NEVER
        // trust `_unverified` items for auth.
        includeUnverified = false
    } = options;
    

    // Validate required parameters
    if (!holosphere || !holon || !lens) {
        throw new Error('Missing required parameters: holosphere, holon, and lens are required');
    }

    // Get federation info for current space (using holon as spaceId)
    const spaceId = holon;
    const fedInfo = await getFederation(holosphere, spaceId);
    
    // Initialize result array and track processed IDs to avoid duplicates/redundant fetches
    const fetchedItems = new Map(); // Use Map to store fetched items by ID
    const processedIds = new Set(); // Track IDs added to the final result

    const fetchPromises = [];

    // Determine list of spaces to query (local + federated)
    let spacesToQuery = [];
    if (includeLocal) {
        spacesToQuery.push(holon); // Add local holon first
    }
    if (includeFederated && fedInfo && fedInfo.inbound && fedInfo.inbound.length > 0) {
        // Federation is directional AND per-lens: a partner only contributes
        // `lens` when WE configured that lens as inbound (receiving) from them
        // in `lensConfig[partner].inbound`. `fedInfo.inbound` alone is just
        // partner-level ("receives SOME lens"), so querying it directly would
        // pull lenses we never opted into from that partner. Filter per-lens.
        const lensConfig = fedInfo.lensConfig || {};
        const receiving = fedInfo.inbound.filter(space => {
            const inboundLenses = lensConfig[space] && lensConfig[space].inbound;
            return Array.isArray(inboundLenses) && inboundLenses.includes(lens);
        });
        const federatedSpaces = maxFederatedSpaces === -1 ? receiving : receiving.slice(0, maxFederatedSpaces);
        spacesToQuery = spacesToQuery.concat(federatedSpaces);
    }

    // Resolve display names for federated partner spaces in parallel, so
    // every tagged item can carry the holon's name. Compute once per call.
    const remoteSpaces = spacesToQuery.filter(s => s !== holon);
    const spaceNames = new Map();
    await Promise.all(
        remoteSpaces.map(async space => {
            const name = await getHolonName(holosphere, space);
            spaceNames.set(space, name);
        })
    );

    // Tag items pulled from a federated partner with the space they came
    // from (and its resolved display name, if any). Local items are left
    // untouched so consumers can distinguish own vs. external by absence
    // or presence of `_federation`.
    const tagWithSource = (item, space) => {
        if (!item || space === holon) return item;
        const originName = spaceNames.get(space);
        const fed = {
            ...(item._federation || {}),
            origin: space,
            sourceLens: lens
        };
        if (originName) fed.originName = originName;
        return { ...item, _federation: fed };
    };

    // Fetch data from all relevant spaces
    for (const currentSpace of spacesToQuery) {
        if (queryIds && Array.isArray(queryIds)) {
            // --- Fetch specific IDs using holosphere.get ---
            for (const itemId of queryIds) {
                if (fetchedItems.has(itemId)) continue; // Skip if already fetched
                fetchPromises.push(
                    holosphere.get(currentSpace, lens, itemId)
                        .then(item => {
                            if (item) {
                                fetchedItems.set(itemId, tagWithSource(item, currentSpace));
                            }
                        })
                        .catch(err => console.warn(`Error fetching item ${itemId} from ${currentSpace}: ${err.message}`))
                );
            }
        } else {
            // --- Fetch all data using holosphere.getAll (Fallback - inefficient) ---
            // Only surface tagged `_unverified` rows under enforce — mirrors the
            // local subscribe path (QueryManager passes includeUnverified:
            // enforceActive). In shadow/off, getAll already returns raw rows
            // unchanged, so the caller's "show all data" toggle is a no-op there
            // just like locally; we must not change shadow-mode read output.
            const wantUnverified = includeUnverified && !!holosphere.enforceActive;
            fetchPromises.push(
                holosphere.getAll(currentSpace, lens, null, { includeUnverified: wantUnverified })
                    .then(items => {
                        for (const item of items) {
                            if (item && item[idField] && !fetchedItems.has(item[idField])) {
                                fetchedItems.set(item[idField], tagWithSource(item, currentSpace));
                            }
                        }
                    })
                    .catch(err => console.warn(`Error fetching all items from ${currentSpace}: ${err.message}`))
            );
        }
    }

    // Wait for all fetches to complete
    await Promise.all(fetchPromises);

    // Convert Map values to array for processing
    const result = Array.from(fetchedItems.values());

    // Now resolve references if needed
    if (resolveReferences && result.length > 0) {
        
        for (let i = 0; i < result.length; i++) {
            const item = result[i];
            
            // Check for simplified reference (item with id and soul)
            if (item.soul && item.id) {
                
                try {
                    // Resolve via the typed resolver: it reads the source with
                    // includeDeleted + awaitNetwork, so we can distinguish a
                    // DELETED reference from a transient miss, and it already
                    // stamps the canonical _hologram envelope incl. sourceHolonName.
                    const res = await holosphere.resolveHologramDetailed(
                        { id: item.id, soul: item.soul },
                        { followHolograms: true }
                    );

                    if (res.status === 'resolved') {
                        result[i] = res.data;
                    } else {
                        // Replace the reference with an error stub recording WHY it
                        // failed. `_hologram.isHologram === false` is the marker
                        // getFederated filters out by default (see
                        // includeUnresolvedStubs); `status`/`deleted` let opted-in
                        // callers tell a removed reference from a transient one.
                        const errorByStatus = {
                            deleted: 'Referenced data deleted',
                            unresolved: 'Referenced data not found',
                            invalid: 'Invalid soul format',
                            circular: 'Circular reference',
                            depth: 'Reference chain too deep',
                            error: res.reason || 'Error resolving reference',
                        };
                        result[i] = {
                            id: item.id,
                            _hologram: {
                                isHologram: false,
                                soul: item.soul,
                                status: res.status,
                                deleted: res.status === 'deleted',
                                error: errorByStatus[res.status] || 'Unresolved reference',
                                resolvedAt: Date.now()
                            }
                        };
                    }
                } catch (refError) {
                    result[i] = {
                        id: item.id,
                        _hologram: {
                            isHologram: false,
                            soul: item.soul,
                            status: 'error',
                            error: refError.message || 'Error resolving reference',
                            resolvedAt: Date.now()
                        }
                    };
                }
            }
        }
    }
    
    // Apply aggregation if requested
    if (aggregate && result.length > 0) {
        // Group items by ID
        const groupedById = result.reduce((acc, item) => {
            const id = item[idField];
            if (!acc[id]) {
                acc[id] = [];
            }
            acc[id].push(item);
            return acc;
        }, {});
        
        // Aggregate each group
        const aggregatedData = Object.values(groupedById).map(group => {
            // If only one item in group, no aggregation needed
            if (group.length === 1) return group[0];
            
            // Use custom merge strategy if provided
            if (mergeStrategy && typeof mergeStrategy === 'function') {
                return mergeStrategy(group);
            }
            
            // Default aggregation strategy
            const base = { ...group[0] };
            
            // Sum numeric fields
            for (const field of sumFields) {
                if (typeof base[field] === 'number') {
                    base[field] = group.reduce((sum, item) => sum + (Number(item[field]) || 0), 0);
                }
            }
            
            // Concatenate array fields
            for (const field of concatArrays) {
                if (Array.isArray(base[field])) {
                    const allValues = group.reduce((all, item) => {
                        return Array.isArray(item[field]) ? [...all, ...item[field]] : all;
                    }, []);
                    
                    // Remove duplicates if requested
                    base[field] = removeDuplicates ? Array.from(new Set(allValues)) : allValues;
                }
            }
            
            // Add aggregation metadata
            base._aggregated = {
                count: group.length,
                timestamp: Date.now()
            };

            return base;
        });

        return includeUnresolvedStubs ? aggregatedData : aggregatedData.filter(isResolved);
    }

    return includeUnresolvedStubs ? result : result.filter(isResolved);
}

/**
 * True for any record that isn't an unresolved-reference error stub.
 *
 * `getFederated` produces stubs of the shape
 * `{ id, _hologram: { isHologram: false, error, ... } }` when a source
 * soul can't be resolved (peer offline, federation in flight, etc.).
 * Default response now filters those out so consumers don't render
 * broken-card placeholders.
 */
function isResolved(item) {
    if (!item || typeof item !== 'object') return false;
    return item._hologram?.isHologram !== false;
}

// subscribeFederated's federation-config read is a point-in-time get():
// on a cold store (fresh page load, nothing synced) it can resolve null before
// the relay has synced the config node, and a single failed read would
// silently attach ZERO partners for the life of the subscription. Retry on
// this ladder (delays before attempts 2..n) until the config shows up.
const FEDERATION_CONFIG_RETRY_MS = [1000, 3000, 8000];

// Delays before re-reading a propagation target that came back empty. A cold
// `get` loses the race against the relay, and mistaking that for an empty slot
// is precisely how a propagated copy overwrites a real record. Kept to ONE
// retry: this runs per target, and an ancestry walk has nine of them, so a
// longer ladder costs seconds on the overwhelmingly common empty-slot path.
const PROPAGATE_READ_RETRY_MS = [0, 500];

/**
 * Live federated read — the streaming equivalent of {@link getFederated}.
 *
 * Subscribes to `lens` on `holon` AND on every partner that `holon` *receives*
 * `lens` from (per-lens inbound direction, identical to getFederated's space
 * selection — NOT the coarse partner-level `inbound`, which would pull lenses we
 * never opted into). Partner items are stamped with the canonical `_federation`
 * envelope (`{ origin, sourceLens, originName }`); the holon's own items are left
 * untagged so consumers tell own-vs-external by its presence. `callback(items)`
 * fires after every change with a fresh, id-deduped snapshot — on an id
 * collision across spaces the LOCAL item wins (a holon's own record shadows a
 * partner's), matching getFederated's local-first `Map` fill.
 *
 * This is the one place federation fan-out lives for live reads, so a UI can
 * `subscribeFederated(...)` once instead of re-implementing partner aggregation
 * (and re-inventing a provenance tag) itself.
 *
 * That cross-space collapse assumes an id identifies a RECORD, not a record
 * within a holon. For a lens whose ids are only holon-local — `checklists`,
 * whose id IS the list's name, so the special `agenda`/`shopping` lists exist
 * under that exact id in EVERY holon — pass `dedupeAcrossSpaces: false`. A
 * partner's same-named record then survives instead of being shadowed by ours,
 * and the consumer keys them by origin.
 *
 * It still collapses a partner record that our own copy provably came FROM
 * (see {@link isCopyOfPartnerRecord}) — otherwise a holon that both receives
 * pushed copies (outbound propagation) and aggregates live shows every such
 * list twice. Records are always deduped WITHIN a space (the store is keyed
 * `${space} ${id}`).
 *
 * The federation config is read at setup (with a short retry ladder — a cold
 * store's first read loses the race against the relay handshake
 * and returns null; see FEDERATION_CONFIG_RETRY_MS): the local subscription
 * attaches synchronously and partner subscriptions attach after that async read
 * resolves. A federation link added/removed at runtime is still not picked up
 * live — resubscribe to pick up a changed partner set (callers already do this
 * on a holon/toggle change).
 *
 * @param {object} holosphere - The HoloSphere instance.
 * @param {string} holon - The viewing holon.
 * @param {string} lens - The lens to aggregate.
 * @param {(items: object[]) => void} callback - Fired with a deduped snapshot.
 * @param {object} [options]
 * @param {boolean} [options.includeLocal=true] - Include the holon's own items.
 * @param {boolean} [options.includeFederated=true] - Fold in inbound partners.
 * @param {boolean} [options.dedupe=true] - Collapse cross-space id collisions (local wins).
 * @param {boolean} [options.dedupeAcrossSpaces=true] - False when ids are only holon-unique:
 *   keep a partner's same-named record instead of letting ours shadow it. Partner
 *   records our own copy came from are still collapsed.
 * @param {string} [options.idField='id'] - Field used as the item id.
 * @param {number} [options.maxFederatedSpaces=-1] - Cap partner count (-1 = all).
 * @returns {{ unsubscribe: () => void }} - Handle; tears down every sub-subscription.
 */
/**
 * Whether `local` — a record stored in the viewing holon — is a COPY of the
 * partner's `remote` record rather than an independently authored record that
 * merely shares its id.
 *
 * Two signals, because the first one erodes:
 *   • Propagation stamps the copy it writes with `_federation.origin` (via the
 *     internal `preserveFederationMeta` flag). That's the authoritative mark.
 *   • But an ORDINARY write strips `_federation` (see content.js) — so the
 *     first time a UI ticks an item on a propagated copy, the stamp is gone and
 *     the copy becomes byte-identical to a locally authored record. Fall back
 *     to the creation instant, which propagation copies verbatim: two lists
 *     independently created in two holons don't share one to the millisecond.
 *
 * Used only when `dedupeAcrossSpaces` is off — where a same-id collision is
 * normally a genuine second record, and this is the exception.
 */
function isCopyOfPartnerRecord(local, remote, partnerSpace) {
    if (!local || !remote) return false;
    const stamped = local._federation && local._federation.origin;
    if (stamped != null && String(stamped) === String(partnerSpace)) return true;
    const a = local.created;
    const b = remote.created;
    return a != null && b != null && String(a) === String(b);
}

export function subscribeFederated(holosphere, holon, lens, callback, options = {}) {
    if (!holosphere || !holon || !lens || typeof callback !== 'function') {
        throw new Error('subscribeFederated: Missing required parameters');
    }
    const {
        includeLocal = true,
        includeFederated = true,
        dedupe = true,
        dedupeAcrossSpaces = true,
        idField = 'id',
        maxFederatedSpaces = -1,
    } = options;

    const SEP = ' ';
    // key `${space} ${id}` → already-tagged item. Namespaced by space so
    // identical ids across holons don't collide before dedup.
    const store = new Map();
    const subs = new Map(); // space → unsubscribe()
    // Live tombstones per `${space} ${id}` key: async seeds (getAll)
    // resolve AFTER the live subscription attaches, so without this a slow
    // seed could resurrect an item a live event already deleted. Shared
    // across spaces (keys embed the space) and kept across removeSpace so a
    // re-attached partner can't resurrect either.
    const tombstones = new Set();
    let closed = false;

    const emit = () => {
        if (closed) return;
        // `store` is already keyed `${space} ${id}`, so every path below dedupes
        // within a space; only the cross-space collapse differs.
        if (!dedupe) {
            callback([...store.values()]);
            return;
        }
        if (!dedupeAcrossSpaces) {
            // Ids are only holon-unique: a partner's same-id record is its own
            // record and stays — UNLESS our copy provably came from it.
            const ownById = new Map();
            for (const [k, item] of store) {
                if (k.slice(0, k.indexOf(SEP)) !== holon) continue;
                const id = item && item[idField];
                if (id != null) ownById.set(String(id), item);
            }
            const out = [];
            for (const [k, item] of store) {
                const space = k.slice(0, k.indexOf(SEP));
                if (space === holon) {
                    out.push(item);
                    continue;
                }
                const id = item && item[idField];
                const own = id != null ? ownById.get(String(id)) : undefined;
                if (own && isCopyOfPartnerRecord(own, item, space)) continue;
                out.push(item);
            }
            callback(out);
            return;
        }
        // Two passes so a local item always wins an id collision with a partner.
        const byId = new Map();
        for (const [k, item] of store) {
            if (k.slice(0, k.indexOf(SEP)) !== holon) continue;
            const id = item && item[idField];
            if (id != null) byId.set(String(id), item);
        }
        for (const [k, item] of store) {
            if (k.slice(0, k.indexOf(SEP)) === holon) continue;
            const id = item && item[idField];
            if (id != null && !byId.has(String(id))) byId.set(String(id), item);
        }
        callback([...byId.values()]);
    };

    const tagWithSource = (item, space, originName) => {
        if (!item || space === holon) return item;
        const fed = { ...(item._federation || {}), origin: space, sourceLens: lens };
        if (originName) fed.originName = originName;
        return { ...item, _federation: fed };
    };

    const addSpace = (space, originName) => {
        if (closed || subs.has(space)) return;
        const raw = holosphere.subscribe(space, lens, (data, key) => {
            if (closed) return;
            const id = String((data && (data[idField] ?? key)) ?? key ?? '');
            if (!id) return;
            const k = `${space}${SEP}${id}`;
            if (data == null || data._deleted) {
                tombstones.add(k);
                store.delete(k);
            } else {
                tombstones.delete(k);
                store.set(k, tagWithSource(data, space, originName));
            }
            emit();
        });
        subs.set(space, raw && typeof raw.unsubscribe === 'function'
            ? () => raw.unsubscribe()
            : () => {});
        // Seed with a point-in-time snapshot as well: getAll awaits the relay
        // backfill for a (space, lens) the local store has never synced, so a
        // partner attached cold fills in as soon as its events land. Live
        // events win on overlap (they're newer by construction).
        Promise.resolve()
            .then(() => holosphere.getAll(space, lens))
            .then((items) => {
                if (closed || !subs.has(space) || !Array.isArray(items)) return;
                let added = false;
                for (const item of items) {
                    if (!item || item._deleted) continue;
                    const id = item[idField];
                    if (id == null) continue;
                    const k = `${space}${SEP}${String(id)}`;
                    if (store.has(k) || tombstones.has(k)) continue;
                    store.set(k, tagWithSource(item, space, originName));
                    added = true;
                }
                if (added) emit();
            })
            .catch(() => { /* seed is best-effort; the live sub still streams */ });
    };

    const removeSpace = (space) => {
        const un = subs.get(space);
        if (!un) return;
        try { un(); } catch { /* best-effort teardown */ }
        subs.delete(space);
        for (const k of [...store.keys()]) {
            if (k.slice(0, k.indexOf(SEP)) === space) store.delete(k);
        }
    };

    // Attach a subscription to every partner this holon receives `lens` from.
    // Idempotent and guarded by a token so a rapid toggle can't attach a stale
    // partner set after the async config read resolves.
    let attachToken = 0;
    let partnersOn = false;
    const attachPartners = async () => {
        if (closed) return;
        partnersOn = true;
        const token = ++attachToken;
        try {
            // Cold-store resilience: the first read of the config
            // races the relay handshake and can return null even though the
            // holon IS federated — retry before concluding "no partners".
            let fedInfo = await getFederation(holosphere, holon);
            for (let i = 0; !fedInfo && i < FEDERATION_CONFIG_RETRY_MS.length; i++) {
                await new Promise((r) => setTimeout(r, FEDERATION_CONFIG_RETRY_MS[i]));
                if (closed || !partnersOn || token !== attachToken) return;
                fedInfo = await getFederation(holosphere, holon);
            }
            if (closed || !partnersOn || token !== attachToken) return;
            if (!fedInfo || !Array.isArray(fedInfo.inbound)) {
                // The record stopped counting (or was emptied): nobody is received.
                let dropped = false;
                for (const space of [...subs.keys()]) {
                    if (space !== holon) { removeSpace(space); dropped = true; }
                }
                if (dropped) emit();
                return;
            }
            const lensConfig = fedInfo.lensConfig || {};
            let receiving = fedInfo.inbound.filter(space => {
                const inb = lensConfig[space] && lensConfig[space].inbound;
                return Array.isArray(inb) && inb.includes(lens);
            });
            if (maxFederatedSpaces !== -1) receiving = receiving.slice(0, maxFederatedSpaces);
            // A re-read after the record changed: partners no longer received
            // leave (their items with them), new ones join below.
            const keep = new Set(receiving.map(String));
            for (const space of [...subs.keys()]) {
                if (space !== holon && !keep.has(space)) removeSpace(space);
            }
            await Promise.all(receiving.map(async space => {
                if (closed || !partnersOn || token !== attachToken || space === holon) return;
                const name = await getHolonName(holosphere, space).catch(() => null);
                addSpace(space, name);
            }));
            if (!closed && partnersOn && token === attachToken) emit();
        } catch (err) {
            console.warn(`subscribeFederated: federation setup failed for ${holon}/${lens}: ${err.message}`);
        }
    };
    const detachPartners = () => {
        partnersOn = false;
        attachToken++; // cancel any in-flight attach
        for (const space of [...subs.keys()]) {
            if (space !== holon) removeSpace(space);
        }
        emit();
    };

    // Local first (synchronous), then one emit so an empty lens still clears
    // any "loading" state before partners resolve.
    if (includeLocal) addSpace(holon, null);
    emit();
    if (includeFederated) attachPartners();

    // Follow the holon's own federation record: a partner linked, unlinked or
    // re-laned from ANOTHER device re-reads the partner set here, instead of
    // waiting for a reload. Debounced — one edit can land as several envelopes.
    let recordTimer = null;
    let recordSub = null;
    if (typeof holosphere.subscribeGlobal === 'function') {
        try {
            recordSub = holosphere.subscribeGlobal('federation', String(holon), () => {
                if (closed || !partnersOn) return;
                if (recordTimer) clearTimeout(recordTimer);
                recordTimer = setTimeout(() => {
                    recordTimer = null;
                    invalidateFederationCache(holosphere, holon);
                    attachPartners();
                }, 500);
            }, { realtimeOnly: true });
        } catch { /* no live record: the toggle and a reload still re-read */ }
    }

    return {
        /**
         * Fold inbound partners in (`true`) or drop them (`false`) live, WITHOUT
         * disturbing the local subscription — so a UI's federation toggle never
         * blanks the board. Re-reads the federation config on each enable.
         */
        setFederated(on) {
            if (closed) return;
            if (on) attachPartners();
            else detachPartners();
        },
        unsubscribe() {
            closed = true;
            if (recordTimer) clearTimeout(recordTimer);
            try { recordSub?.unsubscribe(); } catch { /* best-effort teardown */ }
            for (const un of subs.values()) {
                try { un(); } catch { /* best-effort teardown */ }
            }
            subs.clear();
            store.clear();
        },
    };
}

/**
 * Ancestor hexagons of an H3-cell holon, finest-first (res-1 … res-0).
 *
 * Shared by `propagate` and `propagateDeletion` so a record is retracted from
 * exactly the holons its write fanned it out to — the two must never disagree
 * about where a copy lives.
 *
 * @param {string} holon - Holon identifier (an H3 cell, or anything else)
 * @param {number} [maxParentLevels=15] - How many levels up to walk
 * @returns {{isValidH3: boolean, resolution: number|undefined, parents: string[], messages: string[], error?: string}}
 */
export function parentHexagonsFor(holon, maxParentLevels = 15) {
    const out = { isValidH3: false, resolution: undefined, parents: [], messages: [] };

    // H3 hexagons start with '8' and are at least 15 characters long.
    if (!(typeof holon === 'string' && /^[8][0-9A-Fa-f]+$/.test(holon) && holon.length >= 15)) {
        out.messages.push(`Holon ${holon} is not a valid H3 hexagon.`);
        return out;
    }
    try {
        const resolution = h3.getResolution(holon);
        if (!(resolution >= 0 && resolution <= 15)) {
            out.messages.push(`Holon ${holon} has invalid resolution: ${resolution}`);
            return out;
        }
        out.isValidH3 = true;
        out.resolution = resolution;
    } catch (error) {
        out.messages.push(`Holon ${holon} failed H3 validation: ${error.message}`);
        return out;
    }

    let currentHolon = holon;
    let currentRes = out.resolution;
    let levelsProcessed = 0;
    while (currentRes > 0 && levelsProcessed < maxParentLevels) {
        try {
            const parent = h3.cellToParent(currentHolon, currentRes - 1);
            out.parents.push(parent);
            currentHolon = parent;
            currentRes--;
            levelsProcessed++;
        } catch (error) {
            out.messages.push(`Error getting parent for ${currentHolon}: ${error.message}`);
            out.error = error.message;
            break;
        }
    }
    return out;
}

/**
 * Is `record` a copy this holon propagated (rather than a record the target
 * owns, or one that arrived from somewhere else)? Full-copy propagation stamps
 * `_federation.origin`; hologram propagation leaves a soul pointing home.
 */
function isPropagatedCopyOf(holosphere, record, holon, lens) {
    if (!record || typeof record !== 'object') return false;
    const origin = record._federation?.origin;
    if (origin != null && String(origin) === String(holon)) return true;
    if (typeof record.soul === 'string' && holosphere.isHologram?.(record)) {
        const info = parseSoulPath(record.soul);
        if (info && String(info.holon) === String(holon) && String(info.lens) === String(lens)) return true;
    }
    return false;
}

/**
 * May propagation write `id` into `targetSpace`? This is the write-side twin of
 * the rule `propagateDeletion` already enforces: a propagated copy may only
 * touch a slot that is EMPTY, tombstoned, or already holds a copy this holon
 * put there. Anything else at that key belongs to the target — its own record,
 * or a copy from a different source — and propagation must leave it alone.
 *
 * Without this, a full-copy propagation blind-writes the slot. That is not a
 * merge: a record holding a collection (a checklist's `items`, say) is replaced
 * whole, so one partner's write silently destroys the other's list. Per-item
 * lenses hid the problem because their ids differ; whole-record lenses don't.
 *
 * The read is retried, because a cold `get` races the relay handshake and a
 * single null would read as "slot is free" on a slot that is not. Only after
 * the retries come back empty do we treat it as absent.
 */
async function mayPropagateInto(holosphere, targetSpace, lens, id, holon, readTimeoutMs = 1500) {
    let existing = null;
    for (let i = 0; i < PROPAGATE_READ_RETRY_MS.length; i++) {
        try {
            existing = await holosphere.get(targetSpace, lens, id, null, {
                resolveHolograms: false,
                _skipAuthorize: true,
                timeout: readTimeoutMs,
            });
        } catch {
            existing = null; // read error — treated like an empty read, then retried
        }
        if (existing) break;
        if (i < PROPAGATE_READ_RETRY_MS.length - 1) {
            await new Promise((r) => setTimeout(r, PROPAGATE_READ_RETRY_MS[i]));
        }
    }
    if (!existing || existing._deleted) return { ok: true };
    if (isPropagatedCopyOf(holosphere, existing, holon, lens)) return { ok: true };
    return {
        ok: false,
        reason: holosphere.isHologram?.(existing)
            ? "target holds a hologram of its own"
            : "target holds its own record",
    };
}

/**
 * Retracts a record from the parent hexagons `propagate` copied it to.
 *
 * A put on an H3 holon fans full copies (or holograms) up the whole ancestry,
 * so a delete that only removes the original leaves it readable at every
 * coarser scale forever. This is the mirror image: same ancestry walk, and a
 * copy is removed ONLY when it is provably ours (`_federation.origin` is this
 * holon, or a hologram soul pointing back at this holon/lens). Anything else
 * at that key — the parent's own record, or a copy from a different child —
 * is left untouched, so an id collision between two children can't turn one
 * holon's delete into another's data loss.
 *
 * @param {object} holosphere - The HoloSphere instance
 * @param {string} holon - The holon the record was deleted from
 * @param {string} lens - The lens identifier
 * @param {string|null} [key] - Record id; `null` retracts every copy this holon propagated into `lens`
 * @param {object} [options] - Options
 * @param {boolean} [options.propagateToParents=true] - Set false to disable
 * @param {number} [options.maxParentLevels=15] - Maximum parent levels to walk
 * @param {number} [options.readTimeoutMs=2000] - Per-read deadline at each parent
 * @returns {Promise<object>} - Result with success/skipped/error counts
 */
export async function propagateDeletion(holosphere, holon, lens, key = null, options = {}) {
    // A lens carried on a standard Nostr kind has no fan-out: its `d` tag is
    // fixed by its own grammar, so N scalespace copies would collide on one
    // replaceable slot and the last written would evict the original.
    if (holosphere?.store?.wire?.isStandardPrimary?.(lens)) {
        return { skipped: 'standard-primary lens', lens, holon };
    }
    if (!holosphere || !holon || !lens) {
        throw new Error('propagateDeletion: Missing required parameters');
    }
    const {
        propagateToParents = true,
        maxParentLevels = 15,
        readTimeoutMs = 2000,
        federateToPartners = true
    } = options;

    const result = { success: 0, errors: 0, skipped: 0, messages: [], hexPartners: [] };

    // A retraction ends the echo window of what it retracts: publishing the
    // same item again right after is a new propagation, not an echo.
    if (holosphere._recentPropagations) {
        if (key !== null && key !== undefined) holosphere._recentPropagations.delete(`${holon}/${lens}/${key}`);
        else {
            const prefix = `${holon}/${lens}/`;
            for (const k of holosphere._recentPropagations.keys()) if (k.startsWith(prefix)) holosphere._recentPropagations.delete(k);
        }
    }

    // Mirror image of the automatic hex placement on write. This runs BEFORE
    // the ancestry check below, because the holon doing the deleting is
    // normally not a cell at all — it is a group whose items were mirrored
    // onto one. Bailing out on `!isValidH3` first would leave every mirrored
    // copy stranded on the map.
    if (federateToPartners) {
        try {
            result.hexPartners = await retractFromHexPartners(holosphere, holon, lens, key);
        } catch (error) {
            result.errors++;
            result.messages.push(`Error retracting from hex partners: ${error.message}`);
        }
    }

    if (!propagateToParents) return result;

    const ancestry = parentHexagonsFor(holon, maxParentLevels);
    result.messages.push(...ancestry.messages);
    if (!ancestry.isValidH3) {
        result.skipped++;
        return result;
    }
    if (ancestry.error) result.errors++;
    if (ancestry.parents.length === 0) {
        result.messages.push(`No parent hexagons found for ${holon} (already at resolution 0 or max levels reached)`);
        result.skipped++;
        return result;
    }

    const readOpts = { resolveHolograms: false, _skipAuthorize: true, timeout: readTimeoutMs };

    await Promise.all(ancestry.parents.map(async (parentHexagon) => {
        try {
            // One read per parent — either the single record, or the whole lens
            // for a sweep. The records come back with the read, so ownership is
            // decided from what we already have rather than re-fetching each id.
            let candidates;
            if (key != null) {
                const record = await holosphere.get(parentHexagon, lens, String(key), null, readOpts);
                candidates = [{ id: String(key), record }];
            } else {
                const items = await holosphere.getAll(parentHexagon, lens, null, readOpts);
                candidates = (items || [])
                    .filter((it) => it && it.id != null)
                    .map((it) => ({ id: String(it.id), record: it }));
            }

            for (const { id, record } of candidates) {
                if (!record || record._deleted) {
                    result.skipped++;
                    continue;
                }
                if (!isPropagatedCopyOf(holosphere, record, holon, lens)) {
                    result.skipped++;
                    // Only worth naming when the caller asked about one record;
                    // a lens-wide sweep would otherwise log every foreign record
                    // at every level of the ancestry.
                    if (key != null) {
                        result.messages.push(`Kept ${parentHexagon}/${lens}/${id}: not a copy propagated from ${holon}.`);
                    }
                    continue;
                }
                // autoPropagate:false — the ancestry was already walked here;
                // letting each parent delete re-walk its own would fan out
                // redundant deletes at every level.
                await holosphere.delete(parentHexagon, lens, id, null, { autoPropagate: false });
                result.success++;
            }
        } catch (error) {
            console.error(`[Federation] Error retracting ${key ?? '*'} from parent hexagon ${parentHexagon}: ${error.message}`);
            result.errors++;
            result.messages.push(`Error retracting ${key ?? '*'} from parent hexagon ${parentHexagon}: ${error.message}`);
        }
    }));

    result.propagated = result.success > 0;
    return result;
}

/**
 * The automatic home-hex mirror: place `data` on every H3-cell partner this
 * holon sends `lens` to, and let each cell carry it `hops` levels further up
 * the map's scalespace.
 *
 * This is the ONE fan-out that happens without the caller asking. Ordinary
 * partner propagation stays opt-in — turning it on for every write is exactly
 * the regression `put`'s `autoPropagate` comment warns about — so the target
 * set is pinned with `targetSpaces` to the configured cells and nothing else.
 * The cell is a place, not a peer: a caretaker who ticked "quests → my home
 * hex" means every quest, not every quest someone remembers to publish.
 *
 * Cheap by construction: the federation record is read through a short-TTL
 * cache, so the common answer ("this holon has no hex link") costs a Map
 * lookup. Returns null when there is nothing to mirror.
 *
 * @param {object} holosphere
 * @param {string} holon
 * @param {string} lens
 * @param {object} data
 * @returns {Promise<object|null>} the propagate result, or null when skipped
 */
export async function maybeMirrorToHexPartners(holosphere, holon, lens, data) {
    if (!holosphere || !holon || !lens || !data || !data.id) return null;
    // A cell is a holon like any other, but it has no home hex of its own —
    // its climb is the parent walk, driven from the write that landed on it.
    if (isHexHolon(holon)) return null;
    if (!publicationAllows(holosphere, 'h3')) return null;
    const fedInfo = await getFederationCached(holosphere, holon);
    const targets = hexPartnersFor(fedInfo, lens, holon);
    if (targets.length === 0) return null;
    return propagate(holosphere, holon, lens, data, {
        useHolograms: true,
        // The source is not a cell (guarded above), so there is no ancestry to
        // walk here. Each cell does its own climb when the write lands on it.
        propagateToParents: false,
        targetSpaces: targets.map((t) => t.cell)
    });
}

/**
 * Retract `key` from every H3-cell partner this holon mirrors `lens` to,
 * ancestors included — the mirror image of {@link maybeMirrorToHexPartners}.
 *
 * The ancestors have to go first, and they cannot be reached by simply
 * deleting the cell's copy: that copy is stamped `_federation.origin = holon`,
 * so `delete` sees a foreign copy, sets `wasPropagatedCopy`, and suppresses its
 * own cascade — correctly, since a propagated copy must never cascade. Calling
 * `propagateDeletion` at the cell addresses the ancestors directly (they are
 * stamped `origin = cell`) without weakening that guard.
 *
 * @returns {Promise<string[]>} the cells retracted from
 */
export async function retractFromHexPartners(holosphere, holon, lens, key = null) {
    if (!holosphere || !holon || !lens) return [];
    if (isHexHolon(holon)) return [];
    const fedInfo = await getFederationCached(holosphere, holon);
    const targets = hexPartnersFor(fedInfo, lens, holon);
    if (targets.length === 0) return [];

    // Raw reads: `resolveHolograms: false` keeps the `soul` and `_federation`
    // stamp that prove a copy is ours. A resolved read hands back the source
    // record instead, and the proof is gone.
    const readOpts = { resolveHolograms: false, _skipAuthorize: true, timeout: 2000 };
    const retracted = [];

    for (const { cell, hops } of targets) {
        try {
            // A lens-wide sweep (key === null) has to find OUR copies at the
            // cell — everything else there belongs to another holon that shares
            // the same ground, and deleting it would be data loss.
            let ids;
            if (key != null) {
                ids = [String(key)];
            } else {
                const items = await holosphere.getAll(cell, lens, null, readOpts);
                ids = (items || [])
                    .filter((it) => it && it.id != null && !it._deleted
                        && isPropagatedCopyOf(holosphere, it, holon, lens))
                    .map((it) => String(it.id));
            }

            for (const id of ids) {
                // 1. the ancestors the cell planted (stamped `origin = cell`) …
                await propagateDeletion(holosphere, cell, lens, id, {
                    maxParentLevels: hops,
                    federateToPartners: false
                });
                // 2. … then the cell's own copy (stamped `origin = holon`).
                await holosphere.delete(cell, lens, id, null, { autoPropagate: false });
            }
            if (ids.length > 0) retracted.push(cell);
        } catch (error) {
            console.warn(`[Federation] hex retraction failed at ${cell}/${lens}/${key ?? '*'}: ${error.message}`);
        }
    }
    return retracted;
}

/** How long the same propagation, repeated, counts as an echo (see `propagate`). */
const PROPAGATE_DEDUP_MS = 4000;

/** JSON with object keys in a fixed order, so equal values give equal text. */
function stableJson(value) {
    return JSON.stringify(value, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v)
        ? Object.keys(v).sort().reduce((o, k) => { o[k] = v[k]; return o; }, {})
        : v));
}

/**
 * What one `propagate` call would put on the wire, as a string: where to, in
 * which mode, and — for detached copies — the payload without the store's own
 * bookkeeping (`_clock`, `_federation`, `_meta`…: an echo carries different
 * stamps over the same content). A pointer is the same pointer whatever the
 * record holds, so in hologram mode the payload is not part of it.
 */
function propagationFingerprint(data, options = {}) {
    const useHolograms = options.useHolograms !== false;
    const shape = {
        h: useHolograms,
        t: Array.isArray(options.targetSpaces) ? options.targetSpaces.map(String).sort() : null,
        p: options.propagateToParents !== false,
        l: options.maxParentLevels ?? null,
        f: options.federateToPartners !== false,
    };
    let body = null;
    if (!useHolograms && data && typeof data === 'object') {
        body = {};
        for (const k of Object.keys(data)) if (!k.startsWith('_')) body[k] = data[k];
    }
    try { return stableJson({ shape, body }); } catch { return `${Date.now()}:${Math.random()}`; }   // unserialisable: never an echo
}

/**
 * Propagates data to federated spaces
 * @param {object} holosphere - The HoloSphere instance
 * @param {string} holon - The holon identifier
 * @param {string} lens - The lens identifier
 * @param {object} data - The data to propagate
 * @param {object} [options] - Propagation options
 * @param {boolean} [options.useHolograms=true] - Use holograms for propagation (default: true)
 * @param {string[]} [options.targetSpaces] - Specific target spaces to propagate to (defaults to all federated spaces)
 * @param {string} [options.password] - Password for accessing the source holon (if needed)
 * @param {boolean} [options.propagateToParents=true] - Whether to automatically propagate to parent hexagons (default: true)
 * @param {number} [options.maxParentLevels=15] - Maximum number of parent levels to propagate to (default: 15)
 * @param {boolean} [options.federateToPartners=true] - Set false to climb parents only, skipping the partner fan-out
 * @returns {Promise<object>} - Result with success count and errors
 */
export async function propagate(holosphere, holon, lens, data, options = {}) {
    // A lens carried on a standard Nostr kind has no fan-out: its `d` tag is
    // fixed by its own grammar, so N scalespace copies would collide on one
    // replaceable slot and the last written would evict the original.
    if (holosphere?.store?.wire?.isStandardPrimary?.(lens)) {
        return { skipped: 'standard-primary lens', lens, holon };
    }
    if (!holosphere || !holon || !lens || !data) {
        throw new Error('propagate: Missing required parameters');
    }
    // The deployment's publication policy: with both fan-outs off nothing
    // leaves the holon; with one off, that half is skipped below.
    const allowFederation = publicationAllows(holosphere, 'federation');
    const allowH3 = publicationAllows(holosphere, 'h3');
    if (!allowFederation && !allowH3) {
        return { skipped: 'publication policy', lens, holon };
    }

    // Cascade / re-entrancy guard. Under mutual federation a propagated item can
    // echo back and re-propagate, and the echoes compound until the heap blows
    // up. An echo is the SAME thing sent the SAME way again within a few
    // seconds — and only that is skipped. A second edit, another set of
    // targets or another mode is a propagation of its own: skipping those on
    // the item's id alone left a partner holding the first version for good.
    const __dedupKey = `${holon}/${lens}/${data.id}`;
    const __print = propagationFingerprint(data, options);
    const __now = Date.now();
    if (!holosphere._recentPropagations) holosphere._recentPropagations = new Map();
    const __recent = holosphere._recentPropagations;
    const __last = __recent.get(__dedupKey);
    if (__last && __last.print === __print && (__now - __last.at) < PROPAGATE_DEDUP_MS) {
        // Working as designed (the guard exists to swallow echoes), so keep the
        // console clean: debug-level, visible only under the Verbose filter.
        console.debug(`[propagate] dedup skip ${__dedupKey} (${__now - __last.at}ms since last) — federation cascade echo`);
        return { success: 0, errors: 0, skipped: 1, messages: ['deduped: recent propagation'], parentPropagation: { success: 0, errors: 0, skipped: 0, messages: [] } };
    }
    __recent.set(__dedupKey, { at: __now, print: __print });
    if (__recent.size > 5000) {
        for (const [k, v] of __recent) { if (__now - v.at > PROPAGATE_DEDUP_MS) __recent.delete(k); }
    }

    // Default propagation options
    const { 
        useHolograms = true, 
        targetSpaces = null, 
        password = null,
        propagateToParents: wantParents = true,
        maxParentLevels = 15,
        // Set false to run ONLY the parent-hexagon climb and skip the partner
        // fan-out. Used by the hex-partner upcast below: the cell's own record
        // is mirrored with `inbound: [source]`, so leaving the federation
        // section on would bounce the item straight back to the holon it came
        // from. The parent climb is the only thing a cell hop should do.
        federateToPartners: wantPartners = true
    } = options;
    const propagateToParents = wantParents && allowH3;
    const federateToPartners = wantPartners && allowFederation;

    // A private scope never leaves as a plaintext copy: a hologram (pointer)
    // is fine — it resolves only for readers holding a key — but a detached
    // copy in another holon would be the plaintext.
    if (useHolograms === false && holosphere.isPrivate?.(holon, lens, data?.id)) {
        throw new Error(`propagate: ${lens}/${data?.id ?? ''} of ${holon} is private — share it instead of copying it`);
    }

    const result = {
        success: 0,
        errors: 0,
        skipped: 0,
        messages: [],
        parentPropagation: {
            success: 0,
            errors: 0,
            skipped: 0,
            messages: []
        }
    };

    try {
        // ================================ FEDERATION PROPAGATION ================================
        
        // Get federation info for this holon using getFederation
        const fedInfo = await getFederation(holosphere, holon, password);
        
        // Only propagate if we have outbound partners configured.
        if (federateToPartners && fedInfo && fedInfo.outbound && fedInfo.outbound.length > 0) {
            // Never propagate back to ourselves. Writing a hologram to the
            // source holon overwrites the original data with a self-
            // referencing pointer, and HoloSphere's get() then auto-deletes
            // it as a "broken hologram" (resolveHologram returns null because
            // the soul resolves to itself), silently destroying the entry.
            let spaces = fedInfo.outbound.filter(s => String(s) !== String(holon));
            // H3 cells are scalespace, not partners: off with the h3 policy.
            if (!allowH3) spaces = spaces.filter(s => !isHexHolon(s));

            if (targetSpaces && Array.isArray(targetSpaces) && targetSpaces.length > 0) {
                spaces = spaces.filter(space => targetSpaces.includes(space));
            }

            if (spaces.length > 0) {
                // Keep only partners whose outbound lens config includes this lens.
                spaces = spaces.filter(targetSpace => {
                    const spaceConfig = fedInfo.lensConfig?.[targetSpace];
                    if (!spaceConfig) {
                        result.messages.push(`No lens configuration for target space ${targetSpace}. Skipping propagation of lens '${lens}'.`);
                        result.skipped++;
                        return false;
                    }

                    const outboundLenses = Array.isArray(spaceConfig.outbound) ? spaceConfig.outbound : [];
                    const shouldPropagate = outboundLenses.includes('*') || outboundLenses.includes(lens);

                    if (!shouldPropagate) {
                        result.messages.push(`Propagation of lens '${lens}' to target space ${targetSpace} skipped: lens not in 'outbound' configuration.`);
                        result.skipped++;
                    }
                    return shouldPropagate;
                });

                if (spaces.length > 0) {
                    // Check if data is already a hologram
                    const isAlreadyHologram = holosphere.isHologram(data);

                    // Resolve our own holon's name once so every propagated
                    // payload carries it. Falls back to undefined (the field
                    // is omitted) so consumers can use the bare holon id.
                    const ownName = await getHolonName(holosphere, holon);

                    // For each target space, propagate the data
                    const propagatePromises = spaces.map(async (targetSpace) => {
                        try {
                            let payloadToPut;
                            const federationMeta = {
                                origin: holon,       // The space from which this data is being propagated
                                sourceLens: lens,    // The lens from which this data is being propagated
                                propagatedAt: Date.now(),
                                originalId: data.id,
                                ...(ownName ? { originName: ownName } : {})
                            };

                            if (useHolograms && !isAlreadyHologram) {
                                // Create a new hologram referencing the original data
                                const newHologram = holosphere.createHologram(holon, lens, data);
                                payloadToPut = {
                                    ...newHologram, // This will be { id: data.id, soul: 'path/to/original' }
                                    _federation: federationMeta
                                };
                            } else {
                                // Propagate existing data (could be a full object or an existing hologram)
                                // Make a shallow copy and update/add _federation metadata
                                payloadToPut = {
                                    ...data, 
                                    _federation: {
                                        ...(data._federation || {}), // Preserve existing _federation fields if any
                                        ...federationMeta // Add/overwrite with current propagation info
                                    }
                                };
                            }

                            // Never write a hologram to the holon its soul
                            // already points at — that overwrites the original
                            // record with a pointer to itself (a circular
                            // hologram that can never resolve, so get() logs
                            // "CIRCULAR … Breaking loop" forever). Two cases:
                            //   • target === source: the source already holds
                            //     the original; don't self-hologram it.
                            //   • forwarding a RECEIVED hologram back toward its
                            //     birthplace via a third hop (A→B propagates,
                            //     then B→A federation echoes the hologram — whose
                            //     soul still points at A — home). The plain
                            //     `target === holon` check misses this because
                            //     here `holon` is B, not A.
                            const soulTargetHolon =
                                payloadToPut && typeof payloadToPut.soul === 'string'
                                    ? parseSoulPath(payloadToPut.soul)?.holon
                                    : null;
                            if (
                                String(targetSpace) === String(holon) ||
                                (soulTargetHolon != null &&
                                    String(soulTargetHolon) === String(targetSpace))
                            ) {
                                result.skipped++;
                                result.messages.push(
                                    `Skipped self-referential propagation of ${data.id} to ${targetSpace} (hologram soul already points there).`
                                );
                                return true;
                            }

                            // Never overwrite the target's OWN real record with a
                            // federated hologram. Propagation writes with
                            // `disableHologramRedirection:true`, so a hologram put
                            // here CLOBBERS whatever is at targetSpace/id. If that
                            // slot already holds a real (non-hologram, non-deleted)
                            // object, overwriting it with a pointer is exactly what
                            // closes an A↔B cycle: A's source record becomes a pointer
                            // to B while B points back to A → a circular hologram that
                            // resolution would chase forever (historically a Gun
                            // map().on() fire-storm). The
                            // federated copy is meant to surface via the read-time
                            // `getFederated` overlay, never by clobbering local storage.
                            // Applies to EVERY propagation, hologram or full copy.
                            // It used to run only in hologram mode, which left the
                            // full-copy path free to blind-write the target — and a
                            // whole-record lens (a checklist and its `items`) is
                            // REPLACED by that write, not merged, so a partner's list
                            // was destroyed by an unrelated edit on ours.
                            const allowed = await mayPropagateInto(
                                holosphere, targetSpace, lens, data.id, holon, 1500
                            );
                            if (!allowed.ok) {
                                result.skipped++;
                                result.messages.push(
                                    `Skipped propagation of ${data.id} to ${targetSpace}: ${allowed.reason} — refusing to overwrite it.`
                                );
                                return true;
                            }

                            // Store in the target space with redirection disabled.
                            // preserveFederationMeta keeps the `_federation` provenance on the stored
                            // copy — that stamp is what lets propagateDeletion prove the copy is ours.
                            //
                            // An H3-cell partner with a configured reach is the one case that
                            // propagates FURTHER: the cell is a rung on the map's scalespace, and
                            // an item that stops there is invisible until the viewer zooms all the
                            // way in. So the cell's own put climbs `hops` parent levels, planting a
                            // pointer at each coarser hexagon. Awaited so this call's result
                            // reflects the whole climb; `federateToPartners: false` keeps the hop
                            // to parents only (the cell mirrors us as an inbound partner, and
                            // without that flag the item would bounce straight back).
                            const cellHops = isHexHolon(targetSpace)
                                ? normalizeHops(fedInfo.lensConfig?.[targetSpace]?.hops)
                                : 0;
                            await holosphere.put(targetSpace, lens, payloadToPut, null, {
                                disableHologramRedirection: true,
                                preserveFederationMeta: true,
                                ...(cellHops > 0
                                    ? {
                                        autoPropagate: true,
                                        awaitPropagation: true,
                                        propagationOptions: {
                                            useHolograms: true,
                                            federateToPartners: false,
                                            propagateToParents: true,
                                            maxParentLevels: cellHops
                                        }
                                    }
                                    : { autoPropagate: false })
                            });

                            result.success++;
                            return true;
                        } catch (error) {
                            result.errors++;
                            result.messages.push(`Error propagating ${data.id} to ${targetSpace}: ${error.message}`);
                            return false;
                        }
                    });
                    
                    await Promise.all(propagatePromises);
                } else {
                    result.messages.push('No valid target spaces for federation propagation after lens filtering.');
                }
            } else {
                result.messages.push('No valid target spaces found for federation propagation.');
            }
        } else {
            result.messages.push(`No federation found for ${holon} or no notification targets available.`);
        }
        
        // ================================ PARENT PROPAGATION ================================
        
        // Check if we should propagate to parent hexagons
        if (propagateToParents) {
            
            try {
                // Shared with propagateDeletion — a delete must retract copies
                // from exactly the hexagons this walk writes them to.
                const ancestry = parentHexagonsFor(holon, maxParentLevels);
                const { isValidH3, resolution: holonResolution, parents: parentHexagons } = ancestry;
                for (const message of ancestry.messages) {
                    result.parentPropagation.messages.push(message);
                }
                if (!isValidH3) {
                    result.parentPropagation.messages.push(`Skipping parent propagation for ${holon}.`);
                    result.parentPropagation.skipped++;
                }
                if (ancestry.error) {
                    console.error(`[Federation] ${ancestry.error}`);
                    result.parentPropagation.errors++;
                }
                
                if (isValidH3 && holonResolution !== undefined) {
                    if (parentHexagons.length > 0) {
                        result.parentPropagation.messages.push(`Found ${parentHexagons.length} parent hexagons to propagate to: ${parentHexagons.join(', ')}`);
                        
                        // Check if data is already a hologram (reuse from federation section)
                        const isAlreadyHologram = holosphere.isHologram(data);

                        // Resolve our own holon's name once for parent propagation
                        // (same as the federation block above).
                        const ownNameParent = await getHolonName(holosphere, holon);

                        // Propagate to each parent hexagon
                        const parentPropagatePromises = parentHexagons.map(async (parentHexagon) => {
                            try {
                                let payloadToPut;
                                const parentFederationMeta = {
                                    origin: holon,           // The original holon from which this data is being propagated
                                    sourceLens: lens,        // The lens from which this data is being propagated
                                    propagatedAt: Date.now(),
                                    originalId: data.id,
                                    propagationType: 'parent', // Indicate this is parent propagation
                                    parentLevel: holonResolution - h3.getResolution(parentHexagon), // How many levels up
                                    ...(ownNameParent ? { originName: ownNameParent } : {})
                                };

                                if (useHolograms && !isAlreadyHologram) {
                                    // Create a new hologram referencing the original data
                                    const newHologram = holosphere.createHologram(holon, lens, data);
                                    payloadToPut = {
                                        ...newHologram, // This will be { id: data.id, soul: 'path/to/original' }
                                        _federation: parentFederationMeta
                                    };
                                } else {
                                    // Propagate existing data (could be a full object or an existing hologram)
                                    // Make a shallow copy and update/add _federation metadata
                                    payloadToPut = {
                                        ...data, 
                                        _federation: {
                                            ...(data._federation || {}), // Preserve existing _federation fields if any
                                            ...parentFederationMeta // Add/overwrite with current propagation info
                                        }
                                    };
                                }
                                
                                // Same self-reference guard as partner
                                // propagation: never write a hologram to the
                                // holon its soul points at (would create a
                                // circular self-pointer that can never resolve).
                                const soulTargetHolonParent =
                                    payloadToPut && typeof payloadToPut.soul === 'string'
                                        ? parseSoulPath(payloadToPut.soul)?.holon
                                        : null;
                                if (
                                    String(parentHexagon) === String(holon) ||
                                    (soulTargetHolonParent != null &&
                                        String(soulTargetHolonParent) === String(parentHexagon))
                                ) {
                                    result.parentPropagation.skipped =
                                        (result.parentPropagation.skipped || 0) + 1;
                                    result.parentPropagation.messages.push(
                                        `Skipped self-referential parent propagation of ${data.id} to ${parentHexagon} (hologram soul already points there).`
                                    );
                                    return true;
                                }

                                // Same no-overwrite rule as partner propagation: two
                                // children of one hexagon can share a record id, so a
                                // blind write up the ancestry turns one child's edit
                                // into another child's data loss at every parent.
                                const parentAllowed = await mayPropagateInto(
                                    holosphere, parentHexagon, lens, data.id, holon, 1500
                                );
                                if (!parentAllowed.ok) {
                                    result.parentPropagation.skipped =
                                        (result.parentPropagation.skipped || 0) + 1;
                                    result.parentPropagation.messages.push(
                                        `Skipped parent propagation of ${data.id} to ${parentHexagon}: ${parentAllowed.reason} — refusing to overwrite it.`
                                    );
                                    return true;
                                }

                                // Store in the parent hexagon with redirection disabled and no further
                                // auto-propagation. preserveFederationMeta keeps the `_federation`
                                // stamp so the copy stays identifiable as ours (see propagateDeletion).
                                await holosphere.put(parentHexagon, lens, payloadToPut, null, {
                                    disableHologramRedirection: true,
                                    autoPropagate: false,
                                    preserveFederationMeta: true
                                });

                                result.parentPropagation.success++;
                                return true;
                            } catch (error) {
                                console.error(`[Federation] Error propagating ${data.id} to parent hexagon ${parentHexagon}: ${error.message}`);
                                result.parentPropagation.errors++;
                                result.parentPropagation.messages.push(`Error propagating ${data.id} to parent hexagon ${parentHexagon}: ${error.message}`);
                                return false;
                            }
                        });
                        
                        await Promise.all(parentPropagatePromises);
                    } else {
                        result.parentPropagation.messages.push(`No parent hexagons found for ${holon} (already at resolution 0 or max levels reached)`);
                        result.parentPropagation.skipped++;
                    }
                }
            } catch (error) {
                console.error(`[Federation] Error during parent propagation: ${error.message}`);
                result.parentPropagation.errors++;
                result.parentPropagation.messages.push(`Error during parent propagation: ${error.message}`);
            }
        }
        
        // ================================ END PARENT PROPAGATION ================================
        
        result.propagated = result.success > 0 || result.parentPropagation.success > 0;
        return result;
    } catch (error) {
        return {
            ...result,
            error: error.message
        };
    }
}

/**
 * Tracks a federated message across different chats
 * @param {object} holosphere - The HoloSphere instance
 * @param {string} originalChatId - The ID of the original chat
 * @param {string} messageId - The ID of the original message
 * @param {string} federatedChatId - The ID of the federated chat
 * @param {string} federatedMessageId - The ID of the message in the federated chat
 * @param {string} type - The type of message (e.g., 'quest', 'announcement')
 * @returns {Promise<void>}
 */
export async function federateMessage(holosphere, originalChatId, messageId, federatedChatId, federatedMessageId, type = 'generic') {
    const trackingKey = `${originalChatId}_${messageId}_fedmsgs`;
    const tracking = await holosphere.getGlobal('federation_messages', trackingKey) || {
        id: trackingKey,
        originalChatId,
        originalMessageId: messageId,
        type,
        messages: []
    };

    // Update or add the federated message info
    const existingMsg = tracking.messages.find(m => m.chatId === federatedChatId);
    if (existingMsg) {
        existingMsg.messageId = federatedMessageId;
        existingMsg.timestamp = Date.now();
    } else {
        tracking.messages.push({
            chatId: federatedChatId,
            messageId: federatedMessageId,
            timestamp: Date.now()
        });
    }

    await holosphere.putGlobal('federation_messages', tracking);
}

/**
 * Gets all federated messages for a given original message
 * @param {object} holosphere - The HoloSphere instance
 * @param {string} originalChatId - The ID of the original chat
 * @param {string} messageId - The ID of the original message
 * @returns {Promise<Object|null>} The tracking information for the message
 */
export async function getFederatedMessages(holosphere, originalChatId, messageId) {
    const trackingKey = `${originalChatId}_${messageId}_fedmsgs`;
    return await holosphere.getGlobal('federation_messages', trackingKey);
}

/**
 * Updates a federated message across all federated chats
 * @param {object} holosphere - The HoloSphere instance
 * @param {string} originalChatId - The ID of the original chat
 * @param {string} messageId - The ID of the original message
 * @param {Function} updateCallback - Function to update the message in each chat
 * @returns {Promise<void>}
 */
export async function updateFederatedMessages(holosphere, originalChatId, messageId, updateCallback) {
    const tracking = await getFederatedMessages(holosphere, originalChatId, messageId);
    if (!tracking?.messages) return;

    for (const msg of tracking.messages) {
        try {
            await updateCallback(msg.chatId, msg.messageId);
        } catch (error) {
        }
    }
}

/**
 * Resets all federation relationships for a space
 * @param {object} holosphere - The HoloSphere instance
 * @param {string} spaceId - The ID of the space to reset federation for
 * @param {string} [password] - Optional password for the space
 * @param {object} [options] - Reset options
 * @param {boolean} [options.notifyPartners=true] - Whether to notify federation partners about the reset
 * @param {string} [options.spaceName] - Optional name for the space (defaults to spaceId if not provided)
 * @returns {Promise<object>} - Result object with success/error info
 */
export async function resetFederation(holosphere, spaceId, password = null, options = {}) {
    if (!spaceId) {
        throw new Error('resetFederation: Missing required space ID');
    }

    const { 
        notifyPartners = true,
        spaceName = null
    } = options;

    const result = {
        success: false,
        federatedCount: 0,
        notifyCount: 0,
        partnersNotified: 0,
        errors: []
    };

    try {
        // Get current federation info to know what we're clearing
        const fedInfo = await getFederation(holosphere, spaceId, password);
        
        if (!fedInfo) {
            return {
                ...result,
                success: true,
                message: 'No federation configuration found for this space'
            };
        }

        const allPartners = fedInfo.federated || [];
        result.federatedCount = allPartners.length;
        result.inboundCount   = fedInfo.inbound?.length  || 0;
        result.outboundCount  = fedInfo.outbound?.length || 0;

        // Reset federation record to empty.
        const emptyFedInfo = {
            id: spaceId,
            name: spaceName || spaceId,
            federated: [],
            inbound: [],
            outbound: [],
            lensConfig: {},
            partnerNames: {},
            timestamp: Date.now()
        };
        await holosphere.putGlobal('federation', emptyFedInfo, password);

        // Tell each partner to drop us from their lists.
        if (notifyPartners && allPartners.length > 0) {
            const updatePromises = allPartners.map(async (partnerSpace) => {
                try {
                    const partnerFedInfo = await getFederation(holosphere, partnerSpace);
                    if (!partnerFedInfo) return false;

                    const sid = spaceId.toString();
                    if (partnerFedInfo.federated) {
                        partnerFedInfo.federated = partnerFedInfo.federated.filter(id => id !== sid);
                    }
                    if (partnerFedInfo.inbound) {
                        partnerFedInfo.inbound = partnerFedInfo.inbound.filter(id => id !== sid);
                    }
                    if (partnerFedInfo.outbound) {
                        partnerFedInfo.outbound = partnerFedInfo.outbound.filter(id => id !== sid);
                    }
                    if (partnerFedInfo.lensConfig) {
                        delete partnerFedInfo.lensConfig[sid];
                    }
                    if (partnerFedInfo.partnerNames) {
                        delete partnerFedInfo.partnerNames[sid];
                    }
                    partnerFedInfo.timestamp = Date.now();

                    await holosphere.putGlobal('federation', partnerFedInfo);
                    result.partnersNotified++;
                    return true;
                } catch (error) {
                    result.errors.push({ partner: partnerSpace, error: error.message });
                    return false;
                }
            });

            await Promise.all(updatePromises);
        }

        // Mark any federationMeta records inactive.
        for (const partnerSpace of allPartners) {
            try {
                const metaId    = `${spaceId}_${partnerSpace}`;
                const altMetaId = `${partnerSpace}_${spaceId}`;

                const meta = await holosphere.getGlobal('federationMeta', metaId) ||
                             await holosphere.getGlobal('federationMeta', altMetaId);

                if (meta) {
                    meta.status = 'inactive';
                    meta.endedAt = Date.now();
                    await holosphere.putGlobal('federationMeta', meta);
                }
            } catch {}
        }
        
        result.success = true;
        return result;
    } catch (error) {
        return {
            ...result,
            success: false,
            error: error.message
        };
    }
} 

// Export all federation operations as default
export default {
    federationStanding,
    federate,
    subscribeFederation,
    getFederation,
    getFederatedConfig,
    unfederate,
    removeNotify,
    getFederated,
    subscribeFederated,
    propagate,
    propagateDeletion,
    maybeMirrorToHexPartners,
    retractFromHexPartners,
    hexPartnersFor,
    isHexHolon,
    normalizeHops,
    invalidateFederationCache,
    federateMessage,
    getFederatedMessages,
    updateFederatedMessages,
    resetFederation
}; 