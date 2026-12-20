import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { arcFromThreePoints } from '../math/ArcMath';
import { validateMesh } from './MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

/**
 * A line drawn across a lens-shaped face did not split it.
 *
 * User scenario: draw two arcs forming a lens-shaped face, then draw
 * a line that crosses the lens. Each line crossing snaps to a point
 * on a different boundary arc, so the chain produced by
 * `makeFaceEdgeWithCrossings` has three segments — the middle one
 * connects two adjacent vertices on the lens boundary (separated by
 * one arc edge in the face's outer loop). The user expects the line
 * to split the lens into two faces; instead it silently no-ops, the
 * face count stays at 1, and only the boundary arcs are split.
 *
 * Root cause (triage): `makeFaceEdge`'s step 1
 * called `findHalfEdge`, found the existing curved boundary edge
 * between the two adjacent vertices, and returned it without
 * routing to `splitFace`. The kernel's "edge already exists" check
 * didn't distinguish between "user asking for a line that already
 * exists" (correct to return existing) and "user asking for a line
 * chord parallel to an existing curved boundary" (should split the
 * face along the chord, producing a digon face between the curve
 * and the line).
 *
 * Fix: when `findHalfEdge` returns a CURVED edge (`isArc` /
 * `isBezier`) AND `v1`/`v2` share a common face, route to
 * `splitFace`. `splitFace`'s splice handles the adjacent-vertex
 * pattern correctly — the new line edge becomes part of a 2-cycle
 * digon loop alongside the existing curved edge; the rest of the
 * face inherits a new larger loop.
 *
 * Plus: `splitFace`'s surface-descriptor deduction was upgrading any
 * 4-edge loop to `ruled` without checking that the rulings (the
 * non-rail edges) are straight lines. After the fix this
 * produced validator errors on the 4-edge "rest of the lens" face
 * (3 arcs + 1 line). The fix adds `canBeRuledQuad` to require both
 * rulings to be lines before assigning a `ruled` descriptor; mixed
 * loops degrade to `planar`.
 */
