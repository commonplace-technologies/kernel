/**
 * Regression tests for `HalfEdgeMesh.indexFace`.
 *
 * The spatial-index centroid for a face is:
 * - Planar face (≥3 corners): vertex-position average (exact centroid
 *   for triangles and regular polygons; cheap and stable otherwise).
 * - Ruled face (≥3 corners): `S(0.5, 0.5) = 0.5 · (A(0.5) + B(0.5))`
 *   evaluated on the two rails. For straight rails this coincides with
 *   the vertex average (chord midpoints = rail midpoints), so planar
 *   quads are unchanged. For curved rails (arcs), the ruled midpoint
 *   lands on the actual surface center, not on the chord plane.
 * - Monogon/digon (< 3 corners): average of boundary arc centers,
 *   falling back to vertex average for the rare straight-digon case.
 *
 * These tests lock that contract so a future refactor can't silently
 * regress the arc-rail case.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { isRuledSurface } from './FaceSurface';

/** Compute the simple vertex-position average of a face's corners. */
function vertexAverage(mesh: HalfEdgeMesh, face: Face): Vector3 {
    const verts = mesh.getFaceVertices(face);
    const avg = new Vector3();
    for (const v of verts) avg.add(v.position);
    avg.divideScalar(verts.length);
    return avg;
}

/**
 * Look up the face's current spatial-index position (centroid).
 * A 100-unit query radius from the vertex average is more than enough
 * to catch any plausible centroid for the small test meshes here.
 */
function indexedCentroid(mesh: HalfEdgeMesh, face: Face): Vector3 {
    const probe = vertexAverage(mesh, face);
    const hits = mesh.spatialIndex.query(probe, 100);
    const faceHit = hits.find(h => h.id === face.id && h.type === 'face');
    if (!faceHit) throw new Error(`face ${face.id} missing from spatial index`);
    return faceHit.position.clone();
}

