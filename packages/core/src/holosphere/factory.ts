/**
 * UI-agnostic factory for `HoloSphere` instances.
 *
 * Every UI builds its `HoloSphere` here so the constructor is invoked in one
 * place; UI wrappers add only environment-specific concerns (svelte stores,
 * Node key files, etc.).
 *
 * The factory does NOT touch `localStorage` or the filesystem — callers
 * resolve their own private key and store location. What it does not get it
 * takes from the environment (`options.env`, else `process.env` where there
 * is one), so `createHoloSphere()` alone is a working instance:
 *
 *   - `appName`: `HOLONS_APP`, else `"Holons"`;
 *   - the wire, when neither `relays` nor `tenant` is given: the deployment's
 *     tenant and relays from `tenantFactoryOptions({ env })` —
 *     `HOLOSPHERE_RELAYS`, else the community relays. `relays: []` asks for
 *     a local-only instance. Under a test runner (`VITEST` set) the default
 *     is local-only, so unit tests never reach the network unless they name
 *     relays.
 *
 * It also reads HOLONS_ENV / HOLONS_ALLOW_PROD_WRITES (via `./env.ts`) for
 * the namespace guard. That keeps the core importable from any runtime
 * (browser, Node, edge).
 *
 * Every write is signed by `privateKey` and published to the relays. Reads
 * are enforced: for every holon that has someone defined to speak for it
 * (its key, its founded `_members` log, or its anchored records — see
 * `./authority.js`), only accepted authors' claims are shown; the rest waits
 * in `getPending`. `enforce: false` reads the open graph (tooling, forensics).
 */

import { HoloSphere } from 'holosphere';
import { attachLedger, type LedgerHost } from '../rea/attach.js';
import { attachRosterMirror, type RosterMirrorHost } from '../tasks/roster-mirror.js';
import { attachOnePerson, type OnePersonHost } from '../tasks/one-person.js';
import { attachRegistry, type RegistryHost } from './registry.js';
import { attachGroupState, type GroupStateHost } from '../holons/attach.js';
import { createWireRegistry } from 'holosphere/store';
import { createShiftIdentityWire, createShiftWire } from '../shifts/wire.js';
import { PROTOCOL_LENSES } from '../protocol/events.js';
import { FLOW_CLAIMS_LENS } from '../flows/claims.js';
import { FLOW_MINTS_LENS } from '../flows/mints.js';
import { PREMIUM_LENS } from '../premium/grants.js';
import { FLOW_RIGHTS_LENS } from '../flows/rights-log.js';
import { GOVERNANCE_VOTES_LENS } from '../governance/votes.js';
import type { ProjectionHook } from '../nostr/types.js';
import { createReadAuthority, roleOfSync, type VouchContext } from './authority.js';
import { assertNamespaceAllowed, defaultEnv, type EnvLike } from './env.js';
import { tenantFactoryOptions, tenantHoloSphereConfig } from '../tenant/policy.js';
import { ensureHolonSealed } from '../privacy/audience.js';
import type { TenantProfile } from '../tenant/profile.js';
import type { RemoteSigner } from './signers.js';

/** The app name an instance gets when neither the caller nor `HOLONS_APP` names one. */
export const DEFAULT_APP_NAME = 'Holons';

/**
 * Every append-only lens core writes (kind 1808): the protocol's own logs
 * plus each domain's. Registered on every HoloSphere the factory builds, so
 * a new log is readable on every surface the day it lands — no UI keeps its
 * own copy of this list.
 */
export const APPEND_LENSES: readonly string[] = [
  ...PROTOCOL_LENSES,
  FLOW_CLAIMS_LENS,
  FLOW_MINTS_LENS,
  FLOW_RIGHTS_LENS,
  GOVERNANCE_VOTES_LENS,
  PREMIUM_LENS,
];

/** Where the local store persists (see holosphere/STORE.md). */
export interface HoloSphereStoreOptions {
  /**
   * `'memory'` (default outside a browser; serverless functions, scripts),
   * `'indexeddb'` (default in a browser), `'file'` (long-lived Node hosts),
   * or `'auto'`.
   */
  adapter?: 'memory' | 'indexeddb' | 'file' | 'auto';
  /** Directory for the file adapter. */
  dir?: string;
  compactAfter?: number;
  /** Pre-built wire registry. Usually set for you by `standardWires`. */
  wire?: unknown;
}

/**
 * Lenses carried on their OWN standard Nostr kinds instead of the kind-30078
 * envelope, so records another Nostr app publishes are readable as an ordinary
 * lens. Omit this and nothing changes: every lens stays on the envelope.
 */