describe('makeFaceEdge — chord across a curved face boundary', () => {
    /**
     * Set up a 4-arc lens-shaped face with corners at the cardinal
     * directions (vN, vE, vS, vW), each pair connected by an arc that
     * bulges outward (toward the diagonals).
     */
    function buildFourArcLens(mesh: HalfEdgeMesh): {
        vN: ReturnType<HalfEdgeMesh['addVertex']>;
        vE: ReturnType<HalfEdgeMesh['addVertex']>;
        vS: ReturnType<HalfEdgeMesh['addVertex']>;
        vW: ReturnType<HalfEdgeMesh['addVertex']>;
    } {
        const vN = mesh.addVertex(new Vector3(0, 1, 0));
        const vE = mesh.addVertex(new Vector3(1, 0, 0));
        const vS = mesh.addVertex(new Vector3(0, -1, 0));
        const vW = mesh.addVertex(new Vector3(-1, 0, 0));
        mesh.makeArcEdgeWithCrossings(
            vN, vE,
            arcFromThreePoints(new Vector3(0, 1, 0), new Vector3(0.7, 0.7, 0), new Vector3(1, 0, 0)),
            true,
        );
        mesh.makeArcEdgeWithCrossings(
            vE, vS,
            arcFromThreePoints(new Vector3(1, 0, 0), new Vector3(0.7, -0.7, 0), new Vector3(0, -1, 0)),
            true,
        );
        mesh.makeArcEdgeWithCrossings(
            vS, vW,
            arcFromThreePoints(new Vector3(0, -1, 0), new Vector3(-0.7, -0.7, 0), new Vector3(-1, 0, 0)),
            true,
        );
        mesh.makeArcEdgeWithCrossings(
            vW, vN,
            arcFromThreePoints(new Vector3(-1, 0, 0), new Vector3(-0.7, 0.7, 0), new Vector3(0, 1, 0)),
            true,
        );
        return { vN, vE, vS, vW };
    }

    it('drawing a chord between adjacent lens corners splits the face into two', () => {
        const mesh = new HalfEdgeMesh();
        const { vN, vE } = buildFourArcLens(mesh);
        // Pre-state: lens face with 4 boundary arcs.
        expect(mesh.faces.size).toBe(1);
        expect(mesh.vertices.size).toBe(4);
        expect(mesh.halfEdges.size).toBe(8);

        // vN and vE are adjacent corners. The original bug: this
        // returned the existing top arc and did NOT split the face.
        // After the fix, the line chord is created and the face splits
        // into a digon (top arc + chord) and a 4-edge face (chord +
        // three remaining arcs).
        const result = mesh.makeFaceEdge(vN, vE);

        // The returned edge IS new (not the existing arc) — verify by
        // checking it's a `line` curve, not an `arc`.
        expect(result.curve.type).toBe('line');

        expect(mesh.faces.size).toBe(2);
        expect(mesh.vertices.size).toBe(4);  // no new vertices
        // 4 original arcs × 2 + new line × 2 = 10 half-edges
        expect(mesh.halfEdges.size).toBe(10);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('the digon face has exactly 2 boundary edges (line + arc)', () => {
        const mesh = new HalfEdgeMesh();
        const { vN, vE } = buildFourArcLens(mesh);
        mesh.makeFaceEdge(vN, vE);

        // Find the face whose outer loop has exactly 2 edges.
        const digonFace = [...mesh.faces.values()].find(f => {
            let count = 0;
            let h = f.outerLoop!;
            do { count++; h = h.next!; } while (h !== f.outerLoop && count < 10);
            return count === 2;
        });
        expect(digonFace).toBeDefined();
        // One edge of the digon is the new line, the other is the
        // existing top arc. Walk the loop and collect curve types.
        const curveKinds: string[] = [];
        let h = digonFace!.outerLoop!;
        do { curveKinds.push(h.curve.type); h = h.next!; } while (h !== digonFace!.outerLoop);
        expect(curveKinds.sort()).toEqual(['arc', 'line']);
    });

    it('the 4-edge face after the split has a `planar` surface (3 arcs + 1 line, rulings not straight)', () => {
        const mesh = new HalfEdgeMesh();
        const { vN, vE } = buildFourArcLens(mesh);
        mesh.makeFaceEdge(vN, vE);

        // Find the face with 4 edges.
        const restFace = [...mesh.faces.values()].find(f => {
            let count = 0;
            let h = f.outerLoop!;
            do { count++; h = h.next!; } while (h !== f.outerLoop && count < 10);
            return count === 4;
        });
        expect(restFace).toBeDefined();
        // The 4-edge loop has 3 arcs + 1 line. Neither rail orientation
        // gives both rulings as straight lines, so `canBeRuledQuad`
        // returns false and the surface descriptor is `planar`.
        expect(restFace!.surface.kind).toBe('planar');
    });

    it('via makeFaceEdgeWithCrossings — line endpoints AT lens corners (chain has no intermediate splits)', () => {
        // Replicates the user scenario more closely: the chord is
        // drawn via the tool's `makeFaceEdgeWithCrossings` entry, which
        // is what the line tool calls. The endpoint snap to existing
        // vertices means the chain is just [v1, v2] with no
        // intermediate intersection vertices.
        const mesh = new HalfEdgeMesh();
        const { vN, vS } = buildFourArcLens(mesh);
        // vN-vS is the *diagonal* chord through the lens (not adjacent
        // — that's the easier case the kernel always handled).
        // Adjacent-vs-diagonal is orthogonal to this scenario; what
        // matters is the chord goes between two boundary vertices.
        // Verify both paths work after the fix.
        const result = sketchDrawSegment(mesh, vN, vS);

        expect(result.length).toBe(1);
        expect(mesh.faces.size).toBe(2);
        expect(mesh.vertices.size).toBe(4);
        expect(mesh.halfEdges.size).toBe(10);  // 4 arcs × 2 + 1 line × 2
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('no shared face — wire-context curve + line returns the existing edge (historical)', () => {
        // When two vertices are connected by a curved WIRE edge (no
        // face on either side), a `makeFaceEdge` call shouldn't try to
        // split or digon — the geometry is ambiguous. Preserve the
        // historical "return existing" behavior so wire-arc graphs
        // stay stable under `makeFaceEdge` queries.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));
        const arc = arcFromThreePoints(
            new Vector3(-1, 0, 0),
            new Vector3(0, 1, 0),
            new Vector3(1, 0, 0),
        );
        const arcHe = mesh.makeArcEdge(v1, v2, arc);
        expect(mesh.faces.size).toBe(0);
        const before = mesh.halfEdges.size;

        const result = mesh.makeFaceEdge(v1, v2);
        // Returned the existing arc; nothing changed.
        expect(result).toBe(arcHe);
        expect(mesh.halfEdges.size).toBe(before);
        expect(mesh.faces.size).toBe(0);
    });

    it('regression: existing line edge between v1 and v2 still returned as-is', () => {
        // The fix narrowed the "return existing" path to plain line
        // edges only — a line-and-line "duplicate" call must still
        // return the existing line without trying to split or digon.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));
        const first = mesh.makeFaceEdge(v1, v2);
        const before = mesh.halfEdges.size;
        const second = mesh.makeFaceEdge(v1, v2);
        expect(second).toBe(first);
        expect(mesh.halfEdges.size).toBe(before);
    });
});
