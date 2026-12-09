/**
 * A plane's section of a patch face, kept where it crosses the face only
 * for a short stretch near a corner. The section is traced over the whole
 * patch and clipped to the trimmed face by sampling the inside test along
 * it; a stretch far shorter than a sample step fell between the samples
 * and was lost. ABC 00067133's subtract: a cutter wall 6e-5 from a
 * patch's corner, along a section 9.1e-3 long; the cut ended on two of
 * the patch's edges with no curve between them, and the cutter was left
 * open (`sew:reverse-unsupported`). Where the face's own edges cross the
 * plane is now a cut of the section too.
 *
 * Fixture: the patch `z = 0.3·x²` over `[-1, 1]²`, trimmed to a triangle
 * whose edges are the patch's images of straight `(u, v)` lines (each an
 * exact cubic Bézier).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal } from '../half-edge/BrepShellBuilder';
import type { NurbsSurfaceBicubic } from './NurbsSurfaceMath';
import { intersectPlaneFace } from './PlaneFaceIntersection';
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

describe('a plane crossing a patch face only near a corner', () => {
    for (const eps of [1e-1, 1e-2, 1e-3, 1e-5]) {
        it(`keeps the section ${eps} from the corner, edge to edge`, () => {
            const face = triangle();
            // x = 0.8 − ε: across the corner at (0.8, −0.517), between its two edges
            // (−0.517: off every sample of the march, so the stretch falls between them).
            const c = XY[1][0] - eps;
            const res = intersectPlaneFace({ point: new Vector3(c, 0, 0), normal: new Vector3(1, 0, 0) }, face);
            if (res.kind !== 'intersection') throw new Error(res.message);
            expect(res.curves).toHaveLength(1);
            const ends = [res.curves[0].point(0), res.curves[0].point(1)].sort((p, q) => p.y - q.y);
            // The two edges out of the corner, at x = c.
            const yOn = (k: 0 | 2) => { const [x0, y0] = XY[1], [x1, y1] = XY[k]; return y0 + ((c - x0) / (x1 - x0)) * (y1 - y0); };
            const want = [yOn(0), yOn(2)];
            for (let i = 0; i < 2; i++) {
                expect(Math.abs(ends[i].x - c)).toBeLessThan(1e-9);
                expect(Math.abs(ends[i].y - want[i])).toBeLessThan(1e-7);
                expect(Math.abs(ends[i].z - z(c))).toBeLessThan(1e-9);
            }
        });
    }
});
