/**
 * The curve intersection solver's overlap search: the nearest point on a
 * curve that stands still over a span, a touch read once, and the
 * stretches two curves share from each contact to where they part.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { CurveCrossing } from './CurveIntersection';
import { findOverlaps, mergeContactRuns, projectOnto, togetherBeside } from './CurveOverlapSearch';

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

    it('keeps a pair as two without the curves to read', () => {
        const pair = [root(-5e-4, 1.3e-7), root(6e-4, 1.8e-7)];
        expect(mergeContactRuns(line.at, circle.at, pair, tol)).toHaveLength(2);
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
