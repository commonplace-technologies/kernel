/**
 * The curve intersection solver's overlap search: the nearest point on a
 * curve that stands still over a span, a touch read once, and the
 * stretches two curves share from each contact to where they part.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { CurveCrossing } from './CurveIntersection';
import { besideOverlapEnd, findOverlaps, mergeContactRuns, pilesUpInside, projectOnto, togetherBeside } from './CurveOverlapSearch';

/**
 * A curve along x that stands still at x = 1 for t in [0.556, 0.59], as a
 * curve two surfaces share does through the span its trace gives a seam
 * crossing.
 */
const standsStill = {
    at: (t: number): Vector3 => new Vector3(t < 0.556 ? t / 0.556 : t <= 0.59 ? 1 : 1 + (t - 0.59), 0, 0),
};

describe('projectOnto', () => {
    it('finds the nearest point beside a span the curve stands still over', () => {
        // The scan's nearest samples (t = 36/64, 37/64) are both on the still span.
        const r = projectOnto(standsStill, new Vector3(0.995, 0, 0));
        expect(r.dist).toBeLessThan(1e-9);
        expect(r.t).toBeCloseTo(0.995 * 0.556, 9);
    });

    it('still finds a nearest point past the span', () => {
        const r = projectOnto(standsStill, new Vector3(1.2, 0, 0));
        expect(r.dist).toBeLessThan(1e-9);
        expect(r.t).toBeCloseTo(0.79, 9);
    });

    it('finds the nearest point just past a span the curve stands still over from its start', () => {
        // A curve on a closed surface starting across its seam: still for t in [0, 0.25]. The 17 scan samples on
        // the span read the same distance, and only the last of them brackets the nearest point.
        const seamFirst = { at: (t: number): Vector3 => new Vector3(t < 0.25 ? 0 : (t - 0.25) / 0.75, 0, 0) };
        const r = projectOnto(seamFirst, new Vector3(0.004, 0, 0));
        expect(r.dist).toBeLessThan(1e-9);
        expect(r.t).toBeCloseTo(0.253, 9);
    });
});

