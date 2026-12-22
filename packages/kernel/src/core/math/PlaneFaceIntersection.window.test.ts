/**
 * A flat face's section with a curved face is marched only near the flat
 * face's box when that is a small part of the curved surface (a large
 * exact face beside a thousand facets, ABC 00062180's push): the curves
 * on the face are the ones the whole surface's march gives.
 *
 * Fixture: `PlaneFaceIntersection.keptBoundary.test.ts`'s patch
 * `z = 0.3·x²`, with a small triangle near one corner.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal } from '../half-edge/BrepShellBuilder';
import type { NurbsSurfaceBicubic } from './NurbsSurfaceMath';
import { intersectPlaneFaceModel } from './PlaneFaceIntersection';
import { faceModel } from './CurveSurfaceIntersection';
import type { Box3 } from './CurveSurfaceSolve';
import '../half-edge/TrimmedPatch';

const A = 0.3;
const z = (x: number) => A * x * x;

/** The cubic Bézier coefficients of a quadratic `f` on `[t0, t1]`. */
function cubicOfQuadratic(f: (t: number) => number, t0: number, t1: number): number[] {
    const q0 = f(t0), q2 = f(t1), q1 = 2 * f((t0 + t1) / 2) - (q0 + q2) / 2;
    return [q0, (q0 + 2 * q1) / 3, (2 * q1 + q2) / 3, q2];
}

function patch(): NurbsSurfaceBicubic {
    const Z = cubicOfQuadratic(z, -1, 1);
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(-1 + (2 * i) / 3, -1 + (2 * j) / 3, Z[i])); weights.push(1); }
    return { degreeU: 3, degreeV: 3, uCount: 4, vCount: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

const XY: Array<[number, number]> = [[-0.9, -0.9], [-0.7, -0.85], [-0.85, -0.7]];
const at = ([x, y]: [number, number]) => new Vector3(x, y, z(x));

/** The patch's image of the straight line from `p` to `q` in the plane `z = 0`. */
function onPatch(p: [number, number], q: [number, number]) {
    const lerp = (k: 0 | 1, t: number) => p[k] + t * (q[k] - p[k]);
    const Z = cubicOfQuadratic((t) => z(lerp(0, t)), 0, 1);
    const c = [0, 1, 2, 3].map((i) => new Vector3(lerp(0, i / 3), lerp(1, i / 3), Z[i]));
    return { type: 'rational-bezier-cubic' as const, controls: [c[0], c[1], c[2], c[3]] as const, weights: [1, 1, 1, 1] as const };
}

function triangle(): Face {
    const mesh = new HalfEdgeMesh();
    const built = buildBrepShell(mesh, {
        vertices: XY.map(at),
        edges: [0, 1, 2].map((i) => ({ from: i, to: (i + 1) % 3, curve: onPatch(XY[i], XY[(i + 1) % 3]) })),
        faces: [{
            surface: { kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic', surface: patch() }, reversed: false },
            loops: [[0, 1, 2].map((edge) => ({ edge, reversed: false }))],
        }],
    });
    if (isBrepShellRefusal(built)) throw new Error(built.detail);
    return [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-patch')!;
}

describe('a section marched near the flat face', () => {
    const plane = { point: new Vector3(-0.8, 0, 0), normal: new Vector3(1, 0, 0) };
    // The flat face's box: about the triangle, a small part of the patch.
    const within: Box3 = { lo: [-0.81, -0.95, -1], hi: [-0.79, -0.65, 1] };

    // A surface is windowed only once it has been marched many times (`PlaneMarchWindow.WINDOW_AFTER`).
    const farPlane = { point: new Vector3(0.5, 0, 0), normal: new Vector3(1, 0, 0) };
    const warmed = (m: Exclude<ReturnType<typeof faceModel>, string>) => {
        for (let i = 0; i < 40; i++) intersectPlaneFaceModel(farPlane, m, 'trimmed-patch', undefined, within);
        return m;
    };

    it('gives the curves the whole surface gives', () => {
        const fresh = faceModel(triangle(), {});
        if (typeof fresh === 'string') throw new Error(fresh);
        const m = warmed(fresh);
        const a = intersectPlaneFaceModel(plane, m, 'trimmed-patch');
        const b = intersectPlaneFaceModel(plane, { ...m }, 'trimmed-patch', undefined, within);
        if (a.kind !== 'intersection' || b.kind !== 'intersection') throw new Error('no section');
        expect(a.curves.length).toBe(1);
        expect(b.curves.length).toBe(a.curves.length);
        for (const t of [0, 0.5, 1]) expect(b.curves[0].point(t).distanceTo(a.curves[0].point(t))).toBeLessThan(1e-9);
    });

    it('finds nothing where the plane crosses the surface away from the box', () => {
        const fresh = faceModel(triangle(), {});
        if (typeof fresh === 'string') throw new Error(fresh);
        // Across the patch at x = 0.5, far from the triangle and the box.
        const far = intersectPlaneFaceModel(farPlane, warmed(fresh), 'trimmed-patch', undefined, within);
        if (far.kind !== 'intersection') throw new Error('no answer');
        expect(far.curves).toEqual([]);
    });
});
