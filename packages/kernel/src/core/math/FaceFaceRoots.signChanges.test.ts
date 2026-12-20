/**
 * `signChanges` with a `keep` filter: a change the filter rejects is
 * neither bisected nor returned, and every other change is found exactly
 * as without the filter (the resolution check still counts the rejected
 * ones, so it settles at the same resolution).
 */
import { describe, expect, it } from 'vitest';
import { signChanges } from './FaceFaceRoots';

describe('signChanges — keep filter', () => {
    const h = (s: number) => Math.sin(40 * s) + 0.2;

    it('returns the kept changes, bit for bit, without reading the rejected brackets inside', () => {
        const all = signChanges(h, 0, 1);
        expect(all.length).toBeGreaterThan(6);
        let reads = 0;
        const counted = (s: number) => { reads++; return h(s); };
        const kept = signChanges(counted, 0, 1, (lo) => lo < 0.5);
        // Each kept change is the unfiltered one, to the bit; those whose
        // bracket starts before 0.5 are kept, and none past it.
        for (const c of kept) expect(all).toContain(c);
        for (const c of all) if (c < 0.5) expect(kept).toContain(c);
        expect(kept.every((c) => c < 0.5 + 1 / 16)).toBe(true);
        expect(kept.length).toBeLessThan(all.length);
        // Unfiltered, every change is bisected: about fifty reads more each.
        let readsAll = 0;
        signChanges((s) => { readsAll++; return h(s); }, 0, 1);
        expect(reads).toBeLessThan(readsAll - 40 * (all.length - kept.length));
    });
});
