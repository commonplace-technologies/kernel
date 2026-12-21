/**
 * ADR-108 K7 item (1), `BandFeatureCut.ts`: a slanted plate through a decal
 * on a cylinder cuts the decal along the plate's ellipse, which bends in
 * the wall's `(u, v)`; the decal's halves carry the ellipse itself, lying
 * on their host, and rule 18 reads it there. Moved off the wall, the same
 * edge is refused by rule 18.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { validateMesh } from './MeshValidator';
import { validateHostPatchFaces } from './HostPatch';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';

beforeAll(async () => {
    const [{ loadDevelopedArcEvaluator }, { loadFaceIntersectionSolver }] = await Promise.all([
        import('./DevelopedArcCore'), import('../math/FaceIntersection'),
    ]);
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

async function slantedCut() {
    const { buildMonogonSolid } = await import('./DevelopedArcTrim.testutil');
    const { imprintDevelopedCircle } = await import('./DevelopedCircleImprint');
    const { handFace } = await import('../math/CurveSurfaceIntersection.testutil');
    const { intersectAndImprint } = await import('./Imprint');
    const { mesh, wall } = buildMonogonSolid({ radius: 1, height: 2 });
    imprintDevelopedCircle(mesh, wall, [1 / 6, 0.725], 0.1);
    const disc = [...mesh.faces.values()].find((f) => f.surface.kind === 'host-patch')!;
    const ps = mesh.getFaceHalfEdges(disc).map((h) => h.vertex.position);
    const c = ps.reduce((a, p) => a.add(p), new Vector3()).divideScalar(ps.length);
    const z = (x: number) => c.z + 0.9 * (x - c.x);
    const plate = handFace(mesh, [new Vector3(-1.05, -3, z(-1.05)), new Vector3(1.05, -3, z(1.05)), new Vector3(1.05, 3, z(1.05)), new Vector3(-1.05, 3, z(-1.05))],
        () => ({ kind: 'planar' }));
    const r = intersectAndImprint(mesh, plate, wall);
    return { mesh, r };
}

describe('BandFeatureCut — a cut that bends across a decal', () => {
    it('the decal halves share the ellipse, which lies on the wall', async () => {
        const { mesh, r } = await slantedCut();
        expect(r.notCut).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
        const halves = [...mesh.faces.values()].filter((f) => f.surface.kind === 'host-patch');
        const chord = mesh.getFaceHalfEdges(halves[0]).filter((h) => h.twin?.face === halves[1]);
        expect(chord.length).toBeGreaterThan(0);
        expect(chord.every((h) => h.curve.type === 'ellipse')).toBe(true);
    });

    it('rule 18 refuses the same edge moved off the wall', async () => {
        const { mesh } = await slantedCut();
        const halves = [...mesh.faces.values()].filter((f) => f.surface.kind === 'host-patch');
        const h = mesh.getFaceHalfEdges(halves[0]).find((e) => e.twin?.face === halves[1])!;
        if (h.curve.type !== 'ellipse') throw new Error('expected an ellipse');
        // Swell the ellipse about its center: it leaves the wall.
        h.curve = { ...h.curve, axisU: h.curve.axisU.clone().multiplyScalar(1.01), axisV: h.curve.axisV.clone().multiplyScalar(1.01) };
        expect(validateHostPatchFaces(mesh).join('\n')).toMatch(/is a ellipse[^\n]* must lie on the host/);
    });
});