describe('HalfEdgeMesh.indexFace', () => {
    it('planar triangle: centroid equals vertex average (unchanged)', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0.5, 1, 0));
        mesh.makeFaceEdge(v3, v1);

        const face = [...mesh.faces.values()][0];
        const indexed = indexedCentroid(mesh, face);
        const avg = vertexAverage(mesh, face);

        expect(indexed.x).toBeCloseTo(avg.x, 12);
        expect(indexed.y).toBeCloseTo(avg.y, 12);
        expect(indexed.z).toBeCloseTo(avg.z, 12);
    });

    it('planar quad with straight rails: centroid equals vertex average (unchanged)', () => {
        // ADR-003: a quad gets a ruled surface descriptor by default.
        // With straight rails, S(0.5, 0.5) coincides exactly with the
        // vertex-position average — this is the regression guard for
        // the planar-quad fast path.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(2, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(2, 3, 0));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 3, 0));
        mesh.makeFaceEdge(v4, v1);

        const face = [...mesh.faces.values()][0];
        const indexed = indexedCentroid(mesh, face);
        const avg = vertexAverage(mesh, face);

        expect(indexed.x).toBeCloseTo(avg.x, 10);
        expect(indexed.y).toBeCloseTo(avg.y, 10);
        expect(indexed.z).toBeCloseTo(avg.z, 10);
        // Sanity: the vertex average is at (1, 1.5, 0).
        expect(indexed.x).toBeCloseTo(1.0, 10);
        expect(indexed.y).toBeCloseTo(1.5, 10);
        expect(indexed.z).toBeCloseTo(0.0, 10);
    });

    it('symmetric-twist ruled quad with straight rails: centroid equals vertex average', () => {
        // Twisted ruled quad (same geometry as computePathNormal.test.ts):
        //   v0=(0,0,0), v1=(1,0,0), v2=(1,-1,1), v3=(0,1,1)
        // Rails by makeQuadRuledSurface default: edges[0]=(v0→v1),
        // edges[2]=(v2→v3). Rail midpoints are the chord midpoints:
        //   midA = (0.5, 0, 0),  midB = (0.5, 0, 1).
        // S(0.5, 0.5) = (midA + midB) / 2 = (0.5, 0, 0.5), which equals
        // the vertex average. Straight-rail ruled surfaces never diverge
        // from the vertex-average fast path.
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(1, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, -1, 1));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 1));
        mesh.makeFaceEdge(v3, v0);

        const face = [...mesh.faces.values()][0];
        expect(isRuledSurface(face.surface)).toBe(true);

        const indexed = indexedCentroid(mesh, face);
        const avg = vertexAverage(mesh, face);

        expect(indexed.x).toBeCloseTo(avg.x, 10);
        expect(indexed.y).toBeCloseTo(avg.y, 10);
        expect(indexed.z).toBeCloseTo(avg.z, 10);
        expect(indexed.x).toBeCloseTo(0.5, 10);
        expect(indexed.y).toBeCloseTo(0.0, 10);
        expect(indexed.z).toBeCloseTo(0.5, 10);
    });

    /**
     * Build a ruled quad face with arc rails by extruding a half-disk
     * digon. The resulting mesh has one ruled side face whose railA
     * is an arc from (-1,0,0) to (1,0,0) via (0,1,0) and whose railB
     * is the top-loop twin arc from (1,0,2) to (-1,0,2) via (0,1,2).
     *
     * Since an earlier change landed, `extrudeFace` spatially-indexes its
     * newly-created top and side faces itself — no explicit reindex
     * needed on the caller's side.
     */
    function makeArcRailRuledQuad(): { mesh: HalfEdgeMesh; ruledSide: Face } {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));
        mesh.makeFaceEdge(v1, v2);
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: Math.PI,
            sweepAngle: -Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        mesh.makeArcEdge(v1, v2, arc, false, true);

        let digonFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            if (mesh.getFaceHalfEdges(f).length === 2) {
                digonFace = f;
                break;
            }
        }
        if (!digonFace) throw new Error('test setup: digon face not formed');

        mesh.extrudeFace(digonFace, 2.0);

        const ruledSide = [...mesh.faces.values()].find(f =>
            isRuledSurface(f.surface)
            && mesh.getFaceHalfEdges(f).length === 4
        );
        if (!ruledSide) throw new Error('test setup: ruled side face not formed');
        return { mesh, ruledSide };
    }

    it('ruled quad with arc rails: centroid is S(0.5, 0.5), NOT vertex average', () => {
        // Extrude a half-disk digon → the curved side face has arc
        // rails. The upper-semicircle arc goes (-1,0,0) → (1,0,0)
        // through (0,1,0). After extruding by 2 in +z, the ruled side
        // face has:
        //   railA (bottom arc): (-1,0,0) → (0,1,0) → (1,0,0)
        //   railB (top arc, traversed in reverse via railB-twin):
        //           (1,0,2)  → (0,1,2)  → (-1,0,2)
        // S(0.5, 0.5) = midpoint of rail midpoints =
        //   ((0,1,0) + (0,1,2)) / 2 = (0, 1, 1).
        // Vertex-average of the 4 corner vertices (-1,0,0), (1,0,0),
        // (1,0,2), (-1,0,2) is (0, 0, 1).
        // Gap: 1.0 world unit along +y. The new centroid sits on the
        // actual surface center (top of the arc); the old vertex-
        // average sat a full unit inside the chord plane.
        const { mesh, ruledSide } = makeArcRailRuledQuad();

        const indexed = indexedCentroid(mesh, ruledSide);
        const avg = vertexAverage(mesh, ruledSide);

        // Indexed centroid sits on the actual surface midpoint.
        expect(indexed.x).toBeCloseTo(0, 6);
        expect(indexed.y).toBeCloseTo(1, 6);
        expect(indexed.z).toBeCloseTo(1, 6);

        // The vertex-average sits a full unit away — this is exactly
        // the bug this test pins.
        expect(avg.x).toBeCloseTo(0, 6);
        expect(avg.y).toBeCloseTo(0, 6);
        expect(avg.z).toBeCloseTo(1, 6);

        // Gap between the two is ~1 unit — centroid definitively moved.
        expect(indexed.distanceTo(avg)).toBeCloseTo(1, 6);
    });

    it('monogon (full-circle self-loop): centroid uses arc-center fallback', () => {
        // A full-circle monogon face has < 3 corner vertices, so
        // indexFace takes the arc-center fallback path. For a single
        // circular edge, that's just the arc's center point.
        const mesh = new HalfEdgeMesh();
        const center = new Vector3(5, 7, 0);
        const { face } = mesh.makeCircleEdge(center, 1, new Vector3(0, 0, 1));

        const indexed = indexedCentroid(mesh, face);
        // Arc-center fallback: centroid = arc.center = (5, 7, 0).
        expect(indexed.x).toBeCloseTo(center.x, 6);
        expect(indexed.y).toBeCloseTo(center.y, 6);
        expect(indexed.z).toBeCloseTo(center.z, 6);
    });

    it('centroid is preserved after save/load round-trip through toJSON/fromJSON', () => {
        // Build the arc-rail ruled face and verify the fromJSON
        // rebuild path reproduces the same ruled centroid. The fromJSON
        // path was updated to funnel face indexing through
        // indexFace, so ruled faces pick up S(0.5, 0.5) on load.
        const { mesh, ruledSide } = makeArcRailRuledQuad();
        const before = indexedCentroid(mesh, ruledSide);

        // Round-trip.
        const json = mesh.toJSON();
        const mesh2 = new HalfEdgeMesh();
        mesh2.fromJSON(json);

        const ruledSide2 = [...mesh2.faces.values()].find(f =>
            isRuledSurface(f.surface)
            && mesh2.getFaceHalfEdges(f).length === 4
        )!;
        const after = indexedCentroid(mesh2, ruledSide2);

        expect(after.x).toBeCloseTo(before.x, 6);
        expect(after.y).toBeCloseTo(before.y, 6);
        expect(after.z).toBeCloseTo(before.z, 6);
        // Sanity: both are on the surface midpoint, not chord plane.
        expect(after.y).toBeCloseTo(1, 6);
    });

    it('arc-rail ruled face: spatial-index query hits the face at its true center', () => {
        // Query accuracy regression: the spatial index uses a 1-unit
        // cell. With the old vertex-average centroid, the half-disk's
        // curved side face was indexed in a cell near the chord plane
        // (y≈0). A tight query at the visible top of the arc (y=1) had
        // to reach across one full cell to find the face. With the fix,
        // the face's centroid is at y≈1, so a tight query at the
        // surface midpoint finds it in-cell.
        const { mesh, ruledSide } = makeArcRailRuledQuad();

        const surfaceMidpoint = new Vector3(0, 1, 1);
        const hits = mesh.spatialIndex.query(surfaceMidpoint, 0.01);
        const found = hits.some(h => h.id === ruledSide.id && h.type === 'face');
        expect(found).toBe(true);
    });
});
