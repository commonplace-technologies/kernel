/**
 * ADR-108 K1 — `intersectCurves` before its solver has loaded.
 *
 * The solvers ride in a lazy chunk (`CurveIntersectionSolver.ts`) so they
 * stay off first paint. Until it has loaded, line and arc pairs are
 * answered by the closed forms the cutter always used (crossings only),
 * and every other pair is refused by name, with a sentence; the first
 * call starts the load. This file's module graph is fresh, so the first
 * test runs before anything has loaded it.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { LINE_CURVE, type EdgeCurve } from '../half-edge/EdgeCurve';
import { curveIntersectionSolverOrNull, intersectCurves, loadCurveIntersectionSolver, type CurveRef } from './CurveIntersection';

const line = (a: [number, number], b: [number, number]): CurveRef =>
    ({ curve: LINE_CURVE, start: new Vector3(a[0], a[1], 0), end: new Vector3(b[0], b[1], 0) });
const hump: EdgeCurve = {
    type: 'bezier-cubic',
    controls: [new Vector3(0, 0, 0), new Vector3(2, 3, 0), new Vector3(4, 3, 0), new Vector3(6, 0, 0)],
};
const humpRef: CurveRef = { curve: hump, start: new Vector3(0, 0, 0), end: new Vector3(6, 0, 0) };

describe('before the solver loads, then after', () => {
    it('line × line is answered at once; a Bézier is refused by name, and the load starts', () => {
        expect(curveIntersectionSolverOrNull()).toBeNull();
        const ll = intersectCurves(line([0, 0], [4, 4]), line([0, 4], [4, 0]));
        expect(ll.kind).toBe('ok');
        if (ll.kind === 'ok') {
            expect(ll.crossings).toHaveLength(1);
            expect(ll.crossings[0].point.distanceTo(new Vector3(2, 2, 0))).toBeLessThan(1e-12);
        }
        const lb = intersectCurves(line([-1, 1], [7, 1]), humpRef);
        expect(lb.kind).toBe('unsupported');
        if (lb.kind === 'unsupported') {
            expect(lb.reason).toBe('evaluator-not-loaded');
            expect(lb.message).toMatch(/loading/);
        }
    });

    it('once loaded, the same Bézier pair is answered', async () => {
        await loadCurveIntersectionSolver();
        expect(curveIntersectionSolverOrNull()).not.toBeNull();
        const lb = intersectCurves(line([-1, 1], [7, 1]), humpRef);
        expect(lb.kind).toBe('ok');
        if (lb.kind === 'ok') expect(lb.crossings).toHaveLength(2);
    });
});
