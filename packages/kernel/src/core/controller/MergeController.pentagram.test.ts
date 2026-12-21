/**
 * The pentagon-Move face loss.
 *
 * A 5-pointed star drawn with 5 \`Draw Line\` commands, then its
 * central pentagon face selected and translated. After the
 * move, the kernel cascaded `killEdge` calls that collapsed all 6
 * faces (5 wings + 1 pentagon) into a single face. The user-visible
 * symptom: the star outline survived but the interior subdivisions
 * disappeared.
 *
 * Root cause: a committed Move calls `MergeController.mergeCoplanarFaces`
 * post-translate to clean up redundant subdivisions (e.g. a diagonal
 * chord split a quad and the user moved it back; the merge re-fuses
 * the quad). But the heuristic didn't distinguish "redundant
 * subdivision created by accident" from "intentional subdivision the
 * user explicitly drew" — both look like adjacent coplanar faces.
 *
 * Fix (this change): `mergeCoplanarFaces` accepts an opt-in
 * `preserveIntentionalSubdivisions` flag. When set, it skips kills
 * whose endpoints would both stay at degree ≥ 3 post-kill (i.e.
 * the endpoints are still genuine line intersections, not redundant
 * subdivision vertices). A committed Move passes the flag; Boolean-
 * composition callers (polyhedral composer, MeshGLConverter) don't,
 * so their existing aggressive merging behavior is unchanged.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { MergeController } from './MergeController';

describe('MergeController — intentional subdivision preservation', () => {
    /**
     * Build a simplified pentagram-style mesh: a single quad (the
     * "pentagon") with 4 adjacent wing triangles. Each shared edge
     * separates 2 coplanar faces; each pentagon vertex is degree 4
     * (two lines meeting). This is the minimal case that reproduces
     * the bug's structural shape — same coplanarity profile as the
     * user's 5-pointed star.
     */
    function makePentagonWithWings(): HalfEdgeMesh {
        const mesh = new HalfEdgeMesh();
        // Central quad (corners at degree-4 intersections after wings)
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.addVertex(new Vector3(1, 0, 0));
        const c = mesh.addVertex(new Vector3(1, 1, 0));
        const d = mesh.addVertex(new Vector3(0, 1, 0));
        mesh.makeFaceEdge(a, b);
        mesh.makeFaceEdge(b, c);
        mesh.makeFaceEdge(c, d);
        mesh.makeFaceEdge(d, a);
        // Wing 1: extends from a-b downward
        const w1 = mesh.addVertex(new Vector3(0.5, -1, 0));
        mesh.makeFaceEdge(a, w1);
        mesh.makeFaceEdge(w1, b);
        // Wing 2: extends from b-c rightward
        const w2 = mesh.addVertex(new Vector3(2, 0.5, 0));
        mesh.makeFaceEdge(b, w2);
        mesh.makeFaceEdge(w2, c);
        // Wing 3: extends from c-d upward
        const w3 = mesh.addVertex(new Vector3(0.5, 2, 0));
        mesh.makeFaceEdge(c, w3);
        mesh.makeFaceEdge(w3, d);
        // Wing 4: extends from d-a leftward
        const w4 = mesh.addVertex(new Vector3(-1, 0.5, 0));
        mesh.makeFaceEdge(d, w4);
        mesh.makeFaceEdge(w4, a);
        return mesh;
    }

    it('preserveIntentionalSubdivisions=true skips kills at degree-4 intersection vertices', () => {
        const mesh = makePentagonWithWings();
        // Sanity: 5 faces (1 pentagon + 4 wings).
        expect(mesh.faces.size).toBe(5);

        const merger = new MergeController(mesh);
        merger.mergeCoplanarFaces(
            undefined,
            undefined,
            { preserveIntentionalSubdivisions: true },
        );

        // No merges — every pentagon-wing edge's endpoints are
        // pentagon corners with degree 4 (2 lines meeting at the
        // intersection). The heuristic skips them.
        expect(mesh.faces.size).toBe(5);
    });

    it('preserveIntentionalSubdivisions=true still merges a chord-split-quad (the canonical redundant case)', () => {
        // Mirrors the test in MergeController.test.ts:87 — but with
        // the opt-in flag set. The chord-split-quad's split-vertex
        // endpoints are degree 3 (corner + diagonal), so the
        // heuristic ALLOWS the kill (at least one endpoint falls to
        // degree 2 post-kill, restoring the original quad).
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: b } = mesh.makeEdgeVertex(a, new Vector3(1, 0, 0));
        const { vertex: c } = mesh.makeEdgeVertex(b, new Vector3(1, 1, 0));
        const { vertex: d } = mesh.makeEdgeVertex(c, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(d, a);
        mesh.makeFaceEdge(a, c); // diagonal split
        expect(mesh.faces.size).toBe(2);

        new MergeController(mesh).mergeCoplanarFaces(
            undefined,
            undefined,
            { preserveIntentionalSubdivisions: true },
        );

        // Re-emerges as a single quad — the redundant diagonal is
        // killed because endpoints a and c fall from degree 3 to
        // degree 2 post-kill.
        expect(mesh.faces.size).toBe(1);
    });
});
