/**
 * The march on a pair whose surfaces meet over a box much smaller than the
 * larger face (`finerSeedSize`, MarchSeeds.ts). ABC 00079111: a
 * push's cutter with a rounded floor sits across a 15 cm rod; the floor
 * dips below the rod near both ends of the cutter, two loops 2 mm long,
 * and the march seeded at the rod's 64th found one of them. The push
 * then kept both sides of the other end's cut (`sew:unbalanced-seam`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { faceFaceCurvesNow } from './FaceFaceIntersection';

/** The cubic Bézier controls of a quadratic `f` over `[t0, t1]` (degree-elevated). */
function cubicOfQuadratic(f: (t: number) => number, t0: number, t1: number): number[] {
    const q0 = f(t0), q2 = f(t1), q1 = 2 * f((t0 + t1) / 2) - (q0 + q2) / 2;
    return [q0, (q0 + 2 * q1) / 3, (2 * q1 + q2) / 3, q2];
}

/** A non-rational bicubic patch `z = f(x) + g(y)` over `[x0, x1] × [y0, y1]`, `f` and `g` quadratics (exact in Bézier form). */
function patch(x0: number, x1: number, y0: number, y1: number, f: (x: number) => number, g: (y: number) => number): Face {
    const F = cubicOfQuadratic(f, x0, x1), G = cubicOfQuadratic(g, y0, y1);
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(new Vector3(x0 + ((x1 - x0) * i) / 3, y0 + ((y1 - y0) * j) / 3, F[i] + G[j]));
            weights.push(1);
        }
    }
    const face = new HalfEdgeMesh().makeRationalBezierBicubicPatchFace(controls, weights);
    if (!face) throw new Error('patch: no face');
    return face;
}

describe('the march where two surfaces meet over a small box', () => {
    it('finds both short crossings, not one', () => {
        // A long shallow trough (100 × 10) and a small U-shaped floor (2 × 2)
        // across it: they cross along two lines 2 long, at x = ±√(0.3 / 0.4) less a hair
        // where the trough has fallen, far under the trough's 64th.
        const rod = patch(-50, 50, -5, 5, () => 0, (y) => -0.001 * y * y);
        const floor = patch(-1, 1, -1, 1, (x) => 0.4 * x * x - 0.3, () => 0);
        const res = faceFaceCurvesNow(rod, floor);
        if (res.kind !== 'intersection') throw new Error(res.message);
        expect(res.method).toBe('march');
        expect(res.curves).toHaveLength(2);
        const xs = res.curves.map((c) => c.point(0.5).x).sort((p, q) => p - q);
        for (const [x, sign] of [[xs[0], -1], [xs[1], 1]] as const) expect(Math.abs(x - sign * Math.sqrt(0.75))).toBeLessThan(1e-2);
        for (const c of res.curves) {
            expect(c.closed).toBe(false);
            for (let i = 0; i <= 8; i++) {
                const p = c.point(i / 8);
                expect(Math.abs(p.z - -0.001 * p.y * p.y)).toBeLessThan(1e-9);
                expect(Math.abs(p.z - (0.4 * p.x * p.x - 0.3))).toBeLessThan(1e-9);
            }
            // Across the floor, edge to edge.
            expect(Math.abs(Math.abs(c.point(0).y - c.point(1).y) - 2)).toBeLessThan(1e-9);
        }
    });

    it('finds both rulings across a narrow surface, not one', () => {
        // A round wall and a bore beside its axis meet along two lines as long
        // as the bore and about its radius apart (ABC 00067184): the march
        // seeded at the wall's scale found one, and passed over every seed
        // near it for the other.
        for (const [length, depth, r, shift] of [[80, 15, 0.6, 0], [80, 15, 1.6, 0.2], [80, 55, 0.9, -0.3], [55, 30, 0.9, 0], [55, 55, 1.2, 0]]) {
            const wall = patch(-4, 4, -length, 0, (x) => -0.125 * x * x, () => 0);
            const bore = patch(-2 * r, 2 * r, -length, depth - length, (x) => (x - shift) ** 2 / r - 0.6 * r, () => 0);
            for (const [f, g] of [[wall, bore], [bore, wall]] as const) {
                const res = faceFaceCurvesNow(f, g);
                if (res.kind !== 'intersection') throw new Error(res.message);
                expect(res.method).toBe('march');
                expect(res.curves).toHaveLength(2);
                for (const c of res.curves) {
                    expect(Math.abs(Math.abs(c.point(0).y - c.point(1).y) - depth)).toBeLessThan(1e-9);
                    const p = c.point(0.5);
                    expect(Math.abs(p.z + 0.125 * p.x * p.x)).toBeLessThan(1e-9);
                    expect(Math.abs(p.z - ((p.x - shift) ** 2 / r - 0.6 * r))).toBeLessThan(1e-9);
                }
            }
        }
    });
});
