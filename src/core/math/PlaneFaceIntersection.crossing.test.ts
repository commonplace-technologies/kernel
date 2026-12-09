/**
 * A plane's section of a patch that crosses itself: the patch holds a
 * line of the plane (`v = V0`) and another branch crosses it at a slope
 * of 0.15 in `(u, v)`, at `u = 1/2`, on a line of every march grid (ABC
 * 0007-00077468: the push's subtract refused
 * `imprint:surface-kind-unsupported`, the traced curve turning from one
 * branch onto the other). Each branch on each side is a curve of its own,
 * ending at the crossing, on the plane all along.
 */
import { expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { NurbsSurfaceBicubic } from './NurbsSurfaceMath';
import { intersectPlaneFace } from './PlaneFaceIntersection';

const V0 = 0.3, SLOPE = 0.15;

/** z = SLOPE·(u − ½)(v − V0) + (v − V0)², over x = u, y = v: its Bézier controls (degree 1 in u and 2 in v, raised to 3). */
function crossingPatch(): NurbsSurfaceBicubic {
    const lin = [-V0, 1 / 3 - V0, 2 / 3 - V0, 1 - V0];
    const sq = [V0 * V0, V0 * V0 - (2 * V0) / 3, 1 / 3 - (4 * V0) / 3 + V0 * V0, 1 - 2 * V0 + V0 * V0];
    const controls: Vector3[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(new Vector3(i / 3, j / 3, SLOPE * (i / 3 - 0.5) * lin[j] + sq[j]));
    return {
        degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights: new Array(16).fill(1),
        knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    };
}

it('a section crossing itself is four curves, each ending at the crossing, on the plane', () => {
    const face = new HalfEdgeMesh().makeNurbsSurfaceBicubicFace(crossingPatch());
    expect(face).toBeTruthy();
    const res = intersectPlaneFace({ point: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1) }, face!);
    expect(res.kind).toBe('intersection');
    if (res.kind !== 'intersection') return;
    const X = new Vector3(0.5, V0, 0);
    expect(res.curves).toHaveLength(4);
    for (const c of res.curves) {
        const ends = [c.point(0), c.point(1)];
        expect(Math.min(...ends.map((p) => p.distanceTo(X)))).toBeLessThan(1e-9);
        let off = 0, turn = 0;
        const ps = Array.from({ length: 65 }, (_, i) => c.point(i / 64));
        for (const p of ps) off = Math.max(off, Math.abs(p.z));
        for (let i = 2; i < ps.length; i++) turn = Math.max(turn, ps[i - 1].clone().sub(ps[i - 2]).angleTo(ps[i].clone().sub(ps[i - 1])));
        expect(off).toBeLessThan(1e-10);
        // Each one branch: straight in the plane, so no turn at all.
        expect(turn).toBeLessThan(1e-3);
    }
});
