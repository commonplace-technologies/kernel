/**
 * `growBoxByEdge` on a `patch-intersection` edge between two grid
 * surfaces (ADR-126 D5: an imported edge between two patches is solved
 * again as their intersection): the curve lies on both, so in the meet of
 * their control nets' hulls. Before, two grid sides bounded nothing and
 * every face at such an edge had an unbounded sphere.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { growBoxByEdge } from './FaceBounds';
import type { HalfEdge } from './HalfEdgeMesh';
import type { RationalBezierBicubicPatchFaceSurface } from './FaceSurface';

/** A flat 4×4 net over [x0, x0 + 1] × [0, 1] at height z(i, j). */
function patch(x0: number, z: (i: number, j: number) => number, w = 1): RationalBezierBicubicPatchFaceSurface {
    const controls: Vector3[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(new Vector3(x0 + i / 3, j / 3, z(i, j)));
    return { kind: 'rational-bezier-bicubic-patch', controls, weights: controls.map(() => w) };
}

function edgeOn(a: RationalBezierBicubicPatchFaceSurface, b: RationalBezierBicubicPatchFaceSurface): HalfEdge {
    const p0 = new Vector3(0.5, 0, 0), p1 = new Vector3(0.5, 1, 0);
    const curve = { type: 'patch-intersection', surfaces: [{ grid: a }, { grid: b }], nodes: [], points: [p0, p1] };
    return { vertex: { position: p1 }, twin: { vertex: { position: p0 } }, curve } as unknown as HalfEdge;
}

const empty = () => new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);

describe('growBoxByEdge: a patch-intersection between two grids', () => {
    it('is bounded by the meet of the two nets\' hulls', () => {
        const box = empty();
        // Two nets overlapping on x ∈ [0.25, 1]; one rises to z = 1, the other dips to z = -2.
        expect(growBoxByEdge(box, edgeOn(patch(0, (i) => i / 3), patch(0.25, (i) => -2 * i / 3)))).toBe(true);
        expect([...box].map((x) => Math.round(x * 1e9) / 1e9)).toEqual([0.25, 0, 0, 1, 1, 0]);
    });

    it('declines where a weight is not positive', () => {
        expect(growBoxByEdge(empty(), edgeOn(patch(0, () => 0, 0), patch(0, () => 0, 0)))).toBe(false);
    });
});
