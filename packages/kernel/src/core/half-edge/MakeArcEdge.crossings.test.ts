import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { arcFromThreePoints } from '../math/ArcMath';
import { validateMesh } from './MeshValidator';

/**
 * Closes a gap a bug exposed: two crossing arcs did not split each
 * other or make a face.
 *
 * The kernel-side intersection numerics (`intersectArcArc` in
 * `ArcMath.ts`, `splitEdgesByCutter` with an arc cutter in
 * `HalfEdgeMesh.ts`) already existed and were correct — they just
 * weren't reachable from the Arc tools because `makeArcEdge` had no
 * crossings step, unlike `makeFaceEdgeWithCrossings` for lines.
 *
 * `makeArcEdgeWithCrossings` closes that gap: it calls
 * `splitEdgesByCutter` to materialize intersection vertices on
 * existing edges, partitions the new arc at each parameter-along-the-
 * cutter intersection, and chains `makeArcEdge` calls through the
 * resulting sub-arcs. The Arc tools (arc tool, the two point arc tool,
 * the center radius arc tool) all route through this new entry now.
 *
 * Test geometry: two semicircular arcs that geometrically intersect
 * at exactly two points, producing a lens-shaped face when both have
 * been committed.
 */
describe('makeArcEdgeWithCrossings — arc-arc and arc-line intersections', () => {
    /**
     * Geometry: two unit-radius circles centered at (0, 0, 0) and
     * (0, 1.5, 0). Their upper / lower semicircular arcs cross at
     * (±0.661..., 0.75, 0) — verified analytically:
     *
     *   Circle A: x² + y²        = 1
     *   Circle B: x² + (y-1.5)²  = 1
     *   Subtracting: y - (y-1.5)²/(2·1.5) cancels → y = 0.75
     *   At y=0.75:  x² = 1 - 0.5625 = 0.4375  →  x = ±0.661...
     *
     * Arc A (upper semicircle of circle A) is the union of points
     * with y ≥ 0. The intersection points are at y=0.75 ≥ 0 → on A.
     *
     * Arc B (lower semicircle of circle B — the half bowing DOWN
     * toward y=0.5) is the union of points with y ≤ 1.5 — the
     * intersection points are at y=0.75 < 1.5, on the lower half.
     */
    it('two arcs crossing at two points produce a lens digon face', () => {
        const mesh = new HalfEdgeMesh();

        // Arc A — upper semicircle of unit circle at origin.
        const arcA = arcFromThreePoints(
            new Vector3(-1, 0, 0),
            new Vector3(0, 1, 0),
            new Vector3(1, 0, 0),
        );
        const vA_left = mesh.addVertex(new Vector3(-1, 0, 0));
        const vA_right = mesh.addVertex(new Vector3(1, 0, 0));
        const firstResult = mesh.makeArcEdgeWithCrossings(vA_left, vA_right, arcA, true);

        // Solo arc — no crossings yet. Should produce exactly 1 sub-arc
        // (no partitioning), preserving the original makeArcEdge
        // behavior including allowDigon support for any future call.
        expect(firstResult.length).toBe(1);
        expect(mesh.vertices.size).toBe(2);
        expect(mesh.halfEdges.size).toBe(2);
        expect(mesh.faces.size).toBe(0);

        // Arc B — lower semicircle of circle at (0, 1.5, 0), bowing
        // toward (0, 0.5, 0). Its endpoints are at (±1, 1.5, 0).
        const arcB = arcFromThreePoints(
            new Vector3(-1, 1.5, 0),
            new Vector3(0, 0.5, 0),
            new Vector3(1, 1.5, 0),
        );
        const vB_left = mesh.addVertex(new Vector3(-1, 1.5, 0));
        const vB_right = mesh.addVertex(new Vector3(1, 1.5, 0));
        const secondResult = mesh.makeArcEdgeWithCrossings(vB_left, vB_right, arcB, true);

        // Arc B was partitioned by Arc A at 2 intersection points, so
        // it commits as 3 sub-arcs. Arc A was also split at the same
        // two intersections (because `splitEdgesByCutter` splits
        // existing edges, not just the new one).
        expect(secondResult.length).toBe(3);

        // Topology:
        //   - 6 vertices: 4 outer endpoints + 2 intersections
        //   - 12 directed half-edges: 3 sub-arcs of A × 2 + 3 sub-arcs of B × 2
        //   - 1 face: the lens digon, bounded by the middle sub-arcs of
        //     A and B (which share intersection-vertex endpoints).
        expect(mesh.vertices.size).toBe(6);
        expect(mesh.halfEdges.size).toBe(12);
        expect(mesh.faces.size).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('no crossings — preserves makeArcEdge behavior (single edge)', () => {
        const mesh = new HalfEdgeMesh();
        const arc = arcFromThreePoints(
            new Vector3(-1, 0, 0),
            new Vector3(0, 1, 0),
            new Vector3(1, 0, 0),
        );
        const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));

        const result = mesh.makeArcEdgeWithCrossings(v1, v2, arc, false);

        // No existing edges to cross → one sub-arc → one half-edge
        // returned (with its twin available via .twin).
        expect(result.length).toBe(1);
        expect(mesh.halfEdges.size).toBe(2);
        expect(mesh.faces.size).toBe(0);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('v1 === v2 produces empty result without touching the arc', () => {
        const mesh = new HalfEdgeMesh();
        const v = mesh.addVertex(new Vector3(0, 0, 0));
        // Construct a valid arc (its parameters don't matter — the v1
        // === v2 guard short-circuits before the arc is inspected).
        const arc = arcFromThreePoints(
            new Vector3(-1, 0, 0),
            new Vector3(0, 1, 0),
            new Vector3(1, 0, 0),
        );
        const result = mesh.makeArcEdgeWithCrossings(v, v, arc, false);
        expect(result.length).toBe(0);
        expect(mesh.halfEdges.size).toBe(0);
    });

    /**
     * Cross-product coverage: arc-line crossing. A line edge already
     * exists; the new arc crosses it at two interior points. The line
     * gets split at both crossings; the new arc gets partitioned into
     * three sub-arcs. The middle sub-arc parallels the middle line
     * sub-segment between the same two intersection vertices — with
     * `allowDigon=true` (the Arc tools' production setting) this
     * produces a digon face bounded by the line below and the arc
     * above.
     */
    it('new arc crossing an existing line splits both at the intersections', () => {
        const mesh = new HalfEdgeMesh();

        // Author an existing horizontal line edge from (-2, 0.5, 0) to (2, 0.5, 0).
        const lA = mesh.addVertex(new Vector3(-2, 0.5, 0));
        const lB = mesh.addVertex(new Vector3(2, 0.5, 0));
        mesh.makeFaceEdge(lA, lB);

        // New arc: upper semicircle of unit circle at origin. Crosses
        // the line at (±0.866, 0.5, 0) — two intersections, the arc
        // partitions into 3 sub-arcs and the line partitions into 3
        // sub-segments.
        const arc = arcFromThreePoints(
            new Vector3(-1, 0, 0),
            new Vector3(0, 1, 0),
            new Vector3(1, 0, 0),
        );
        const aA = mesh.addVertex(new Vector3(-1, 0, 0));
        const aB = mesh.addVertex(new Vector3(1, 0, 0));
        const result = mesh.makeArcEdgeWithCrossings(aA, aB, arc, true);

        expect(result.length).toBe(3);

        // Topology check: 2 line endpoints + 2 arc endpoints + 2
        // intersection vertices = 6 vertices. Line split into 3 sub-
        // segments + arc split into 3 sub-arcs = 6 undirected edges =
        // 12 directed half-edges. One digon face forms where the
        // middle sub-arc parallels the middle line sub-segment.
        expect(mesh.vertices.size).toBe(6);
        expect(mesh.halfEdges.size).toBe(12);
        expect(mesh.faces.size).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    /**
     * Defensive: a new arc whose parameter-0 point coincides with v1
     * (which is the normal case after `findOrAddVertex`) should not be
     * counted as a self-intersection.
     */
    it('endpoint coincidence is not counted as a crossing', () => {
        const mesh = new HalfEdgeMesh();
        const arc = arcFromThreePoints(
            new Vector3(-1, 0, 0),
            new Vector3(0, 1, 0),
            new Vector3(1, 0, 0),
        );
        const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));
        const result = mesh.makeArcEdgeWithCrossings(v1, v2, arc, false);
        // Endpoints already exist (v1 / v2) — the implementation must
        // filter out parameter-0 / parameter-1 "intersections" that
        // are really just the cutter touching its own endpoints.
        expect(result.length).toBe(1);
        expect(mesh.vertices.size).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