export interface StandardWireOptions {
  /**
   * NIP-52 community shifts, as published by Elinor. Enables
   * `getAll(holon, 'shifts')` and `getAll(holon, 'shifts_rsvp')`.
   *
   * Set `coordinatorPubkey` in production. Without it any author's occurrences
   * are accepted, which is fine against a relay you control and is not fine on
   * a shared one.
   */
  shifts?: { coordinatorPubkey?: string };
  /**
   * The kind-31926 identity directory, as a global lens. Supplies participant
   * names and collapses one person's several keys, so a cancel under one key
   * beats a signup under another. Enables `getAllGlobal('shift_identity')`.
   *
   * `providers` narrows the subscription by author; left open it fetches the
   * whole directory, which is what preserves the board's current behaviour of
   * honouring any provider.
   */
  shiftIdentity?: { providers?: string[] };
}

/** Relay-side extras: standard-kind projections and their reverse sync. */
export interface HoloSphereNostrOptions {
  syncTimeoutMs?: number;
  pageSize?: number;
  verbose?: boolean;
  projections?: ProjectionHook[];
  signerFor?: (userId: string | number) => string | Uint8Array | null | undefined;
  providerKey?: string | Uint8Array | null;
  reverseSync?: boolean;
  trustedAuthors?: (holon: string) => string[] | Promise<string[]>;
  reverseLookbackSec?: number;
  /**
   * NIP-42: relays to authenticate to when they challenge — `true` (all),
   * a list of URLs, or a predicate. Default none; a tenant profile sets it.
   */
  auth?: boolean | string[] | ((relayUrl: string) => boolean);
  /** Signs the relay-access events: kind-22242 AUTH and the NIP-43 join/leave (default: the instance key). */
  authSigner?: (template: { kind: number; created_at: number; tags: string[][]; content: string }) => unknown;
  /**
   * NIP-43: a ticket `{ claim, proof? }` (an invite link's relay claim, see
   * `@holons/core/org` `inviteRelayTicket`) to join the tenant relay with on
   * first connect, before any read or write.
   */
  claim?: { claim: string; proof?: string } | null;
  /** `false` skips NIP-43 (a shared-relay tenant has no gateway); a tenant profile sets it. */
  nip43?: boolean;
}

/**
 * Configuration for {@link createHoloSphere}.
 */
