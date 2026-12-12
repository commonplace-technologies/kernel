/**
 * Issue 336: a ball less, or met with, a second ball set at an angle to
 * the first's axis fell back to facets. Each ball is a half circle
 * revolved a whole turn, its faces read as revolved grid surfaces whose
 * `u` runs around the axis; at the pole every `u` meets at one point. The
 * circle where the balls meet passed 0.04 from the small ball's pole, and
 * there its `u` swept from 1 to 0.17 within one step of the chart's walk
 * along the curve. The walk read that as a jump across the face and gave
 * the curve no exact form, so the BSP engine cut it into flat faces
 * (the aslant lens 0.6% short on 1,854 facets). The walk now takes shorter
 * steps where a parameter turns that fast.
 *
 * The seams lie on both balls to 1e-13. The volumes are held to 1e-6
 * of the closed form: where the circle passes close by the pole, the
 * area quadrature over the trimmed faces leaves about 2e-7.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3, Matrix4 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { revolveOpenProfile } from '../half-edge/Revolve';
import { exactRevolutionWalls, revolveStations } from '../half-edge/RevolveExact';
import { splitProfileSegments } from '../half-edge/RevolvePatch';
import { normalizeArcBasis } from '../half-edge/EdgeCurve';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { loadFaceArea } from '../half-edge/FaceAreaCore';
import { normalizeShellOrientation } from '../commands/ShellOrientationNormalizer';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl(), loadFaceArea()]);
}, 120_000);

/** A ball: a half circle in the xz plane revolved a whole turn about the vertical line through `c`. */
function ball(c: number[], r: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const axis = { origin: new Vector3(), direction: new Vector3(0, 0, 1) };
    const pts = [new Vector3(0, 0, r), new Vector3(0, 0, -r)];
    const sp = splitProfileSegments(pts, [normalizeArcBasis({ type: 'arc', center: new Vector3(), normal: new Vector3(0, -1, 0), radius: r, startAngle: Math.PI / 2, sweepAngle: -Math.PI, refAxis: new Vector3(1, 0, 0) })], false, Math.PI / 2);
    const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
    const stations = revolveStations(2 * Math.PI);
    const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, 2 * Math.PI);
    exactRevolutionWalls(mesh, sideFaces, axis, 2 * Math.PI / stations, sp.curves.map((curve, k) => ({ a: sp.points[k], b: sp.points[k + 1], curve })));
    normalizeShellOrientation(mesh);
    bakeRigidTransform(mesh, new Matrix4().makeTranslation(c[0], c[1], c[2]));
    return mesh;
}

const lensVolume = (R: number, r: number, d: number): number =>
    (Math.PI * (R + r - d) ** 2 * (d * d + 2 * d * r - 3 * r * r + 2 * d * R + 6 * r * R - 3 * R * R)) / (12 * d);
const along = (x: number, y: number, z: number, L: number): number[] => {
    const v = new Vector3(x, y, z).normalize().multiplyScalar(L);
    return [v.x, v.y, v.z];
};

function exactVolume(a: HalfEdgeMesh, b: HalfEdgeMesh, op: 'difference' | 'intersection'): number {
    const res = withOperandWeld([a, b], () => exactBoolean(a, b, op));
    if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason}: ${res.message}`);
    expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(res.mesh).volume ?? NaN;
}

describe('a ball less a small ball set at an angle (issue 336)', () => {
    const want = (4 / 3) * Math.PI * 1000 - lensVolume(10, 1.2, 10.6);
    for (const dir of [[-1, 0, 0], [-0.85, 0, -0.53], [-0.85, 0.05, -0.53], [-0.85, 0.2, -0.53]] as const) {
        it(`center 10.6 along (${dir.join(', ')}): exact, to the closed form`, () => {
            const got = exactVolume(ball([0, 0, 0], 10), ball(along(dir[0], dir[1], dir[2], 10.6), 1.2), 'difference');
            expect(Math.abs(got - want) / want).toBeLessThan(1e-6);
        }, 300_000);
    }
});

describe('the lens of two balls, the second center off every axis (issue 336)', () => {
    for (const c of [[6, 0, 0], [4.231, 3.467, 2.653]]) {
        it(`second center (${c.join(', ')}): exact, to the closed form`, () => {
            const want = lensVolume(5.511, 3.317, Math.hypot(c[0], c[1], c[2]));
            const got = exactVolume(ball([0, 0, 0], 5.511), ball(c, 3.317), 'intersection');
            expect(Math.abs(got - want) / want).toBeLessThan(1e-6);
        }, 300_000);
    }
});
