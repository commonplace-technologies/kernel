/**
 * A curved face's boundary, sampled in world for the section's "along the
 * boundary" test, is sampled once per face model, not once per plane: the
 * face × face solve cuts one patch by every flat face of a cutter (ABC
 * 00061923's push carve: a thread body's winding patches, each against
 * hundreds of planes), and each section sampled every boundary piece of
 * the patch afresh. The answers do not change.
 *
 * Fixture: `PlaneFaceIntersection.cornerSliver.test.ts`'s triangle on the
 * patch `z = 0.3·x²`.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal } from '../half-edge/BrepShellBuilder';
import type { NurbsSurfaceBicubic } from './NurbsSurfaceMath';
import { intersectPlaneFaceModel } from './PlaneFaceIntersection';
import { faceModel, type FaceModel } from './CurveSurfaceIntersection';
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
    return { degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

const XY: Array<[number, number]> = [[-0.8, -0.9], [0.8, -0.517], [-0.6, 0.7]];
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

describe('the boundary of a curved face, read along a section', () => {
    it('is sampled once for the face model, not once per plane', () => {
        const m = faceModel(triangle(), {});
        if (typeof m === 'string') throw new Error(m);
        // Two sections across the triangle, each with stretches outside it.
        const planes = [0.1, -0.2].map((x) => ({ point: new Vector3(x, 0, 0), normal: new Vector3(1, 0, 0) }));
        // One counted surface for two models of the face: what the surface
        // keeps (its projection grids) is shared, what the model keeps is not.
        let reads = 0;
        const s = m.surf!;
        const surf = { ...s, point: (u: number, v: number) => { reads++; return s.point(u, v); } };
        const kept: FaceModel = { ...m, surf }, other: FaceModel = { ...m, surf };
        intersectPlaneFaceModel(planes[0], kept, 'trimmed-patch');
        reads = 0;
        const alone = intersectPlaneFaceModel(planes[1], other, 'trimmed-patch');
        const fresh = reads;
        reads = 0;
        const second = intersectPlaneFaceModel(planes[1], kept, 'trimmed-patch');
        expect(reads).toBeLessThan(fresh);
        if (second.kind !== 'intersection' || alone.kind !== 'intersection') throw new Error('no section');
        expect(second.curves.length).toBe(alone.curves.length);
        for (let i = 0; i < second.curves.length; i++) {
            for (const t of [0, 0.37, 1]) expect(second.curves[i].point(t).toArray()).toEqual(alone.curves[i].point(t).toArray());
        }
    });
});
