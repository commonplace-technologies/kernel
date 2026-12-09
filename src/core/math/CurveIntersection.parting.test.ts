/**
 * Two curves sharing a stretch that runs from one curve's end to where
 * they part, with no contact at the other end: the shared stretch is an
 * overlap, not thousands of tangent crossings (ABC 0007 00075319, ABC
 * 00063470: a marched curve laid along a patch's Bézier edge).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { intersectCurves, loadCurveIntersectionSolver, type CurveRef } from './CurveIntersection';

beforeAll(async () => { await loadCurveIntersectionSolver(); });

const V = (x: number, y: number, z = 0) => new Vector3(x, y, z);

/** The stretch `[t0, 1]` of the cubic `c`, as a cubic (de Casteljau). */
function tail(c: BezierCurve, t0: number): BezierCurve {
    const lerp = (a: Vector3, b: Vector3) => a.clone().lerp(b, t0);
    const [p0, p1, p2, p3] = c.controls;
    const a = lerp(p0, p1), b = lerp(p1, p2), d = lerp(p2, p3);
    const e = lerp(a, b), f = lerp(b, d);
    return { type: 'bezier-cubic', controls: [lerp(e, f), f, d, p3.clone()] };
}

const ref = (c: BezierCurve): CurveRef => ({ curve: c, start: c.controls[0].clone(), end: c.controls[3].clone() });

describe('intersectCurves: a stretch shared up to where the curves part', () => {
    for (const k of [1, 1e-2, 100]) {
        it(`is an overlap, the rest crossing nowhere (scale ${k})`, () => {
            const tol = 1e-8 * k;
            const edge: BezierCurve = { type: 'bezier-cubic', controls: [V(0, 0), V(k, 2 * k), V(2 * k, -k), V(3 * k, k)] };
            // The edge's last 70%, its first control lifted off by 3 bands:
            // off the edge by 3·(1 − s)³ bands, inside one from s = 1 − 3^(−1/3).
            const cut = tail(edge, 0.3);
            cut.controls[0].z += 3 * tol;
            const r = intersectCurves(ref(cut), ref(edge), { tol });
            expect(r.kind).toBe('ok');
            if (r.kind !== 'ok') return;
            expect(r.overlaps.length).toBe(1);
            const [o] = r.overlaps;
            expect(Math.max(...o.a)).toBeCloseTo(1, 9);
            expect(Math.abs(Math.min(...o.a) - (1 - 3 ** (-1 / 3)))).toBeLessThan(1e-3);
            expect(r.crossings.length).toBeLessThanOrEqual(1);
            // Each scale is about 2 s on a fast machine and 3 to 5 s on a
            // loaded four-core runner: past vitest's 5 s default there.
        }, 30_000);
    }

    it('reads two curves that touch at an end and then part as one contact, no overlap', () => {
        const a: BezierCurve = { type: 'bezier-cubic', controls: [V(0, 0), V(1, 1), V(2, 1), V(3, 0)] };
        const b: BezierCurve = { type: 'bezier-cubic', controls: [V(3, 0), V(4, -1), V(5, -1), V(6, 0)] };
        const r = intersectCurves(ref(a), ref(b), { tol: 1e-8 });
        expect(r.kind).toBe('ok');
        if (r.kind === 'ok') expect(r.overlaps).toEqual([]);
    });
});