export interface CreateHoloSphereOptions {
  /** Application namespace (e.g. `"Holons"`, `"HolonsDebug"`). Default: `HOLONS_APP`, else `"Holons"`. */
  appName?: string;
  /** Private key as hex string or raw bytes. Resolved by the caller. */
  privateKey?: Uint8Array | string | null;
  /**
   * A remote signer in place of `privateKey` (org edition: the tenant's
   * NIP-46 signer through `remoteSignerFromBunker`). The secret key never
   * enters this process; writes, `_members` ops, logs, AUTH, the vault and
   * key grants all sign or decrypt through it. Standard-kind projections
   * are off for such an instance.
   */
  signer?: RemoteSigner | null;
  /**
   * Relay URLs — the wire. Omitted (with no `tenant`), the deployment's
   * relays from the environment (see the file header). `[]` is a local-only
   * instance (tests, offline tooling).
   */
  relays?: string[];
  /** Local store configuration. */
  store?: HoloSphereStoreOptions;
  /** Relay-side extras (projections, sync tuning). */
  nostr?: HoloSphereNostrOptions;
  /** Strict-mode toggle for holosphere. */
  strict?: boolean;
  /** When true, await `holosphere.ready()` before returning. */
  awaitReady?: boolean;
  /** Lenses carried on their own standard Nostr kinds (see {@link StandardWireOptions}). */
  standardWires?: StandardWireOptions;
  /**
   * Variables for the HOLONS_ENV namespace guard. Defaults to `process.env`
   * when available; browser callers may pass their own.
   */
  env?: EnvLike;
  /** Forward arbitrary extra keys to `HoloSphereConfig`. */
  extra?: Record<string, unknown>;
  /**
   * Keep the `rea_events` ledger in line with every economic write (see
   * `@holons/core/rea` `attachLedger`). On by default — every UI accounts
   * the same way. `false` only for tooling that must write raw records
   * (imports, forensics).
   */
  ledger?: boolean;
  /**
   * Keep every person a task or event names holding a hologram of it in their
   * own holon (see `@holons/core/tasks` `attachRosterMirror`). On by default —
   * adding someone to a card is the same on every UI. `false` only for
   * tooling that must write raw records (imports, forensics).
   */
  rosterMirror?: boolean;
  /**
   * Keep every holon whose settings are written listed in the global
   * `holons_registry` (see `attachRegistry`). On by default — a holon made on
   * any surface is findable from every other. `false` only for tooling that
   * must write raw records (imports, forensics).
   */
  registry?: boolean;
  /**
   * Republish a holon's NIP-29 group state when an admin writes its settings
   * doc or its DNA — the 39000 `about` is the purpose gene (see
   * `@holons/core/holons` `attachGroupState`, the one publisher of the group
   * state; the settings projection emits none). On by default; `false` for
   * raw tooling.
   */
  groupState?: boolean;
  /**
   * Extra append-only lenses (kind 1808, every signed entry kept — see
   * `@holons/core/protocol`). Core's own logs (`APPEND_LENSES`) are always
   * registered; pass a list to add an app's, or `false` for none at all.
   * Registering costs nothing until a lens is read or written.
   */
  appendLenses?: readonly string[] | false;
  /**
   * Authorized reads (default on): each holon's accepted authors decide what
   * a read returns; unsigned or foreign claims wait in `getPending`. The same
   * rule decides whose privacy grants are accepted. `false` reads the open
   * graph, as before — for tooling that must see everything.
   */
  enforce?: boolean;
  /**
   * The deployment's tenant profile (`resolveTenant` from
   * `@holons/core/tenant`). Omitted = the community edition, unchanged. An
   * `org` profile supplies the relays (unless `relays` is given), NIP-42
   * AUTH to them, seal-by-default, and turns federation / H3 / standard-kind
   * projections off unless the tenant enabled them. Carried on
   * `config.tenant` so core domains can ask (`tenantOf`).
   */
  tenant?: TenantProfile;
  /**
   * The genesis rule (holosphere/GENESIS.md): `authorities` are the keys that
   * found Telegram-born holons (the deployment's bot keys,
   * `HOLONS_GENESIS_AUTHORITIES` through `tenantFactoryOptions`); without
   * them those ids are pinned on first use like any legacy id.
   * `onConflict` hears of an earlier-dated genesis a reader ignored.
   */
  genesis?: {
    authorities?: readonly string[];
    onConflict?: (report: { holon: string; founder: string; ignored: string[] }) => void;
  };
}

/**
 * The options with what the caller left out taken from the environment: the
 * app name, and — unless the caller named `relays` or a `tenant` — the
 * deployment's wire, exactly as `tenantFactoryOptions({ env })` resolves it.
 */
export function withDefaults(options: CreateHoloSphereOptions): CreateHoloSphereOptions & { appName: string } {
  const env = options.env ?? defaultEnv();
  const appName = options.appName || String(env.HOLONS_APP ?? '').trim() || DEFAULT_APP_NAME;
  if (options.relays !== undefined || options.tenant !== undefined || env.VITEST) return { ...options, appName };
  const wire = tenantFactoryOptions({ env });
  return {
    ...options,
    appName,
    relays: wire.relays,
    ...(wire.tenant ? { tenant: wire.tenant } : {}),
    ...(options.genesis === undefined && wire.genesis ? { genesis: wire.genesis } : {}),
  };
}

/**
 * Build (and optionally `ready()`) a `HoloSphere` instance.
 *
 * Returns the instance synchronously when `awaitReady` is omitted/false, and
 * a `Promise<HoloSphere>` when it's true — matching the natural usage in each
 * UI (web awaits, bot uses sync).
 */
