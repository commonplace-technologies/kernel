import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { arcFromThreePoints } from '../math/ArcMath';
import { validateMesh } from './MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

/**
 * A line segment drawn across an arc, crossing it in two places: the
 * arc and the line were split at the crossings, but the middle segment
 * of the line was lost.
 *
 * Mesh state at bug time (per a bug report): 6 vertices,
 * 10 half-edges, 0 faces. Expected: 12 half-edges. The middle line
 * sub-segment (2 half-edges) is silently dropped.
 *
 * Root cause (same class as an earlier face-split bug): when
 * `makeFaceEdgeWithCrossings` chains `makeFaceEdge` calls through the
 * intersection vertices, the middle call asks for a line between the
 * two crossing vertices. Those vertices were just materialized as
 * splits of the existing arc, so an existing CURVED half-edge — the
 * middle sub-arc — already connects them. With no shared face (this
 * is a free wire scenario), `makeFaceEdge`'s step 1 hit the "no shared
 * face, return existing curved edge" branch and silently returned the
 * sub-arc, dropping the middle line segment.
 *
 * An earlier change narrowed the "return existing" path to plain lines but kept
 * the curved-wire fallback for legitimate "user re-fetches existing
 * arc" semantics. The catch: a chain-builder loop that just split an
 * arc IS asking for a separate line edge, not a re-fetch — same
 * intent as the face-split case, just without a face.
 *
 * Fix (mirrors the `makeArcEdgeWithCrossings` pattern): give
 * `makeFaceEdge` an `allowDigon` parameter and a `makeDigonLineEdge`
 * helper analogous to `makeArcEdge` + `makeDigonArcEdge`. The
 * chain-builder in `makeFaceEdgeWithCrossings` passes `allowDigon=true`
 * so the middle sub-line forms a digon with the middle sub-arc, just
 * as `makeArcEdgeWithCrossings` produces a lens digon when two arcs
 * cross at two points.
 */
describe('makeFaceEdgeWithCrossings — line crossing an arc at two points', () => {
    it('produces 3 line sub-segments + 3 sub-arcs = 12 half-edges', () => {
        const mesh = new HalfEdgeMesh();

        // Arc — upper semicircle of unit circle at origin, endpoints at
        // (-1, 0, 0) and (1, 0, 0), apex at (0, 1, 0).
        const arc = arcFromThreePoints(
            new Vector3(-1, 0, 0),
            new Vector3(0, 1, 0),
            new Vector3(1, 0, 0),
        );
        const vArcLeft = mesh.addVertex(new Vector3(-1, 0, 0));
        const vArcRight = mesh.addVertex(new Vector3(1, 0, 0));
        mesh.makeArcEdgeWithCrossings(vArcLeft, vArcRight, arc);

        // Pre-state: just the arc (2 vertices, 2 half-edges).
        expect(mesh.vertices.size).toBe(2);
        expect(mesh.halfEdges.size).toBe(2);
        expect(mesh.faces.size).toBe(0);

        // Line — chord crossing the arc at y=0.5. The chord extends
        // beyond the arc on both sides so the two crossings are
        // genuinely interior to the line. At y=0.5 the upper
        // semicircle is at x = ±√(1 - 0.25) = ±√0.75 ≈ ±0.866.
        const vLineLeft = mesh.addVertex(new Vector3(-2, 0.5, 0));
        const vLineRight = mesh.addVertex(new Vector3(2, 0.5, 0));
        const lineSegments = sketchDrawSegment(mesh, vLineLeft, vLineRight);

        // The bug: only 2 line segments were created (left tail + right
        // tail), with the middle silently dropped because findHalfEdge
        // returned the middle sub-arc. The fix: 3 line segments.
        expect(lineSegments.length).toBe(3);

        // Topology:
        //   - 6 vertices: 2 arc endpoints + 2 line endpoints + 2 crossings
        //   - 12 half-edges: 3 sub-arcs × 2 + 3 sub-lines × 2
        //   - 1 face: the lens digon between the middle sub-arc and
        //     the middle sub-line (mirrors the arc-arc lens
        //     pattern: when two curves cross at exactly two points,
        //     the middle pieces are coincident on endpoints and form
        //     a 2-cycle face).
        expect(mesh.vertices.size).toBe(6);
        expect(mesh.halfEdges.size).toBe(12);
        expect(mesh.faces.size).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('the middle line edge is distinct from the middle sub-arc (parallel digon)', () => {
        const mesh = new HalfEdgeMesh();
        const arc = arcFromThreePoints(
            new Vector3(-1, 0, 0),
            new Vector3(0, 1, 0),
            new Vector3(1, 0, 0),
        );
        const vArcLeft = mesh.addVertex(new Vector3(-1, 0, 0));
        const vArcRight = mesh.addVertex(new Vector3(1, 0, 0));
        mesh.makeArcEdgeWithCrossings(vArcLeft, vArcRight, arc);

        const vLineLeft = mesh.addVertex(new Vector3(-2, 0.5, 0));
        const vLineRight = mesh.addVertex(new Vector3(2, 0.5, 0));
        const lineSegments = sketchDrawSegment(mesh, vLineLeft, vLineRight);

        // The middle line segment must be a plain line (not the
        // returned-existing arc the bug produced).
        const middle = lineSegments[1];
        expect(middle.curve.type).toBe('line');

        // The middle sub-arc still exists between the two crossing
        // vertices — verifies that the split arc is intact and the new
        // middle line edge is a parallel digon partner.
        const c1 = middle.twin!.vertex;  // crossing-left
        const c2 = middle.vertex;        // crossing-right
        // Walk c1's outgoing edges and confirm there's an arc edge to c2
        // as well as the line edge.
        let arcFound = false;
        let lineFound = false;
        let h: typeof c1.halfEdge = c1.halfEdge;
        if (!h) throw new Error('crossing has no halfEdge');
        const seen = new Set<string>();
        while (h && !seen.has(h.id)) {
            seen.add(h.id);
            if (h.vertex === c2) {
                if (h.curve.type === 'arc') arcFound = true;
                if (h.curve.type === 'line') lineFound = true;
            }
            if (!h.twin) break;
            h = h.twin.next!;
            if (h === c1.halfEdge) break;
        }
        expect(arcFound).toBe(true);
        expect(lineFound).toBe(true);
    });
});
