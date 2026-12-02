/**
 * ADR-122 D3 — the derived caches' byte budget (`CacheBudget.ts`).
 *
 * The list is least recently used first; past the cap the oldest entries
 * are evicted through their owner, never the newest; a touched entry moves
 * to the back; growth counts; a dropped entry leaves without an eviction.
 */
import { describe, expect, it } from 'vitest';
import { CacheBudget, type CacheOwner } from './CacheBudget';

function owner(): CacheOwner & { evicted: string[] } {
    const evicted: string[] = [];
    return { evicted, evict: (k) => { evicted.push((k as { name: string }).name); } };
}

const key = (name: string) => ({ name });

describe('CacheBudget', () => {
    it('evicts the least recently used past the cap', () => {
        const b = new CacheBudget(30);
        const o = owner();
        const [a, c, d] = [key('a'), key('c'), key('d')];
        b.register(o, a, 10);
        b.register(o, c, 10);
        b.register(o, d, 10);
        expect(o.evicted).toEqual([]);
        b.register(o, key('e'), 10);
        expect(o.evicted).toEqual(['a']);
        expect(b.stats).toEqual({ bytes: 30, entries: 3, evictions: 1 });
    });

    it('a touch makes an entry the most recently used', () => {
        const b = new CacheBudget(30);
        const o = owner();
        const ta = b.register(o, key('a'), 10);
        b.register(o, key('c'), 10);
        b.register(o, key('d'), 10);
        b.touch(ta);
        b.register(o, key('e'), 10);
        expect(o.evicted).toEqual(['c']);
    });

    it('growth counts toward the cap', () => {
        const b = new CacheBudget(30);
        const o = owner();
        b.register(o, key('a'), 10);
        const tc = b.register(o, key('c'), 10);
        b.grow(tc, 15);
        expect(o.evicted).toEqual(['a']);
        expect(b.stats.bytes).toBe(25);
    });

    it('keeps the newest entry even when it alone is over the cap', () => {
        const b = new CacheBudget(5);
        const o = owner();
        b.register(o, key('a'), 10);
        expect(o.evicted).toEqual([]);
        b.register(o, key('c'), 10);
        expect(o.evicted).toEqual(['a']);
        expect(b.stats.entries).toBe(1);
    });

    it('a dropped entry leaves without an eviction, and a dead ticket is inert', () => {
        const b = new CacheBudget(30);
        const o = owner();
        const ta = b.register(o, key('a'), 10);
        b.drop(ta);
        expect(b.stats).toEqual({ bytes: 0, entries: 0, evictions: 0 });
        b.touch(ta);
        b.grow(ta, 100);
        b.drop(ta);
        expect(b.stats).toEqual({ bytes: 0, entries: 0, evictions: 0 });
        expect(o.evicted).toEqual([]);
    });

    it('lowering the cap evicts down to it and tells subscribers', () => {
        const b = new CacheBudget(100);
        const o = owner();
        for (const n of ['a', 'c', 'd', 'e']) b.register(o, key(n), 10);
        let told = 0;
        const off = b.subscribe(() => { told++; });
        b.setCap(15);
        expect(o.evicted).toEqual(['a', 'c', 'd']);
        expect(told).toBe(1);
        off();
        b.setCap(100);
        expect(told).toBe(1);
        b.clear();
        expect(b.stats.entries).toBe(0);
    });

    it('an owner that touches the budget while evicting does not re-enter', () => {
        const b = new CacheBudget(10);
        const tickets: ReturnType<CacheBudget['register']>[] = [];
        const o: CacheOwner = { evict: () => { for (const t of tickets) b.grow(t, 1); } };
        tickets.push(b.register(o, key('a'), 10));
        tickets.push(b.register(o, key('c'), 10));
        expect(b.stats.entries).toBe(1);
    });
});
