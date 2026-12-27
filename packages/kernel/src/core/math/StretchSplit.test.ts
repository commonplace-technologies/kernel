/**
 * The stretch split's `settled` changes (`StretchSplit.splitStretch`) and
 * the plane section's reading of them along a face's own boundary
 * (`BoundaryAlong.settledAlong`): a change of the inside test the caller
 * calls rounding is cut where it is seen, not bisected.
 */
import { describe, expect, it } from 'vitest';
import { changesBesideCuts, splitStretch } from './StretchSplit';
import { absorbAlong, settledAlong } from './BoundaryAlong';

describe('splitStretch with settled changes', () => {
    // Inside on [0.3, 0.7]; between 0.5 and 0.6 the test flickers (the
    // rounding of a curve along the boundary), changing at every sample.
    const flicker = (s: number) => (s >= 0.5 && s <= 0.6 ? Math.round(s * 1024) % 2 === 0 : s >= 0.3 && s <= 0.7);

    it('bisects every change when none is settled', () => {
        let reads = 0;
        const inside = (s: number) => { reads++; return s >= 0.3 && s <= 0.7; };
        const out = splitStretch(0, 1, null, inside);
        expect(out.map((p) => p.inside)).toEqual([false, true, false]);
        expect(out[1].s0).toBeCloseTo(0.3, 14);
        expect(out[1].s1).toBeCloseTo(0.7, 14);
        expect(reads).toBeGreaterThan(100);
    });

    it('cuts a settled change at the sample that sees it, and reads no bisection for it', () => {
        const settledAt = (i: number, n: number) => i / n > 0.5 && i / n <= 0.6;
        let reads = 0, bisecting = 0;
        const out = splitStretch(0, 1, null, (s) => {
            reads++;
            // A parameter off every sample grid is a bisection step.
            if (Math.round(s * 256) !== s * 256) bisecting++;
            return flicker(s);
        }, settledAt);
        // Every cut in the flicker lies on a sample.
        for (const p of out) {
            if (p.s0 > 0.5 && p.s0 <= 0.6) expect(p.s0 * 256).toBe(Math.round(p.s0 * 256));
        }
        // The two true ends are still bisected to rounding.
        expect(out.some((p) => Math.abs(p.s0 - 0.3) < 1e-14)).toBe(true);
        expect(out.some((p) => Math.abs(p.s1 - 0.7) < 1e-14)).toBe(true);
        expect(bisecting).toBeLessThan(reads);
        // Absorbed along the boundary, the flicker is one inside piece.
        const one = absorbAlong(out, (s) => s >= 0.45 && s <= 0.65);
        expect(one.map((p) => p.inside)).toEqual([false, true, false]);
    });
});

describe('settledAlong', () => {
    it('settles a change only inside a run of four samples along the boundary', () => {
        const along = (s: number) => s >= 0.25 && s <= 0.75;
        const settled = settledAlong(along);
        // Samples i − 2 … i + 1 of 16: all along for i = 6 … 11.
        const got = Array.from({ length: 17 }, (_, i) => settled(i, 16));
        expect(got.map((v, i) => (v ? i : -1)).filter((i) => i >= 0)).toEqual([6, 7, 8, 9, 10, 11]);
        // At the ends of the stretch there is no run around the change.
        expect(settledAlong(() => true)(1, 16)).toBe(false);
        expect(settledAlong(() => true)(16, 16)).toBe(false);
        expect(settledAlong(() => true)(2, 16)).toBe(true);
    });

    it('reads `near` once per parameter', () => {
        let reads = 0;
        const settled = settledAlong(() => { reads++; return true; });
        for (let i = 0; i <= 32; i++) settled(i, 32);
        expect(reads).toBe(33);
    });
});

/** A curve that goes into a face at a known cut and out again before the next sample point: the way out is found. */
describe('changesBesideCuts', () => {
    const [from, to] = [0.345766, 0.35715]; // between two of the 32, and of the 64, sample points
    const inside = (s: number) => s > from && s < to;

    it('finds the end the sampling steps over, on either side of the cut', () => {
        expect(splitStretch(0, 1, null, inside)).toEqual([{ s0: 0, s1: 1, inside: false }]);
        expect(changesBesideCuts([to], inside)).toEqual([expect.closeTo(from, 12)]);
        expect(changesBesideCuts([from], inside)).toEqual([expect.closeTo(to, 12)]);
    });

    it('adds nothing at a cut where the curve stays on one side past the next sample', () => {
        expect(changesBesideCuts([0.3], (s) => s > 0.3)).toEqual([]);
        expect(changesBesideCuts([0.3], () => false)).toEqual([]);
    });
});