export function createHoloSphere(
  options: CreateHoloSphereOptions & { awaitReady: true }
): Promise<HoloSphere>;
export function createHoloSphere(options?: CreateHoloSphereOptions | string): HoloSphere;
export function createHoloSphere(
  input: CreateHoloSphereOptions | string = {}
): HoloSphere | Promise<HoloSphere> {
  const options = withDefaults(typeof input === 'string' ? { appName: input } : input);
  const { privateKey, signer, store, strict, awaitReady, standardWires, extra, ledger, rosterMirror, registry, groupState, appendLenses, enforce, tenant, genesis } = options;
  const appName = options.appName as string;
  assertNamespaceAllowed(appName, options.env ?? defaultEnv());

  // The tenant profile governs the wire: its relays (an explicit list still
  // wins), AUTH to them, and whether standard-kind projections may leave.
  const t = tenant ? tenantHoloSphereConfig(tenant) : null;
  const relays = options.relays ?? t?.relays;
  let nostr = options.nostr;
  if (t) {
    nostr = { ...(options.nostr ?? {}) };
    if (nostr.auth === undefined) nostr.auth = t.auth;
    // No gateway on a shared relay: never join, never ask for claims.
    if (nostr.nip43 === undefined && !t.nip43) nostr.nip43 = false;
    if (!t.projections) {
      nostr.projections = [];
      nostr.reverseSync = false;
    }
  }

  // A lens that owns a standard kind needs the store to consume that kind.
  // Built here so no UI has to know the registry exists.
  let storeCfg: (HoloSphereStoreOptions & { appendLenses?: string[] }) | undefined = store;
  if (standardWires?.shifts || standardWires?.shiftIdentity) {
    const wire = createWireRegistry();
    if (standardWires.shifts) wire.register(createShiftWire(standardWires.shifts));
    if (standardWires.shiftIdentity) wire.register(createShiftIdentityWire(standardWires.shiftIdentity));
    storeCfg = { ...(store ?? {}), wire };
  }
  // Core's logs ride along by default; an app adds its own.
  if (appendLenses !== false) {
    const lenses = [...new Set([...APPEND_LENSES, ...(appendLenses ?? [])])];
    storeCfg = { ...(storeCfg ?? {}), appendLenses: lenses };
  }

  // Who counts, per holon, for every read and for every grant: one rule,
  // one cache, wired into both layers. An explicit `signing` in `extra`
  // (test modes) keeps its own read mode.
  const authority = enforce === false ? null : createReadAuthority();
  const enforced = authority
    ? {
        signing: {
          enforce: 'authority',
          authority: (holo: HoloSphere, holon: string) => authority.authorityFor(holo, holon),
          vouch: (holo: HoloSphere, ctx: VouchContext) => authority.vouchFor(holo, ctx),
        },
        privacy: {
          acceptGrantFrom: (holo: HoloSphere, holon: string, lens: string, sender: string) => authority.acceptGrantFrom(holo, holon, lens, sender),
          // The vault obeys the same table as every read: a member's vault
          // counts, only an ambassador retires another key's.
          roleOf: (holo: HoloSphere, holon: string, pubkey: string) => roleOfSync(holo, holon, pubkey),
        },
      }
    : {};
  // Seal-by-default and the fan-out policy ride the holosphere's own
  // config keys (privacy.sealByDefault, publication); see PRIVACY.md.
  const instanceRef: { hs?: HoloSphere } = {};
  const tenantCfg: Record<string, unknown> = t && tenant
    ? {
        tenant,
        publication: t.publication,
        privacy: {
          ...((enforced as { privacy?: object }).privacy ?? {}),
          sealByDefault: t.sealByDefault,
          // A write that finds its holon unsealed seals it first (the
          // holon-wide scope), when this identity may; else it is refused.
          ...(t.sealByDefault ? { autoSeal: (holon: string) => (instanceRef.hs ? ensureHolonSealed(instanceRef.hs, holon) : false) } : {}),
        },
      }
    : {};
  const config: Record<string, unknown> = {
    appName,
    ...(privateKey !== undefined && !signer ? { privateKey } : {}),
    ...(signer ? { signer } : {}),
    ...(relays ? { relays } : {}),
    ...(storeCfg ? { store: storeCfg } : {}),
    ...(nostr ? { nostr } : {}),
    ...(strict !== undefined ? { strict } : {}),
    ...(genesis ? { genesis: { authorities: [...(genesis.authorities ?? [])], ...(genesis.onConflict ? { onConflict: genesis.onConflict } : {}) } } : {}),
    ...enforced,
    ...tenantCfg,
    ...(extra ?? {}),
  };

  const instance = new HoloSphere(config as any);
  instanceRef.hs = instance;
  // The rule the reads enforce, reachable for a UI that wants to say where a
  // key stands (`writeAcceptance`) and for tests.
  if (authority) (instance as unknown as { _readAuthority?: unknown })._readAuthority = authority;
  if (ledger !== false) attachLedger(instance as unknown as LedgerHost);
  if (rosterMirror !== false) attachRosterMirror(instance as unknown as RosterMirrorHost);
  if (registry !== false) attachRegistry(instance as unknown as RegistryHost);
  if (groupState !== false) attachGroupState(instance as unknown as GroupStateHost);
  // Outermost: the hooks above see a card as it is stored, each person once.
  attachOnePerson(instance as unknown as OnePersonHost);
  return awaitReady ? instance.ready().then(() => instance) : instance;
}
