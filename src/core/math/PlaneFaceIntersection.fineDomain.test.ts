/**
 * A plane's section of a grid surface whose parameters run at very
 * different rates (an imported patch's `v` may span 1e-3 of its `u` for
 * as long a run) lies on the plane all along. Between the march's nodes
 * each point is put back on the plane by Newton. Where the plane nearly
 * holds the fast parameter's direction, the step least in `(u, v)` is
 * nearly all `v` and slides along the curve, and near the domain's edge
 * it is clamped to nothing: the point stayed off the plane (ABC 00068334:
 * 2.9e-7 m on a part 0.04 m across, and the exact subtract refused
 * `imprint:surface-kind-unsupported`). The step least on the surface
 * (in its own metric) goes square to the curve.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { NurbsSurfaceBicubic } from './NurbsSurfaceMath';
import { intersectPlaneFace, type PlaneInput } from './PlaneFaceIntersection';
import { FRAMES, nurbsPoint } from './CurveSurfaceIntersection.testutil';

/** A doubly curved patch over 6 × 4.5, its `v` running over [0, 1e-5]. */
function finePatch(map: (p: Vector3) => Vector3): { mesh: HalfEdgeMesh; surface: NurbsSurfaceBicubic } {
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 5; i++) {
        for (let j = 0; j < 4; j++) {
            const x = (i - 2) * 1.3, y = (j - 1.5) * 1.5;
            controls.push(map(new Vector3(x, y, 0.8 * Math.cos(0.6 * x) - 0.15 * y * y + 0.1 * x * y)));
            weights.push(1);
        }
    }
    const surface: NurbsSurfaceBicubic = {
        degreeU: 3, degreeV: 3, controls, weights, countU: 5, countV: 4,
        knotsU: [0, 0, 0, 0, 0.5, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 0.00001, 0.00001, 0.00001, 0.00001],
    };
    return { mesh: new HalfEdgeMesh(), surface };
}

describe('a plane across a patch whose v runs fast: the section stays on the plane to the domain edge', () => {
    for (const f of FRAMES) {
        it(`[${f.name}]`, () => {
            const { mesh, surface } = finePatch(f.map);
            const face = mesh.makeNurbsSurfaceBicubicFace(surface);
            expect(face).toBeTruthy();
            // A plane nearly holding the `v` direction: its section runs along `v`.
            const pl: PlaneInput = { point: f.map(new Vector3(0.4, 0.3, 0)), normal: f.dir(new Vector3(1, 0.02, 0.05).normalize()) };
            const res = intersectPlaneFace(pl, face!);
            expect(res.kind).toBe('intersection');
            if (res.kind !== 'intersection') return;
            expect(res.curves.length).toBeGreaterThan(0);
            const n = pl.normal.clone().normalize();
            const tol = 1e-9 * 6 * f.k;
            let worst = 0;
            for (const c of res.curves) {
                for (let i = 0; i <= 400; i++) {
                    const P = c.point(i / 400);
                    worst = Math.max(worst, Math.abs(P.clone().sub(pl.point).dot(n)));
                    const [u, v] = c.uv(i / 400);
                    expect(nurbsPoint(surface, u, v).distanceTo(P)).toBeLessThan(tol);
                }
            }
            expect(worst).toBeLessThan(tol);
        });
    }
});
