/**
 * A cut that ends on an edge the two faces share a curve with
 * (`endOnRim`), read by the solve through one point
 * (`FaceFaceCurvesOptions.through`).
 *
 * Two exact bicubic patches over the same (x, z) square: `wall` is
 * y = x²/4, and `face` stands off it by z · g(x, z). They share the edge
 * z = 0, and besides it meet where g = 0. ABC 00067529 has both cases: a
 * push's round wall beside a drilled hole's rim.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { toleranceContext } from '../ToleranceContext';
import { Vector3 } from './linear';
import { faceFaceCurvesNow } from './FaceFaceIntersection';

/** Cubic Bézier coefficients of 1, t, t² over [0, 1]. */
const POWERS = [[1, 1, 1, 1], [0, 1 / 3, 2 / 3, 1], [0, 0, 1 / 3, 1]];
/** The same of 1, x, x² with x = 2t − 1. */
const IN_X = [POWERS[0], POWERS[1].map((t) => 2 * t - 1), POWERS[2].map((t2, i) => 4 * t2 - 4 * POWERS[1][i] + 1)];

/** The graph y = Σ c·xⁱ·zʲ over x in [−1, 1], z in [0, 1], one bicubic patch. */
function graph(terms: ReadonlyArray<readonly [c: number, i: number, j: number]>): Face {
    const controls: Vector3[] = [];
    for (let u = 0; u < 4; u++) for (let v = 0; v < 4; v++) {
        controls.push(new Vector3(IN_X[1][u], terms.reduce((y, [c, i, j]) => y + c * IN_X[i][u] * POWERS[j][v], 0), POWERS[1][v]));
    }
    const face = new HalfEdgeMesh().makeRationalBezierBicubicPatchFace(controls, controls.map(() => 1));
    if (!face) throw new Error('no face');
    return face;
}

const wall = () => graph([[1 / 4, 2, 0]]);
const BAND = 2e-5;

/** The end nearest the shared edge of what is traced through `p`. */
function lands(face: Face, p: Vector3): Vector3 {
    const r = toleranceContext.withLinear(BAND, () => faceFaceCurvesNow(wall(), face, { through: { point: p, band: BAND } }));
    if (r.kind !== 'intersection') throw new Error(r.kind);
    const ends = r.curves.flatMap((c) => [c.point(0), c.point(1)]);
    expect(ends.length).toBeGreaterThan(0);
    return ends.reduce((a, b) => (b.z < a.z ? b : a));
}

describe('endOnRim', () => {
    it('lands where the two faces touch without crossing: g = z − x²', () => {
        const face = graph([[1 / 4, 2, 0], [1, 0, 2], [-1, 2, 1]]);
        expect(lands(face, new Vector3(0.7, 0.7 ** 2 / 4, 0.7 ** 2)).length()).toBeLessThan(BAND);
    });

    it.each([0, 1e-7, 1e-5, 1e-3])('traces the whole cut from a point %f inside a side it does not share', (d) => {
        const at = (x: number) => new Vector3(x, x * x / 4, (1 + x / 4) / 2);
        const face = graph([[1 / 4, 2, 0], [1, 0, 1], [-1 / 2, 0, 0], [-1 / 8, 1, 0]]);
        expect(lands(face, at(1 - d)).distanceTo(at(-1))).toBeLessThan(BAND);
    });
});

describe('straysFromRim', () => {
    // g = k(x - a - bz): besides the shared edge, the faces meet on one straight line of the (x, z) square, from x = a.
    it.each([[1, 0, 1], [1, -0.43, 0.2], [0.3, 0, 1], [0.3, -0.43, 0.2]])('finds the shared edge once and the other curve once: k = %f, a = %f, b = %f', (k, a, b) => {
        const r = faceFaceCurvesNow(wall(), graph([[1 / 4, 2, 0], [k, 1, 1], [-a * k, 0, 1], [-k * b, 0, 2]]));
        if (r.kind !== 'intersection') throw new Error(r.kind);
        const ends = r.curves.map((c) => [c.point(0), c.point(1)]);
        const at = (x: number, z: number) => new Vector3(x, x * x / 4, z);
        const shared = [at(-1, 0), at(1, 0)], other = [at(a, 0), at(a + b, 1)];
        expect(ends).toHaveLength(2);
        expect(r.contacts).toEqual([]);
        for (const want of [shared, other]) expect(ends.some((e) => want.every((q) => e.some((p) => p.distanceTo(q) < 1e-6)))).toBe(true);
    });
});
