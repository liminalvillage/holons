// SPDX-License-Identifier: AGPL-3.0-or-later

export interface NostrEvent {
    id: string;
    pubkey: string;
    created_at: number;
    kind: number;
    tags: string[][];
    content: string;
    sig: string;
}

export type RecordOrigin = 'local' | 'remote' | 'raw' | 'import';

export interface StoreRecord<T = any> {
    addr: string;
    holon: string | null;
    lens: string;
    id: string;
    item: T;
    created_at: number;
    pubkey: string | null;
    eventId: string;
    origin: RecordOrigin;
}

export interface Cursor {
    since: number;
    syncedAt: number;
}

export type StoreOp =
    | { t: 'rec'; v: StoreRecord }
    | { t: 'evt'; v: NostrEvent }
    | { t: 'evt-del'; id: string }
    | { t: 'priv'; k: string; v: string }
    | { t: 'priv-del'; k: string }
    | { t: 'cur'; k: string; v: Cursor }
    | { t: 'out'; v: NostrEvent }
    | { t: 'out-del'; id: string };

export interface StoreSnapshot {
    records: StoreRecord[];
    events: NostrEvent[];
    private: [string, string][];
    cursors: [string, Cursor][];
    /** Published events awaiting a relay OK (absent in snapshots written before v3). */
    outbox?: NostrEvent[];
}

export interface StoreAdapter {
    kind?: string;
    open(): Promise<StoreSnapshot | null>;
    append(ops: StoreOp[]): Promise<void>;
    snapshot(full: StoreSnapshot): Promise<void>;
    clear(): Promise<void>;
    close(): Promise<void>;
}

export interface WatchMeta {
    tombstone: boolean;
    /** A sealed record this instance holds no key for. */
    locked: boolean;
    created_at: number;
    pubkey: string | null;
    eventId: string;
    origin: RecordOrigin;
    replay: boolean;
}

export type WatchCallback<T = any> = (item: T, id: string, meta: WatchMeta) => void;

export type ApplyReason = 'seen' | 'kind' | 'foreign' | 'malformed' | 'invalid' | 'stale' | 'future';

export interface ApplyResult {
    applied: boolean;
    reason?: ApplyReason;
    /** The first record the event touched (the only one, for every kind but a multi-address NIP-09 kind 5). */
    record?: StoreRecord;
    /** Every record the event changed, when it applied. */
    records?: StoreRecord[];
}

export interface StoreOptions {
    appName: string;
    adapter: StoreAdapter | (() => Promise<StoreAdapter> | StoreAdapter);
    kind?: number;
    compactAfter?: number;
    /** Opens sealed envelopes (see sealed.js); installable later via `setUnseal`. */
    unseal?: Unsealer;
}

/** Opens a sealed envelope, or returns null when no key fits. */
export type Unsealer = (claim: { holon: string | null; lens: string; id: string; sealed: SealedContent; event: NostrEvent }) => Record<string, unknown> | null;

/** NIP-44 ciphertext inside a kind-30078 envelope (see sealed.js). */
export interface SealedContent {
    enc: 'nip44';
    v: 2;
    kid: string;
    ct: string;
    /** The item's content key wrapped under the lens key; absent on self-sealed records. */
    k?: string;
}

/** The record kept for a sealed event no key opens. */
export interface LockedStub {
    id: string;
    _locked: true;
    _kid: string | null;
}

export function isTombstone(item: unknown): boolean;
export function isLocked(item: unknown): item is LockedStub;
export function decodeEvent(event: NostrEvent, unseal?: Unsealer | null): { holon: string | null; lens: string; id: string; item: any; sealed?: SealedContent } | null;

export class Store {
    constructor(opts: StoreOptions);
    readonly appName: string;
    readonly kind: number;
    adapter: StoreAdapter | null;

    open(): Promise<this>;
    flush(): Promise<void>;
    compact(): Promise<void>;
    clear(): Promise<void>;
    close(): Promise<void>;
    snapshot(): StoreSnapshot;
    stats(): { records: number; events: number; private: number; cursors: number; outbox: number; lenses: number; holons: number; watchers: number; adapter: string | null };

    apply(event: NostrEvent, opts?: { origin?: RecordOrigin; verify?: boolean }): ApplyResult;
    putRaw<T extends object>(holon: string | null, lens: string, id: string, item: T, opts?: { origin?: RecordOrigin }): StoreRecord<T>;
    nextCreatedAt(holon: string | null, lens: string, id: string): number;

    get<T = any>(holon: string | null, lens: string, id: string): StoreRecord<T> | undefined;
    list<T = any>(holon: string | null, lens: string, opts?: { includeDeleted?: boolean; includeLocked?: boolean }): StoreRecord<T>[];
    listKeys(holon: string | null, lens: string, opts?: { includeDeleted?: boolean; includeLocked?: boolean }): string[];
    listLenses(holon: string | null): string[];
    listHolons(): string[];
    getEvents(holon: string | null, lens: string, id: string): NostrEvent[];
    listEventIds(holon: string | null, lens: string): string[];
    getBacklinks(soul: string): string[];
    soulOf(holon: string | null, lens: string, id: string): string;

    watch<T = any>(holon: string | null, lens: string, cb: WatchCallback<T>, opts?: { replay?: boolean }): () => void;

    getCursor(holon: string | null, lens: string): Cursor | null;
    setCursor(holon: string | null, lens: string, since: number): Cursor;

    /** Who may found which holon (genesis.js), set by the owning HoloSphere. */
    genesisPolicy: GenesisPolicy | null;
    /** The founder this reader pinned for an `open`-class holon (trust on first use), or null. */
    getGenesisPin(holon: string): string | null;
    setGenesisPin(holon: string, pubkey: string): { pubkey: string; pinnedAt: number };

    /** Keep a published event until a relay acknowledges it; returns the ids of unsent older claims at the same replaceable coordinate it evicted. */
    outboxAdd(event: NostrEvent): string[];
    outboxRemove(id: string): boolean;
    /** Events awaiting a relay, oldest first. */
    outboxList(): NostrEvent[];
    outboxSize(): number;

    privatePut(scope: string, lens: string, key: string, cipher: string): void;
    privateGet(scope: string, lens: string, key: string): string | undefined;
    privateList(scope: string, lens: string): { key: string; cipher: string }[];
    privateDelete(scope: string, lens: string, key: string): boolean;
    privateClear(scope: string, lens: string): number;

    /** Install the function that opens sealed envelopes. */
    setUnseal(fn: Unsealer | null): void;
    /** Re-decode the sealed records of a lens (or all) against the current keys; returns how many changed. */
    rescan(opts?: { holon?: string | null; lens?: string }): number;

    exportEvents(opts?: { holon?: string | null; lens?: string; authors?: string[] }): NostrEvent[];
    importEvents(events: NostrEvent[], opts?: { origin?: RecordOrigin }): { received: number; applied: number; rejected: number };
}

/** A store's genesis policy (see genesis.js). */
export interface GenesisPolicy {
    /** Keys that found Telegram-born holons (the deployment's bot keys). */
    authorities?: Iterable<string> | (() => Iterable<string>);
    /** Called once per (holon, key) when an earlier-dated genesis by another key is ignored. */
    onConflict?: (report: { holon: string; founder: string; ignored: string[] }) => void;
    /** May a trust-on-first-use pin be recorded for this holon now (its `_members` log fully pulled)? Default: yes. */
    mayPin?: (holon: string) => boolean;
}