describe('mergeContactRuns', () => {
    // A line along x touching the circle of radius 1 about (0, 1, 0) at the origin.
    const line = { at: (t: number) => new Vector3(-1 + 2 * t, 0, 0) };
    const circle = { at: (t: number) => new Vector3(Math.sin((t - 0.5) * 2), 1 - Math.cos((t - 0.5) * 2), 0) };
    const tol = 4e-6;
    const root = (x: number, gap: number): CurveCrossing => ({
        point: new Vector3(x, 0, 0), tA: (x + 1) / 2, tB: 0.5 + Math.asin(x) / 2, tangent: true, gap,
    });
    const reach = Math.sqrt(2 * tol * 2);

    it('reads a pair of roots in a touch the curves part from as one touch, at the closer root', () => {
        // The curves stay within 4e-6 for |x| < 2.8e-3: two roots 1.1e-3 apart, 280 tolerances.
        const pair = [root(-5e-4, 1.3e-7), root(6e-4, 1.8e-7)];
        const out = mergeContactRuns(line.at, circle.at, pair, tol, { A: line, B: circle, reach });
        expect(out).toHaveLength(1);
        expect(out[0].point.x).toBe(-5e-4);
        expect(out[0].tangent).toBe(true);
    });

    it('reads a run with one root not flagged tangent (a grazing crossing) as one contact', () => {
        // A curve grazing another crosses it at an angle just past the tangent flag's; the roots beside it are flagged.
        const run = [root(-5e-4, 1.3e-7), { ...root(0, 0), tangent: false }, root(6e-4, 1.8e-7)];
        const out = mergeContactRuns(line.at, circle.at, run, tol, { A: line, B: circle, reach });
        expect(out).toHaveLength(1);
        expect(out[0].point.x).toBe(0);
    });

    it('keeps a run with no root flagged tangent as it is', () => {
        const pair = [{ ...root(-5e-4, 1.3e-7), tangent: false }, { ...root(6e-4, 1.8e-7), tangent: false }];
        expect(mergeContactRuns(line.at, circle.at, pair, tol, { A: line, B: circle, reach })).toHaveLength(2);
    });

    it('reads a pair of roots in a touch the curves stay together past the reach of as one dip', () => {
        // Together over |x| < 2.8e-3, past a reach of 1e-3: the curves do not part within it, but the gap is one dip.
        const pair = [root(-2e-4, 2e-8), root(3e-4, 4.5e-8)];
        const out = mergeContactRuns(line.at, circle.at, pair, tol, { A: line, B: circle, reach: 1e-3 });
        expect(out).toHaveLength(1);
        expect(out[0].point.x).toBe(-2e-4);
    });

    it('keeps a pair as two without the curves to read', () => {
        const pair = [root(-5e-4, 1.3e-7), root(6e-4, 1.8e-7)];
        expect(mergeContactRuns(line.at, circle.at, pair, tol)).toHaveLength(2);
    });

    describe('where the circle stands still at the touch', () => {
        // The circle standing still at the touch point for t in [0.5, 0.52], as a curve two surfaces share does
        // through the span its trace gives a seam crossing; the line is read as the second curve.
        const at = (s: number) => circle.at(s);
        const still = { at: (t: number) => at(t < 0.5 ? t : t <= 0.52 ? 0.5 : 0.5 + (t - 0.52) / 0.96) };
        const rootOn = (x: number, gap: number, tA: number): CurveCrossing => ({ point: new Vector3(x, 0, 0), tA, tB: (x + 1) / 2, tangent: true, gap });
        const after = (x: number) => 0.52 + (Math.asin(x) / 2) * 0.96;

        it('reads a root at the still span and one past it as one touch', () => {
            // Halfway along both curves' parameters the circle is still at the touch, 3e-4 off the line's halfway
            // point but on the line (a loft's section touching a box's edge: fuzz hunt fb9ff3ce53, run 115).
            const pair = [rootOn(0, 0, 0.5), rootOn(6e-4, 1.8e-7, after(6e-4))];
            const out = mergeContactRuns(still.at, line.at, pair, tol, { A: still, B: line, reach });
            expect(out).toHaveLength(1);
            expect(out[0].point.x).toBe(0);
        });

        it('keeps two roots at either end of the still span, one point read twice, as two', () => {
            const pair = [rootOn(0, 0, 0.5), rootOn(4.2e-6, 1e-11, after(4.2e-6))];
            expect(mergeContactRuns(still.at, line.at, pair, tol, { A: still, B: line, reach })).toHaveLength(2);
        });
    });

    it('keeps a run the curves never part from (a shared stretch) as it is', () => {
        const other = { at: (t: number) => new Vector3(-1 + 2 * t, 1e-7, 0) };
        const run = [root(-0.2, 1e-7), root(0, 1e-7), root(0.2, 1e-7)];
        const out = mergeContactRuns(line.at, other.at, run.map((r) => ({ ...r, tB: r.tA })), tol, { A: line, B: other, reach: 0.5 });
        expect(out).toHaveLength(3);
    });
});

