/**
 * ADR-108 K7 item (1) (`BandFeatures.ts`): a plate square to a cylinder's
 * axis divides the wall all the way round although the wall carries a
 * decal. The wall is divided into two `trimmed-rail` pieces on its rail
 * pair by value, so the decal's `(u, v)` is still right; the decal (its rim
 * edge and its disc) is hosted on the piece it lies in. A plate through the
 * decal is still refused `band-hosts-features`, with nothing changed.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { sampleHalfEdgeUniform } from './EdgeTessellation';

beforeAll(async () => {
    const [{ loadDevelopedArcEvaluator }, { loadFaceIntersectionSolver }] = await Promise.all([
        import('./DevelopedArcCore'), import('../math/FaceIntersection'),
    ]);
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

async function plateAt(mesh: HalfEdgeMesh, z: number): Promise<Face> {
    const { handFace } = await import('../math/CurveSurfaceIntersection.testutil');
    return handFace(mesh, [new Vector3(-3, -3, z), new Vector3(3, -3, z), new Vector3(3, 3, z), new Vector3(-3, 3, z)], () => ({ kind: 'planar' }));
}

/** The cylinder r = 1, h = 2 with a decal of developed radius 0.1 at `(u, v)`, and a plate at `z`. */
async function setup(uv: [number, number], z: number) {
    const { buildMonogonSolid } = await import('./DevelopedArcTrim.testutil');
    const { imprintDevelopedCircle } = await import('./DevelopedCircleImprint');
    const { mesh, wall } = buildMonogonSolid({ radius: 1, height: 2 });
    imprintDevelopedCircle(mesh, wall, uv, 0.1);
    const rim = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'surface-trim');
    const disc = [...mesh.faces.values()].find((f) => f.surface.kind === 'host-patch')!;
    const plate = await plateAt(mesh, z);
    return { mesh, wall, rim, disc, plate };
}

const hostOf = (h: HalfEdge) => (h.curve.type === 'surface-trim' ? h.curve.hostFaceId : null);
const points = (mesh: HalfEdgeMesh, h: HalfEdge) => sampleHalfEdgeUniform(h, 9, mesh);

describe('ADR-108 K7 (1) — a band carrying a decal is divided, the decal kept on its piece', () => {
    for (const [name, uv, z] of [
        ['the decal above the cut', [0.5, 0.8], 0.7],
        ['the decal below the cut', [0.25, 0.2], 0.7],
        ['the cut a hair under the decal', [0.5, 0.8], 1.45],
    ] as const) {
        it(name, async () => {
            const { mesh, wall, rim, disc, plate } = await setup([uv[0], uv[1]], z);
            expect(rim.length).toBeGreaterThan(0);
            const before = rim.map((h) => points(mesh, h));
            const { intersectAndImprint } = await import('./Imprint');
            const r = intersectAndImprint(mesh, plate, wall);
            expect(r.notCut).toEqual([]);
            expect(validateMesh(mesh)).toEqual([]);

            const pieces = [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail');
            expect(pieces).toHaveLength(2);
            // Every rim half-edge names one host: a piece, the one beside the rim.
            const hosts = new Set(rim.map(hostOf));
            expect(hosts.size).toBe(1);
            const host = mesh.faces.get([...hosts][0]!)!;
            expect(pieces).toContain(host);
            expect(rim.every((h) => h.face === host || h.twin?.face === host)).toBe(true);
            expect(disc.surface.kind === 'host-patch' && disc.surface.hostFaceId).toBe(host.id);
            // The decal is where it was.
            rim.forEach((h, i) => points(mesh, h).forEach((p, k) => expect(p.distanceTo(before[i][k])).toBeLessThan(1e-9)));
            // On the side of the plate the decal is.
            const above = uv[1] * 2 > z;
            for (const p of points(mesh, rim[0])) expect(p.z > z).toBe(above);
        });
    }

    it('a plate through the decal cuts the decal with the wall: each half of the disc on the piece it lies in (BandFeatureCut)', async () => {
        const { mesh, wall, plate } = await setup([0.5, 0.8], 1.6);
        const { intersectAndImprint } = await import('./Imprint');
        const r = intersectAndImprint(mesh, plate, wall);
        expect(r.notCut).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
        const pieces = [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail');
        expect(pieces).toHaveLength(2);
        const discs = [...mesh.faces.values()].filter((f) => f.surface.kind === 'host-patch');
        expect(discs).toHaveLength(2);
        for (const d of discs) {
            // Each half is hosted on the piece on its side of the plate, and lies there.
            const host = mesh.faces.get(d.surface.kind === 'host-patch' ? d.surface.hostFaceId : '')!;
            expect(pieces).toContain(host);
            const zs = mesh.getFaceHalfEdges(d).flatMap((h) => points(mesh, h)).map((p) => p.z);
            const hostZ = mesh.getFaceHalfEdges(host).flatMap((h) => points(mesh, h)).map((p) => p.z);
            const above = Math.max(...hostZ) > 1.6 + 1e-6;
            for (const zz of zs) expect(above ? zz >= 1.6 - 1e-9 : zz <= 1.6 + 1e-9).toBe(true);
        }
    });
});
