/**
 * A curve ending on a corner of the face it is imprinted on, a hair off
 * it, without crossing the outline there, is cut at that corner.
 *
 * ABC 00068438: a cutter's elliptical seam lay in a flat face of the
 * cutter, left one of its corners along the side it is tangent to, and
 * started 6e-11 below the corner. Neither side at the corner reported a
 * crossing (one is tangent there, the other ends there), so the end was
 * read as free: the seam stayed a wire with a loose end, the face was not
 * divided, and the cutter, read open, could not be turned inside out for
 * the difference. The face and the curve are the model's own.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import { pointOnEllipse } from '../math/EllipseMath';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { endOnLoop, imprint } from './Imprint';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** The cutter's flat face (a vertical wall) as the imprint met it; the corner is the fourth point. */
const OUTLINE = [
    V(-0.0069913086142462805, 0.0019049999999999996, 0),
    V(-0.016035327153561568, -0.0019049999999999991, 0),
    V(-0.019050000000000001, -0.0031749999999999999, 0),
    V(-0.019050000000000001, -0.0031749999999999999, 0.0012699999999767899),
    V(-0.0064775402187751616, 0.0021214367065630936, 0.0012699999999767897),
    V(-0.0064775402187751616, 0.0021214367065630936, 0.000018578747163002320),
];

/** The seam: a quarter ellipse from just below the corner down to the second point. */
const SEAM: EdgeCurve = {
    type: 'ellipse',
    center: V(-0.01603532715356157, -0.0019049999999999998, 0.0012699999999999999),
    axisU: V(0, 0, 0.0012699999999999999),
    axisV: V(-0.003014672846438429, -0.0012699999999999999, 0),
    startAngle: 1.5707963741093796,
    sweepAngle: 1.5707962794804138,
};

describe('an ellipse ending 6e-11 off a corner it leaves along a side', () => {
    for (const [name, pts] of [['forward', OUTLINE], ['reversed', [...OUTLINE].reverse()]] as const) {
        it(`divides the face (${name} outline)`, () => {
            const mesh = new HalfEdgeMesh();
            const vs = [mesh.addVertex(pts[0])];
            for (let i = 1; i < pts.length; i++) vs.push(mesh.makeEdgeVertex(vs[i - 1], pts[i]).vertex);
            mesh.makeFaceEdge(vs[vs.length - 1], vs[0]);
            const faces0 = mesh.faces.size;
            const res = imprint(mesh, [{ curve: SEAM, start: pointOnEllipse(SEAM, 0), end: pointOnEllipse(SEAM, 1) }], [...mesh.faces.values()], { tol: 1.877e-7 });
            expect(res.faces.flatMap((f) => f.wires)).toEqual([]);
            expect(mesh.faces.size).toBe(faces0 + 1);
        });
    }
});

describe('endOnLoop', () => {
    it('reads an end within the band of a plain edge, or of a corner, as on the loop', () => {
        // ABC 00068452: an arc across a curved wall ended 2.7e-11 off the
        // wall's side; the arc × line closed form reported no crossing, and
        // the end, read as free, left the arc a wire.
        const mesh = new HalfEdgeMesh();
        const pts = [V(0, 0, 0), V(1, 0, 0), V(1, 1, 0), V(0, 1, 0)];
        const vs = [mesh.addVertex(pts[0])];
        for (let i = 1; i < pts.length; i++) vs.push(mesh.makeEdgeVertex(vs[i - 1], pts[i]).vertex);
        mesh.makeFaceEdge(vs[vs.length - 1], vs[0]);
        const face = [...mesh.faces.values()][0];
        expect(endOnLoop(mesh, face, V(1 - 3e-11, 0.3, 0), 1, 1e-7)?.point.x).toBe(1 - 3e-11);
        expect(endOnLoop(mesh, face, V(1e-11, 1 - 1e-11, 0), 0, 1e-7)).toBeDefined();
        expect(endOnLoop(mesh, face, V(0.5, 0.5, 0), 1, 1e-7)).toBeUndefined();
        expect(endOnLoop(mesh, face, V(1 - 1e-6, 0.3, 0), 1, 1e-7)).toBeUndefined();
    });
});
