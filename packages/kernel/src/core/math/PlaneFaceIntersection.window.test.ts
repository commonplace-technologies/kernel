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
import { withMarchWindows } from './PlaneMarchWindow';
import { faceModel } from './CurveSurfaceIntersection';
import type { Box3 } from './CurveSurfaceSolve';
import '../half-edge/TrimmedPatch';

const A = 0.3;
const z = (x: number, a = A) => a * x * x;

/** The cubic Bézier coefficients of a quadratic `f` on `[t0, t1]`. */
function cubicOfQuadratic(f: (t: number) => number, t0: number, t1: number): number[] {
    const q0 = f(t0), q2 = f(t1), q1 = 2 * f((t0 + t1) / 2) - (q0 + q2) / 2;
    return [q0, (q0 + 2 * q1) / 3, (2 * q1 + q2) / 3, q2];
}

function patch(a = A): NurbsSurfaceBicubic {
    const Z = cubicOfQuadratic((x) => z(x, a), -1, 1);
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(-1 + (2 * i) / 3, -1 + (2 * j) / 3, Z[i])); weights.push(1); }
    return { degreeU: 3, degreeV: 3, uCount: 4, vCount: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

const XY: Array<[number, number]> = [[-0.9, -0.9], [-0.7, -0.85], [-0.85, -0.7]];
const at = ([x, y]: [number, number], a = A) => new Vector3(x, y, z(x, a));

/** The patch's image of the straight line from `p` to `q` in the plane `z = 0`. */
function onPatch(p: [number, number], q: [number, number], a = A) {
    const lerp = (k: 0 | 1, t: number) => p[k] + t * (q[k] - p[k]);
    const Z = cubicOfQuadratic((t) => z(lerp(0, t), a), 0, 1);
    const c = [0, 1, 2, 3].map((i) => new Vector3(lerp(0, i / 3), lerp(1, i / 3), Z[i]));
    return { type: 'rational-bezier-cubic' as const, controls: [c[0], c[1], c[2], c[3]] as const, weights: [1, 1, 1, 1] as const };
}

function triangle(xy: Array<[number, number]> = XY, a = A): Face {
    const mesh = new HalfEdgeMesh();
    const built = buildBrepShell(mesh, {
        vertices: xy.map((p) => at(p, a)),
        edges: xy.map((_, i) => ({ from: i, to: (i + 1) % xy.length, curve: onPatch(xy[i], xy[(i + 1) % xy.length], a) })),
        faces: [{
            surface: { kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic', surface: patch(a) }, reversed: false },
            loops: [xy.map((_, edge) => ({ edge, reversed: false }))],
        }],
    });
    if (isBrepShellRefusal(built)) throw new Error(built.detail);
    return [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-patch')!;
}

describe('a section marched near the flat face', () => {
    const plane = { point: new Vector3(-0.8, 0, 0), normal: new Vector3(1, 0, 0) };
    // The flat face's box: about the triangle, a small part of the patch.
    const within: Box3 = { lo: [-0.81, -0.95, -1], hi: [-0.79, -0.65, 1] };
    const model = (xy?: Array<[number, number]>, a = A) => {
        const m = faceModel(triangle(xy, a), {});
        if (typeof m === 'string') throw new Error(m);
        return m;
    };

    it('gives the curves the whole surface gives', () => {
        const m = model();
        const a = intersectPlaneFaceModel(plane, m, 'trimmed-patch');
        const b = withMarchWindows(() => intersectPlaneFaceModel(plane, { ...m }, 'trimmed-patch', undefined, within));
        if (a.kind !== 'intersection' || b.kind !== 'intersection') throw new Error('no section');
        expect(a.curves.length).toBe(1);
        expect(b.curves.length).toBe(a.curves.length);
        for (const t of [0, 0.5, 1]) expect(b.curves[0].point(t).distanceTo(a.curves[0].point(t))).toBeLessThan(1e-9);
    });

    it('gives the whole section\'s points where the section runs on past the window inside the face', () => {
        // The whole patch's square: the plane crosses it from y = -1 to 1, the box only from -0.95 to -0.65.
        const m = model([[-1, -1], [1, -1], [1, 1], [-1, 1]]);
        const a = intersectPlaneFaceModel(plane, m, 'trimmed-patch');
        const b = withMarchWindows(() => intersectPlaneFaceModel(plane, { ...m }, 'trimmed-patch', undefined, within));
        if (a.kind !== 'intersection' || b.kind !== 'intersection') throw new Error('no section');
        expect(a.curves.length).toBe(1);
        expect(b.curves.length).toBe(1);
        const whole = Array.from({ length: 4001 }, (_, k) => a.curves[0].point(k / 4000));
        const ys: number[] = [];
        for (let k = 0; k <= 200; k++) {
            const p = b.curves[0].point(k / 200);
            ys.push(p.y);
            expect(Math.min(...whole.map((q) => q.distanceTo(p)))).toBeLessThan(1e-3);
            expect(Math.abs(p.z - z(p.x))).toBeLessThan(1e-9);
            expect(Math.abs(p.x + 0.8)).toBeLessThan(1e-9);
        }
        // It covers the box's span of the section and stops short of the whole.
        expect(Math.min(...ys)).toBeLessThanOrEqual(-0.95);
        expect(Math.max(...ys)).toBeGreaterThanOrEqual(-0.65);
        expect(Math.max(...ys)).toBeLessThan(0.9);
    });

    it('marches the whole surface outside the commit imprint', () => {
        const m = model([[-1, -1], [1, -1], [1, 1], [-1, 1]]);
        const b = intersectPlaneFaceModel(plane, m, 'trimmed-patch', undefined, within);
        if (b.kind !== 'intersection') throw new Error('no section');
        const ys = Array.from({ length: 201 }, (_, k) => b.curves[0].point(k / 200).y);
        expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(1.9);
    });

    it('finds nothing where the plane crosses the surface away from the box', () => {
        // Across the patch at x = 0.5, far from the box: the whole square face crosses it there.
        const far = withMarchWindows(() => intersectPlaneFaceModel({ point: new Vector3(0.5, 0, 0), normal: new Vector3(1, 0, 0) }, model([[-1, -1], [1, -1], [1, 1], [-1, 1]]), 'trimmed-patch', undefined, within));
        if (far.kind !== 'intersection') throw new Error('no answer');
        expect(far.curves).toEqual([]);
    });

    it('finds a patch lying in the plane when windowed', () => {
        // A flat patch (z = 0) over the square: the plane holds all of it, the window only a corner.
        const flatPlane = { point: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1) };
        const corner: Box3 = { lo: [-0.95, -0.95, -0.1], hi: [-0.65, -0.65, 0.1] };
        const b = withMarchWindows(() => intersectPlaneFaceModel(flatPlane, model([[-1, -1], [1, -1], [1, 1], [-1, 1]], 0), 'trimmed-patch', undefined, corner));
        if (b.kind !== 'intersection') throw new Error('no answer');
        expect(b.coplanar?.coplanar).toBe(true);
    });
});
