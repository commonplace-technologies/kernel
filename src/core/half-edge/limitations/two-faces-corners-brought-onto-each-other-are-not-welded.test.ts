// Regression for docs/limitations/retired/two-faces-corners-brought-onto-each-other-are-not-welded.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';

// ADR-108 D8 — joining on commit. A wire moved across a wire is split
// where they cross and the two meet at one vertex; a vertex brought onto
// another is welded when one of the two carries only wires. Retired
// limitation "Two faces' corners brought onto each other are not welded"
// (CLOSED 2026-10-15): two sheets' corners brought onto each other are
// welded (`FaceWeld.ts`). The two open fans share one stored ring (ADR-109),
// each gap between them; two closed fans (two solids touching at a corner,
// ADR-110 ruling 5) stay apart.
describe('regression: a wire moved across another wire is split where they cross (ADR-108 D8, found 2026-10-04) — CLOSED 2026-10-14; two sheets\' corners are welded — CLOSED 2026-10-15', () => {
    /** Two wires crossing at the origin; the second is the subject of a Move that brought it there. */
    async function crossed() {
        const { loadCommitImprint } = await import('../CommitImprintCore');
        const mod = await loadCommitImprint();
        const mesh = new HalfEdgeMesh();
        mesh.makeFaceEdge(mesh.addVertex(new Vector3(-1, 0, 0)), mesh.addVertex(new Vector3(1, 0, 0)));
        const moved = mesh.makeFaceEdge(mesh.addVertex(new Vector3(0, -1, 0)), mesh.addVertex(new Vector3(0, 1, 0)));
        const report = mod.COMMIT_IMPRINT_IMPL.imprintCommitted(mesh, { vertexIds: [moved.vertex.id, moved.twin!.vertex.id] });
        return { mesh, report };
    }

    it('CLOSED 2026-10-14: the imprint on commit splits both wires at the crossing, and they share one vertex there', async () => {
        const { mesh, report } = await crossed();
        expect(report.joins).toBe(1);
        expect(mesh.vertices.size).toBe(5);
        expect(mesh.halfEdges.size).toBe(8);
        expect(validateMesh(mesh)).toEqual([]);
    }, 60_000);

    it('CLOSED 2026-10-15: two sheets\' corners brought onto each other are one vertex', async () => {
        const { loadCommitImprint } = await import('../CommitImprintCore');
        const { handFace } = await import('../../math/CurveSurfaceIntersection.testutil');
        const mod = await loadCommitImprint();
        const mesh = new HalfEdgeMesh();
        handFace(mesh, [new Vector3(-2, -2, 0), new Vector3(0, -2, 0), new Vector3(0, 0, 0), new Vector3(-2, 0, 0)], () => ({ kind: 'planar' }));
        const moved = handFace(mesh, [new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 2, 0), new Vector3(0, 2, 0)], () => ({ kind: 'planar' }));
        mesh.fromJSON(mesh.toJSON());
        mod.COMMIT_IMPRINT_IMPL.imprintCommitted(mesh, { faceIds: [moved.id], vertexIds: mesh.getFaceVertices(mesh.faces.get(moved.id)!).map((v) => v.id) });
        expect(mesh.vertices.size).toBe(7);
        expect([...mesh.vertices.values()].filter((v) => v.position.length() < 1e-12)).toHaveLength(1);
        expect(validateMesh(mesh, undefined, { checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
    }, 60_000);

    it('still apart: two closed boxes brought corner to corner (ADR-110 ruling 5)', async () => {
        const { loadCommitImprint } = await import('../CommitImprintCore');
        const mod = await loadCommitImprint();
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(-1, -1, -1), max: new Vector3(0, 0, 0) });
        const before = new Set(mesh.vertices.keys());
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const moved = [...mesh.vertices.keys()].filter((id) => !before.has(id));
        mesh.fromJSON(mesh.toJSON());
        mod.COMMIT_IMPRINT_IMPL.imprintCommitted(mesh, { vertexIds: moved });
        expect(mesh.vertices.size).toBe(16);
        expect(validateMesh(mesh)).toEqual([]);
    }, 60_000);
});