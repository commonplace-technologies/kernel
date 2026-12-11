/**
 * A point touch is kept and never shared between solids (ADR-034
 * property 4, decided 2026-12-09): `splitPinchBetweenShells` gives each
 * shell at a pinched vertex a vertex of its own, and leaves a solid that
 * touches itself at a point pinched.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { pinchedVertices } from './PinchedVertices';
import { splitPinchBetweenShells } from './SplitPinchBetweenShells';
import { computeMassProperties } from './MassProperties';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { loadFaceArea } from './FaceAreaCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { loadKernel } from '../kernelLoad';
import { draw, subtract } from '../kernelApi';
import { meshVerbContext } from '../commands/MeshHistory';
import { loadExactBooleanEngine, meshDifference } from '../bsp/MeshBoolean';

beforeAll(async () => {
    await loadKernel();
    await Promise.all([loadExactBooleanEngine(), loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl(), loadFaceArea()]);
}, 120_000);

async function cube(mesh: HalfEdgeMesh, x: number, y: number, z: number): Promise<void> {
    const r = await draw.cuboid(meshVerbContext(mesh), { base: { shape: 'rectangle', corners: [[x, y, z], [x + 1, y, z], [x + 1, y + 1, z], [x, y + 1, z]] }, height: 1 });
    if (!r.ok) throw new Error(r.error?.message);
}

const at = (mesh: HalfEdgeMesh, p: Vector3) => [...mesh.vertices.values()].filter((v) => v.position.distanceTo(p) < 1e-6);

describe('splitPinchBetweenShells', () => {
    it('two cubes sharing one corner vertex: split into two, each a 2-manifold', async () => {
        const mesh = new HalfEdgeMesh();
        await cube(mesh, 0, 0, 0);
        await cube(mesh, 1, 1, 1);
        const corner = new Vector3(1, 1, 1);
        expect(at(mesh, corner).length).toBe(2);
        // Share the corner: the shape a Boolean's sew leaves at a tangent point.
        const [v, w] = at(mesh, corner);
        for (const h of mesh.halfEdges.values()) if (h.vertex === w) h.vertex = v;
        mesh.vertices.delete(w.id);
        expect(pinchedVertices(mesh)).toEqual([v]);

        expect(splitPinchBetweenShells(mesh)).toBe(1);
        expect(pinchedVertices(mesh)).toEqual([]);
        expect(at(mesh, corner).length).toBe(2);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh).C).toBe(2);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(2, 12);
    });

    it('a mesh with no pinch is left alone', async () => {
        const mesh = new HalfEdgeMesh();
        await cube(mesh, 0, 0, 0);
        const before = mesh.vertices.size;
        expect(splitPinchBetweenShells(mesh)).toBe(0);
        expect(mesh.vertices.size).toBe(before);
    });

    // Large: r 1 about z, z ∈ [0, 4]. Small: r 0.5 along −y through
    // (−0.5, 2, 2); it grazes the large wall from inside at (−1, 0, 2).
    const post = () => buildMonogonSolid({ center: new Vector3(0, 0, 0), radius: 1, height: 4 }).mesh;
    const rod = () => buildMonogonSolid({ center: new Vector3(-0.5, 2, 2), axis: new Vector3(0, -1, 0), radius: 0.5, height: 4 }).mesh;
    const touch = new Vector3(-1, 0, 2);

    it('one solid touching itself at a point (post less rod) is left pinched', () => {
        const r = meshDifference(post(), rod(), { exactFirst: true });
        if (!r.ok) throw new Error(r.reason);
        expect(pinchedVertices(r.mesh).length).toBe(1);
        expect(splitPinchBetweenShells(r.mesh)).toBe(0);
        expect(computeEulerPoincareCounts(r.mesh).C).toBe(1);
    }, 120_000);

    it('the Subtract verb: rod less post comes back as two solids touching at the point', async () => {
        const a = rod();
        const r = await subtract(meshVerbContext(a), { other: post() });
        if (!r.ok) throw new Error(r.error?.message);
        expect(validateMesh(a, '+1', { expectClosed: true })).toEqual([]);
        expect(pinchedVertices(a)).toEqual([]);
        expect(computeEulerPoincareCounts(a).C).toBe(2);
        expect(at(a, touch).length).toBe(2);
    }, 120_000);
});
