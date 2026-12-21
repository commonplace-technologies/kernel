/**
 * The generic curve × surface solve splits a patch across the direction it
 * is long in. It used to read that from two corner
 * chords, which are zero along a row that closes on itself or an edge that
 * is a pole: the split then never cut that way, the boxes stopped
 * shrinking, and the pair budget ran out with nothing found (two crossings
 * of a closed loop came back as none, uncertified, after a second or more).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { bernsteinCurve, genericCurveSurface, netExtents, patchSurface, type Hom } from './CurveSurfaceSolve';

/** A degree-4 Bézier loop in `u` (first control = last), extruded one unit in `v`. */
function closedLoop() {
    const ring = [[1, 0], [1, 1.5], [-1.6, 0], [1, -1.5], [1, 0]];
    const controls: Vector3[] = [];
    for (let i = 0; i < 5; i++) for (let j = 0; j < 2; j++) controls.push(new Vector3(ring[i][0], ring[i][1], j));
    return patchSurface([{ controls, weights: new Array(10).fill(1), degreeU: 4, degreeV: 1, u0: 0, u1: 1, v0: 0, v1: 1 }]);
}

/** The unit sphere's octant as a degree (2, 2) rational patch whose `u = 0` edge is the pole. */
function octantPoleAtU0() {
    const s2 = Math.SQRT1_2;
    const rows: Array<[Vector3[], number[]]> = [
        [[new Vector3(0, 0, 1), new Vector3(0, 0, 1), new Vector3(0, 0, 1)], [1, s2, 1]],
        [[new Vector3(1, 0, 1), new Vector3(1, 1, 1), new Vector3(0, 1, 1)], [s2, 0.5, s2]],
        [[new Vector3(1, 0, 0), new Vector3(1, 1, 0), new Vector3(0, 1, 0)], [1, s2, 1]],
    ];
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { controls.push(rows[i][0][j].clone()); weights.push(rows[i][1][j]); }
    return patchSurface([{ controls, weights, degreeU: 2, degreeV: 2, u0: 0, u1: 1, v0: 0, v1: 1 }]);
}

describe('genericCurveSurface — the split axis', () => {
    it('finds both crossings of a line with a patch that closes on itself, certified', () => {
        const s = closedLoop();
        for (const [a, b, ys] of [
            [new Vector3(-3, 0.01, 0.5), new Vector3(3, 0.01, 0.5), null],
            [new Vector3(0.2, -3, 0.3), new Vector3(0.2, 3, 0.3), [-1, 1]],
        ] as const) {
            const r = genericCurveSurface(bernsteinCurve([a, b]), s, 1e-9);
            expect(r.certified).toBe(true);
            expect(r.points).toHaveLength(2);
            for (const p of r.points) expect(p.residual).toBeLessThanOrEqual(1e-9);
            if (ys) expect(r.points.map((p) => Math.sign(p.point.y)).sort()).toEqual(ys);
        }
    });

    it('finds the point at and beside a pole on a patch edge', () => {
        const s = octantPoleAtU0();
        for (const [a, b, z] of [
            [new Vector3(0.05, 0.07, 2), new Vector3(0.05, 0.07, -1), Math.sqrt(1 - 0.05 ** 2 - 0.07 ** 2)],
            [new Vector3(0, 0, 2), new Vector3(0, 0, 0.5), 1],
        ] as const) {
            const r = genericCurveSurface(bernsteinCurve([a, b]), s, 1e-9);
            expect(r.certified).toBe(true);
            expect(r.points).toHaveLength(1);
            expect(r.points[0].point.z).toBeCloseTo(z, 8);
        }
    });

    it('reads a closed row and a pole as long, not zero', () => {
        const h = (x: number, y: number, z: number): Hom => [x, y, z, 1];
        // 3 × 2 net: rows along u close (first = last); the v = 0 column is one point.
        const H = [h(0, 0, 0), h(0, 0, 1), h(2, 0, 0), h(2, 0, 1), h(0, 0, 0), h(0, 0, 1)];
        const [lu, lv] = netExtents(H, 2, 1);
        expect(lu).toBeCloseTo(4, 12);
        expect(lv).toBeCloseTo(1, 12);
    });
});
