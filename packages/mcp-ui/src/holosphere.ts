// Namespace + relays are resolved LAZILY (on first getHoloSphere/getApp call),
// never at module load. ES module imports are hoisted, so this module is
// evaluated before src/index.ts runs its dotenv loader — reading these at the
// top level would miss the monorepo root .env entirely and always fall back to
// 'HolonsDebug'. Resolving on demand makes the root .env the single source of
// truth (HOLONS_APP / HOLOSPHERE_RELAYS, with the legacy APPNAME as a
// fallback), matching how the bot and web read it.
import { createHoloSphere, resolveEnforce, type RemoteSigner } from '@holons/core/holosphere';
import { tenantFactoryOptions } from '@holons/core/tenant';
import { generateNsec, nsecToHex, projectionOptionsFor } from '@holons/core/nostr';
import { membersTrustedAuthors } from '@holons/core/holons';

function resolveApp(): string {
  return process.env.HOLONS_APP || process.env.APPNAME || 'HolonsDebug';
}

let hs: any;
// The app the live instance was built with — frozen at construction so getApp()
// always agrees with the connected store even if env changes afterwards.
let resolvedApp: string | undefined;

/**
 * The relays are the wire: every read syncs the touched (holon, lens) from
 * HOLOSPHERE_RELAYS (default: the production relays) into a local store, and
 * every write is published back as a signed kind-30078 event.
 *
 * The store is in memory by default (a fresh sync per process — right for a
 * short-lived stdio server). Set HOLOSPHERE_STORE_DIR to a writable directory
 * to keep a warm file-backed store across restarts; a long-running SSE server
 * then only catches up from its cursor. Every write is signed and published;
 * there is no signing mode.
 */
let signerSecret: string | null = null;

/** The instance's signing secret (64-hex), once `getHoloSphere` has run. */
export function getSignerSecret(): string | null {
  return signerSecret;
}

export async function getHoloSphere(): Promise<any> {
  if (hs) return hs;
  resolvedApp = resolveApp();
  // HOLOSPHERE_NSEC (nsec1… or hex) signs every write; without it a throwaway
  // key is generated here (rather than inside holosphere) so the standard-kind
  // projections are addressed to the same pubkey.
  const privateKey = nsecToHex((process.env.HOLOSPHERE_NSEC || '').trim() || generateNsec());
  signerSecret = privateKey;
  hs = await buildHoloSphere({ privateKey });
  return hs;
}

/**
 * A HoloSphere that signs as one user through their NIP-46 signer: one per
 * OAuth grant on the HTTP server. It keeps its own in-memory store (a shared
 * file store would mix two writers), and publishes no standard-kind
 * projections: those are the server's mirror, signed by the server's key.
 */
export async function createUserHoloSphere(signer: RemoteSigner): Promise<any> {
  resolvedApp ??= resolveApp();
  return buildHoloSphere({ signer });
}

async function buildHoloSphere(identity: { privateKey: string } | { signer: RemoteSigner }): Promise<any> {
  const app = resolvedApp ?? resolveApp();
  const dir = 'privateKey' in identity ? (process.env.HOLOSPHERE_STORE_DIR || '').trim() : '';
  let self: any;
  self = await createHoloSphere({
    appName: app,
    ...identity,
    // The relays and, for an organisation tenant, its profile (HOLONS_EDITION…).
    ...tenantFactoryOptions({ env: process.env }),
    store: dir ? { adapter: 'file', dir } : { adapter: 'memory' },
    // Shifts are carried on their own standard kinds, not the kind-30078
    // envelope. Registered here for the same reason the kiosk and the bot do
    // it: `lens_get(holon, 'shifts')` then returns the real schedule, and a
    // `lens_put` to it is REFUSED rather than writing a 30078 record that no
    // other surface would ever read.
    standardWires: {
      shifts: { coordinatorPubkey: process.env.SHIFTS_COORDINATOR_PUBKEY || undefined },
      shiftIdentity: {},
    },
    // Core registers its append-only logs (fund claims, mints, rights, votes —
    // kind 1808) itself: `flow_*` tools append to them and fold them;
    // `lens_put` to one is refused.
    nostr: {
      // Standard-kind projections for every lens (HOLOSPHERE_PROJECTIONS=off opts out).
      ...('privateKey' in identity
        ? projectionOptionsFor({ appName: app, privateKey: identity.privateKey, lenses: process.env.HOLOSPHERE_PROJECTIONS })
        : {}),
      // A member's kind-0 edit on any Nostr client folds back into their
      // `users` record here: a holon's seated keys are its trusted authors.
      trustedAuthors: (holon: string) => (self ? membersTrustedAuthors(self)(holon) : Promise.resolve([])),
    },
    // Authorized reads (HOLOSPHERE_ENFORCE=off reads the open graph).
    enforce: resolveEnforce(process.env.HOLOSPHERE_ENFORCE),
    awaitReady: true,
  });
  return self;
}

export function getApp(): string {
  return resolvedApp ?? resolveApp();
}
