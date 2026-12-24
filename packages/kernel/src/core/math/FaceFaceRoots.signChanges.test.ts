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

describe('signChanges — a dip the samples step over', () => {
    // A parabola dipping 2e-4 below zero over [0.071, 0.075]: no sample of
    // 16 or 32 lands inside it (the section of fuzz hunt fb9ff3ce53's case,
    // grazing just inside a face's rim).
    const h = (s: number) => 50 * (s - 0.073) ** 2 - 2e-4;
    const at = 0.073 - Math.sqrt(2e-4 / 50), to = 0.073 + Math.sqrt(2e-4 / 50);

    it('is two crossings when a touch predicate is given and calls the dip no touch', () => {
        expect(signChanges(h, 0, 1)).toEqual([]);
        const cuts = signChanges(h, 0, 1, undefined, () => false);
        expect(cuts.length).toBe(2);
        expect(cuts[0]).toBeCloseTo(at, 12);
        expect(cuts[1]).toBeCloseTo(to, 12);
    });

    it('is no crossing where the predicate calls its deepest point a touch', () => {
        expect(signChanges(h, 0, 1, undefined, (s) => Math.abs(s - 0.073) < 1e-3)).toEqual([]);
    });
});
