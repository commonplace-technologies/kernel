/**
 * ADR-126 D5, second case: the trim a re-solved edge gives the patch it
 * bounds follows the edge's curve between the chart's nodes, not the
 * chords through them. The area integrates the trim's `(u, v)` region, so
 * a chord's sag is area lost or gained (NIST STC 10).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { nodeTrim } from './ToleranceTighten';
import type { PatchIntersectionCurve } from './EdgeCurve';
import type { RationalBezierBicubicPatchFaceSurface } from './FaceSurface';

/** A bicubic net `(x(i), y(i, j), z(i, j))` on the unit square, controls `i` along `u`. */
function net(at: (i: number, j: number) => [number, number, number]): RationalBezierBicubicPatchFaceSurface {
    const controls: Vector3[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(new Vector3(...at(i, j)));
    return { kind: 'rational-bezier-bicubic-patch', controls, weights: controls.map(() => 1) };
}

/** `w²` on [0, 1] as a cubic's Bernstein coefficients. */
const SQUARE = [0, 0, 1 / 3, 1];

// A: z = y over (x, y) = (u, v). B: the wall y = x² standing over (s, t) = (x, z).
// They meet along (u, u², u²): v = u² on A, a curve in its (u, v).
const A = net((i, j) => [i / 3, j / 3, j / 3]);
const B = net((i, j) => [i / 3, SQUARE[i], j / 3]);

function chart(n: number): PatchIntersectionCurve {
    const us = Array.from({ length: n }, (_, k) => k / (n - 1));
    return {
        type: 'patch-intersection',
        surfaces: [{ grid: A }, { grid: B }] as PatchIntersectionCurve['surfaces'],
        nodes: us.map((u) => [u, u * u, u, u * u]),
        points: us.map((u) => new Vector3(u, u * u, u * u)),
    };
}

/** The farthest the trim strays from `v = u²` in `(u, v)`, sampled along each piece. */
function strayFromCurve(trim: NonNullable<ReturnType<typeof nodeTrim>>): number {
    let worst = 0;
    for (const { controls: [a, b, c, d] } of trim.pieces) {
        for (let k = 1; k < 8; k++) {
            const t = k / 8, s = 1 - t;
            const at = (i: 0 | 1) => s * s * s * a[i] + 3 * s * s * t * b[i] + 3 * s * t * t * c[i] + t * t * t * d[i];
            worst = Math.max(worst, Math.abs(at(1) - at(0) ** 2));
        }
    }
    return worst;
}

describe('nodeTrim: a re-solved edge\'s trim on its patch', () => {
    it('follows the curve between the nodes, far inside the chords\' sag', () => {
        const trim = nodeTrim(chart(9), 0, true, undefined)!;
        expect(trim.pieces).toHaveLength(8);
        // Chords between nodes 1/8 apart sag (1/8)² / 4 ≈ 3.9e-3 off
        // v = u²; cubic pieces with the curve's tangent, 5.2e-5.
        expect(strayFromCurve(trim)).toBeLessThan(1e-4);
    });

    it('runs the other way reversed, its ends where the old trim\'s were', () => {
        const forward = nodeTrim(chart(9), 0, true, undefined)!;
        const was = { type: 'parametric-rational-bezier-cubic' as const, tolerance: 0, pieces: [{ controls: [[1, 1 + 1e-9], [0.6, 0.4], [0.3, 0.1], [1e-9, 0]] as const, weights: [1, 1, 1, 1] as const }] };
        const back = nodeTrim(chart(9), 0, false, was)!;
        expect(back.pieces[0].controls[0]).toEqual([1, 1 + 1e-9]);
        expect(back.pieces[back.pieces.length - 1].controls[3]).toEqual([1e-9, 0]);
        // Inside, the same pieces as forward, walked the other way.
        expect(back.pieces[3].controls).toEqual([...forward.pieces[4].controls].reverse());
        expect(strayFromCurve(back)).toBeLessThan(1e-4);
    });
});
