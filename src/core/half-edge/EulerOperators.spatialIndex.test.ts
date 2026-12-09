/**
 * Spatial-index hygiene for the edge-removal operators — the edge-entry
 * analog of `spatialIndex.topologyOps.test.ts`'s face-entry
 * invariant, and the operator-side sibling of the splitEdge
 * spatial-index patch (2026-05-27, the limitations list;
 * audit notes in `KillVertex.spatialIndex.audit.test.ts`).
 *
 * The discipline under test: every `halfEdges.delete` pairs with a
 * `spatialIndex.remove`. Pre-fix, `HalfEdgeMesh.killEdge` and the
 * `KEF` Euler operator deleted the dissolved edge's half-edge pair
 * from `mesh.halfEdges` but left both rasterized entries in the
 * spatial index — so raycast / marquee queries along the dead segment
 * kept returning ids that no longer resolve in the mesh.
 *
 * KEMR / MEKR hygiene (same discipline, plus MEKR's insert side) is
 * covered next to the slit fixture in `KEMR.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { KEF } from './EulerOperators';

/**
 * 4×4 quad in the z=0 plane split by the v1→v3 diagonal into two
 * triangles. The diagonal (0,0,0)→(4,4,0) rasterizes across several
 * 1-unit grid cells, so a strict (radius 0) probe mid-segment
 * genuinely exercises the DDA cell walk rather than a single
 * endpoint cell.
 */
function makeQuadWithDiagonal() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(4, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(4, 4, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 4, 0));
    mesh.makeFaceEdge(v4, v1);
    const diag = mesh.makeFaceEdge(v1, v3);
    expect(diag.face).not.toBe(diag.twin!.face);
    return { mesh, diag };
}

/** Strict (radius 0, no neighbor-cell leniency) top-down probe. */
function strictProbe(mesh: HalfEdgeMesh, x: number, y: number) {
    return mesh.spatialIndex.raycast(
        new Vector3(x, y, 10), new Vector3(0, 0, -1), 0, 100, 0,
    );
}

/**
 * Every edge-typed entry the index still answers with must resolve in
 * `mesh.halfEdges` — the general no-stale-entries invariant, checked
 * over the whole fixture envelope.
 */
function assertNoStaleEdgeEntries(mesh: HalfEdgeMesh): void {
    const all = mesh.spatialIndex.query(new Vector3(2, 2, 0), 20);
    for (const item of all) {
        if (item.type === 'edge') {
            expect(mesh.halfEdges.has(item.id)).toBe(true);
        }
    }
}

describe('killEdge — spatial-index hygiene for the dissolved edge pair', () => {
    it('evicts both half-edge entries of the dissolved diagonal', () => {
        const { mesh, diag } = makeQuadWithDiagonal();
        const deadIds = [diag.id, diag.twin!.id];

        // Fixture guard: the diagonal IS findable mid-segment before
        // the op, so the eviction assertion below has teeth.
        const before = strictProbe(mesh, 2.5, 2.5);
        expect(before.some(item => deadIds.includes(item.id))).toBe(true);

        expect(mesh.killEdge(diag)).toBe(true);
        expect(mesh.halfEdges.has(diag.id)).toBe(false);

        // The dead pair's rasterized cells no longer answer queries.
        const after = strictProbe(mesh, 2.5, 2.5);
        expect(after.some(item => deadIds.includes(item.id))).toBe(false);
        assertNoStaleEdgeEntries(mesh);
    });

    it('marquee queryBox over the dead segment surfaces no stale ids', () => {
        const { mesh, diag } = makeQuadWithDiagonal();
        const deadIds = [diag.id, diag.twin!.id];
        expect(mesh.killEdge(diag)).toBe(true);

        const box = mesh.spatialIndex.queryBox(
            new Vector3(-0.5, -0.5, -0.5), new Vector3(4.5, 4.5, 0.5),
        );
        expect(box.some(item => deadIds.includes(item.id))).toBe(false);
    });
});

describe('KEF — spatial-index hygiene for the dissolved edge pair', () => {
    it('evicts both half-edge entries alongside the dying face', () => {
        const { mesh, diag } = makeQuadWithDiagonal();
        const deadIds = [diag.id, diag.twin!.id];
        const dyingFaceId = diag.twin!.face!.id;

        const before = strictProbe(mesh, 2.5, 2.5);
        expect(before.some(item => deadIds.includes(item.id))).toBe(true);

        const { survivingFace } = KEF(mesh, diag.id, true);

        // Dead half-edge pair and dying face are gone from the index...
        const after = strictProbe(mesh, 2.5, 2.5);
        expect(after.some(item => deadIds.includes(item.id))).toBe(false);
        const all = mesh.spatialIndex.query(new Vector3(2, 2, 0), 20);
        expect(all.some(item => item.id === dyingFaceId)).toBe(false);
        assertNoStaleEdgeEntries(mesh);

        // ...while the surviving (merged) face stays queryable at its
        // reindexed centroid (the face-entry behavior, unchanged by this fix).
        expect(all.some(
            item => item.id === survivingFace.id && item.type === 'face',
        )).toBe(true);
    });
});
