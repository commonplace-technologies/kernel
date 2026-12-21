/**
 * ADR-122 D3 — the derived caches' byte budget.
 *
 * A cache keyed on kernel objects (`FaceModelCache`'s models, keyed on
 * faces) registers each entry here with its approximate size. The budget
 * keeps every registered entry on one least-recently-used list and, when
 * the total passes the cap, asks the owners of the oldest entries to drop
 * them. Eviction never changes a result: an owner only caches what it can
 * build again, so a dropped entry is rebuilt on its next read.
 *
 * The list holds each entry's key weakly. An entry whose key is collected
 * (a face deleted, a mesh dropped) leaves the list through a
 * `FinalizationRegistry`, so registering never keeps a face alive.
 *
 * One budget for the host: it holds one document at a time, and the
 * caches are module-level `WeakMap`s keyed on that document's objects.
 * The cap is 128 MB (ruling, ADR-122 Q1), adjustable in the
 * developer settings (Document ▸ Memory).
 * @internal
 */

import { hostSetting, rememberHostSetting } from '../hostEnvironment';

/**
 * The default cap, in bytes (ADR-122 Q1).
 * @internal
 */
export const DEFAULT_CACHE_BUDGET_BYTES = 128 * 2 ** 20;

const STORAGE_KEY = 'cpt.cacheBudgetMB';

/**
 * Who drops an entry when the budget evicts it.
 * @internal
 */
export interface CacheOwner {
    /** Forget the entry for `key`; its next read rebuilds it. */
    evict(key: object): void;
}

/**
 * One registered entry: a node of the budget's recency list. The owner
 * keeps it beside its entry, to {@link CacheBudget.touch} on a hit and
 * {@link CacheBudget.grow} as the entry fills in lazily.
 * @internal
 */
export interface CacheTicket {
    readonly ref: WeakRef<object>;
    readonly owner: CacheOwner;
    bytes: number;
    prev: CacheTicket | null;
    next: CacheTicket | null;
    /** `false` once dropped, evicted or collected. */
    live: boolean;
}

/**
 * The counters the budget keeps (counts, for the tests and the bench).
 * @internal
 */
export interface CacheBudgetStats {
    /** Bytes registered and still held. */
    bytes: number;
    /** Entries held. */
    entries: number;
    /** Entries the budget evicted. */
    evictions: number;
}

/** @internal */
export class CacheBudget {
    private head: CacheTicket | null = null; // least recently used
    private tail: CacheTicket | null = null; // most recently used
    private _cap: number;
    private listeners = new Set<() => void>();
    private evicting = false;
    readonly stats: CacheBudgetStats = { bytes: 0, entries: 0, evictions: 0 };

    private readonly gone = new FinalizationRegistry<CacheTicket>((t) => {
        if (t.live) this.unlink(t);
    });

    constructor(capBytes: number = DEFAULT_CACHE_BUDGET_BYTES) {
        this._cap = capBytes;
    }

    /** The cap, in bytes. */
    get cap(): number { return this._cap; }

    /** Set the cap and evict down to it. */
    setCap(bytes: number): void {
        // NaN or Infinity would turn eviction off for good: ignored.
        if (!Number.isFinite(bytes)) return;
        this._cap = Math.max(0, bytes);
        this.evictToCap();
        for (const l of this.listeners) l();
    }

    /** Called when the cap changes. Returns the unsubscribe. */
    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => { this.listeners.delete(listener); };
    }

    /** Register `key`'s entry of `bytes`, as the most recently used. */
    register(owner: CacheOwner, key: object, bytes: number): CacheTicket {
        const t: CacheTicket = { ref: new WeakRef(key), owner, bytes, prev: null, next: null, live: true };
        this.gone.register(key, t, t);
        this.append(t);
        this.stats.bytes += bytes;
        this.stats.entries++;
        this.evictToCap();
        return t;
    }

    /** `t` was read: it becomes the most recently used. */
    touch(t: CacheTicket): void {
        if (!t.live || t === this.tail) return;
        this.detach(t);
        this.append(t);
    }

    /** `t`'s entry grew by `bytes`. */
    grow(t: CacheTicket, bytes: number): void {
        if (!t.live) return;
        t.bytes += bytes;
        this.stats.bytes += bytes;
        this.evictToCap();
    }

    /** The owner replaced or forgot `t`'s entry itself. */
    drop(t: CacheTicket): void {
        if (!t.live) return;
        this.gone.unregister(t);
        this.unlink(t);
    }

    /** Evict every entry. */
    clear(): void {
        while (this.head) this.evictOne();
    }

    private evictToCap(): void {
        if (this.evicting) return;
        this.evicting = true;
        try {
            // The newest entry stays even when it alone is over the cap:
            // its reader is using it now.
            while (this.stats.bytes > this._cap && this.head && this.head !== this.tail) this.evictOne();
        } finally {
            this.evicting = false;
        }
    }

    private evictOne(): void {
        const t = this.head!;
        this.gone.unregister(t);
        this.unlink(t);
        this.stats.evictions++;
        const key = t.ref.deref();
        if (key) t.owner.evict(key);
    }

    private unlink(t: CacheTicket): void {
        this.detach(t);
        t.live = false;
        this.stats.bytes -= t.bytes;
        this.stats.entries--;
    }

    private append(t: CacheTicket): void {
        t.prev = this.tail;
        t.next = null;
        if (this.tail) this.tail.next = t; else this.head = t;
        this.tail = t;
    }

    private detach(t: CacheTicket): void {
        if (t.prev) t.prev.next = t.next; else this.head = t.next;
        if (t.next) t.next.prev = t.prev; else this.tail = t.prev;
        t.prev = t.next = null;
    }
}

function storedCapBytes(): number {
    const mb = Number(hostSetting(STORAGE_KEY));
    if (Number.isFinite(mb) && mb > 0) return mb * 2 ** 20;
    return DEFAULT_CACHE_BUDGET_BYTES;
}

/**
 * The app's budget.
 * @internal
 */
export const cacheBudget = new CacheBudget(storedCapBytes());

/**
 * The cap in megabytes, for the settings rail.
 * @internal
 */
export function cacheBudgetMB(): number {
    return Math.round(cacheBudget.cap / 2 ** 20);
}

/**
 * Set the cap in megabytes and remember it on this machine.
 * @internal
 */
export function setCacheBudgetMB(mb: number): void {
    if (!(mb >= 0 && Number.isFinite(mb))) return;
    cacheBudget.setCap(mb * 2 ** 20);
    rememberHostSetting(STORAGE_KEY, String(mb));
}