describe('findOverlaps, parting', () => {
    // A curve whose two ends lie on a line, leaving it at a small angle from
    // each and 4 bands off it at the middle: off it by 16·s·(1 − s) bands,
    // within one for s up to (1 − √0.75)/2 from each end. A plane pushed
    // 2.5e-6 up a loft from its rim cut a curve leaving the rim circle so
    // from both its ends; the stretches were searched for only beside a
    // lone contact, and read as thousands of tangent crossings.
    const tol = 1e-8;
    const bowed = { at: (s: number) => new Vector3(3 * s, 16 * tol * s * (1 - s), 0) };
    const line = { at: (t: number) => new Vector3(3 * t, 0, 0) };
    const edge = (1 - Math.sqrt(0.75)) / 2;

    it('finds no stretch between the two contacts unasked', () => {
        const r = findOverlaps(bowed, line, tol);
        expect(r.overlaps).toEqual([]);
        expect(r.contacts.map((c) => c.s)).toEqual([0, 1]);
    });

    it('finds the stretch shared from each of the two contacts when asked', () => {
        const r = findOverlaps(bowed, line, tol, true);
        const parts = r.overlaps.map((o) => [Math.min(...o.a), Math.max(...o.a)]);
        expect(parts.length).toBe(2);
        expect(parts[0][0]).toBe(0);
        expect(Math.abs(parts[0][1] - edge)).toBeLessThan(1e-6);
        expect(Math.abs(parts[1][0] - (1 - edge))).toBeLessThan(1e-6);
        expect(parts[1][1]).toBe(1);
    });

    it('reads the curves together beside a contact only outside a stretch already found', () => {
        expect(togetherBeside(bowed, line, 0, tol)).toBe(true);
        expect(togetherBeside(bowed, line, 0, tol, [{ a: [0, edge], b: [0, edge], points: [bowed.at(0), bowed.at(edge)] }])).toBe(false);
    });
});

describe('pilesUpInside', () => {
    // The first solve beside a contact on the loft's rim (fuzz hunt
    // hang-verbs-frame): 7, 18, 75, 280 crossings at four resolutions, all
    // but the two at the stretch's ends inside it.
    const stretch = [{ a: [0, 0.08] as [number, number], b: [0.9, 1] as [number, number], points: [new Vector3(), new Vector3()] as [Vector3, Vector3] }];
    const at = (tA: number): CurveCrossing => ({ point: new Vector3(tA, 0, 0), tA, tB: 0, tangent: false, gap: 0 });
    const inside = (n: number) => Array.from({ length: n }, (_, k) => at(0.08 * (k + 1) / (n + 1)));

    it('gives up where the crossings inside a shared stretch more than double', () => {
        expect(pilesUpInside(stretch, [at(0), ...inside(16), at(0.08)], [at(0), ...inside(5), at(0.08)])).toBe(true);
    });

    it('keeps going below the count, or where they do not double', () => {
        expect(pilesUpInside(stretch, inside(3), inside(1))).toBe(false);
        expect(pilesUpInside(stretch, inside(16), inside(9))).toBe(false);
    });

    it('counts only the crossings inside, not at its ends or outside it', () => {
        const ends = [at(0), at(0.08), ...Array.from({ length: 12 }, (_, k) => at(0.5 + k / 100))];
        expect(pilesUpInside(stretch, ends, [])).toBe(false);
    });
});

describe('besideOverlapEnd', () => {
    // A line leaving the circle of radius 1 about (0, 1, 0) tangentially at the origin, where both start.
    const line = { at: (t: number) => new Vector3(t, 0, 0) };
    const circle = { at: (t: number) => new Vector3(Math.sin(t), 1 - Math.cos(t), 0) };
    const tol = 4e-6;
    const start = { a: [0, 1e-6] as [number, number], b: [0, 1e-6] as [number, number], points: [line.at(0), line.at(1e-6)] as [Vector3, Vector3] };

    it('takes a root where the curves are still together beside the stretch they share', () => {
        // The gap at x is x^2 / 2: 5e-9 at 1e-4.
        expect(besideOverlapEnd(line, circle, start, 1e-4, tol, 3e-3)).toBe(true);
    });

    it('leaves a root the curves part before', () => {
        // Apart past x = 2.8e-3.
        expect(besideOverlapEnd(line, circle, start, 5e-3, tol, 1e-2)).toBe(false);
    });

    it('leaves a root past the reach', () => {
        expect(besideOverlapEnd(line, circle, start, 2e-3, tol, 1e-3)).toBe(false);
    });
});
