/**
 * killVertex cleanup audit — a follow-up to the killEdge fix (which fixed killEdge's
 * dangling `Vertex.halfEdge` pointer). Pins two structural claims
 * about killVertex that the audit verified.
 *
 * Conclusion: killVertex does NOT have the analogous cleanup gap.
 * The audit also surfaced an UNRELATED gap in `splitEdge` (the
 * substrate the audit walks through) — that was pinned as a
 * limitation regression ("regression: splitEdge
 * leaves spatial index stale") and CLOSED by the splitEdge
 * spatial-index patch (2026-05-27, see the limitations list).
 *
 * 1. **Vertex.halfEdge does NOT dangle (the killEdge pattern doesn't
 *    apply to killVertex).** The only vertex whose `.halfEdge` could
 *    point at a deleted half-edge is `v` itself — and `v` is deleted
 *    immediately after by line 9215, so the pointer is collected
 *    with the vertex. Neighboring vertices' `.halfEdge` pointers
 *    only address OUTGOING edges from that vertex; the half-edges
 *    deleted by killVertex (h_out and h_in.twin) are not outgoing
 *    from either v_prev or v_next, so the pre-deletion audit pattern
 *    added to killEdge has no analog here.
 *
 * 2. **Surviving merged edges are re-rasterized into the spatial
 *    index at their NEW endpoints.** After killVertex(vm) merges
 *    v0→vm and vm→v1 into v0→v1, the survivor half-edge `h_in` (and,
 *    in the twin branch, `h_out.twin`) EXTENDS across vm. killVertex
 *    now calls `spatialIndex.update` on each extended survivor (see
 *    `HalfEdgeMesh.killVertex` → `reindexExtendedSurvivor`), so a
 *    `queryBox` / `raycast` over the newly-covered span finds it.
 *
 *    History — why this needed an explicit fix: it used to "work"
 *    only by a happy coincidence of the splitEdge gap above. The
 *    survivor `h_in` was first inserted when the un-split v0→v1 edge
 *    was created, walking ALL cells between v0 and v1; `splitEdge`
 *    didn't update those entries, so `killVertex` putting
 *    `h_in.vertex` back to v1 silently rolled the index back to a
 *    correct state. Once `splitEdge` was patched (2026-05-27) to keep
 *    the index current, the survivor was left freshly indexed at
 *    SHORT length and the coincidence vanished — so `killVertex` grew
 *    its own survivor update calls (the follow-up this file flagged;
 *    re-surfaced by the BSP assembler's `mergeCollinearEdges`
 *    caller, which freshly short-indexes survivors). The strict probe
 *    below (radius 0, no neighbor-cell leniency) genuinely exercises
 *    that fix — pre-fix it misses the survivor in the half it never
 *    covered.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';

describe('killVertex — cleanup gap audit (killEdge follow-up)', () => {
    it('vertex.halfEdge pointers do not dangle (the killEdge pattern does not apply to killVertex)', () => {
        // Build a quad and split one edge. killVertex on the
        // midpoint should restore the original quad. Every surviving
        // vertex's `.halfEdge` must still resolve in `mesh.halfEdges`.
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(4, 0, 0));
        const v2 = mesh.addVertex(new Vector3(4, 4, 0));
        const v3 = mesh.addVertex(new Vector3(0, 4, 0));
        mesh.makeFaceEdge(v0, v1);
        mesh.makeFaceEdge(v1, v2);
        mesh.makeFaceEdge(v2, v3);
        mesh.makeFaceEdge(v3, v0);
        const v0v1 = Array.from(mesh.halfEdges.values()).find(
            (he) => he.twin && he.twin.vertex === v0 && he.vertex === v1,
        );
        const vm = mesh.splitEdge(v0v1!, new Vector3(2, 0, 0));
        expect(mesh.killVertex(vm)).toBe(true);

        for (const v of mesh.vertices.values()) {
            if (v.halfEdge) {
                expect(mesh.halfEdges.has(v.halfEdge.id)).toBe(true);
            }
        }
    });

    it('extended survivors are re-rasterized into the spatial index at their NEW endpoints (strict probe over the newly-covered span)', () => {
        // Build a quad, split the v0→v1 edge at the midpoint vm=(2,0,0),
        // then kill vm. Post-`splitEdge`-patch (2026-05-27) the two
        // survivors are freshly indexed at SHORT length:
        //   E  (v0→v1) was indexed v0→vm  → cells x ∈ {0,1,2}
        //   Et (v1→v0) was indexed v1→vm  → cells x ∈ {2,3,4}
        // After the merge both span the full v0..v1 extent (x ∈ {0..4}).
        // killVertex must re-rasterize them; without that, a strict probe
        // in the half each survivor did NOT previously cover misses it.
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(4, 0, 0));
        const v2 = mesh.addVertex(new Vector3(4, 4, 0));
        const v3 = mesh.addVertex(new Vector3(0, 4, 0));
        mesh.makeFaceEdge(v0, v1);
        mesh.makeFaceEdge(v1, v2);
        mesh.makeFaceEdge(v2, v3);
        mesh.makeFaceEdge(v3, v0);
        const v0v1 = Array.from(mesh.halfEdges.values()).find(
            (he) => he.twin && he.twin.vertex === v0 && he.vertex === v1,
        );
        const vm = mesh.splitEdge(v0v1!, new Vector3(2, 0, 0));
        expect(mesh.killVertex(vm)).toBe(true);

        // Identify both survivors of the merge by topology.
        const E = Array.from(mesh.halfEdges.values()).find(
            (he) => he.twin && he.twin.vertex === v0 && he.vertex === v1,
        );
        const Et = Array.from(mesh.halfEdges.values()).find(
            (he) => he.twin && he.twin.vertex === v1 && he.vertex === v0,
        );
        expect(E).toBeDefined();
        expect(Et).toBeDefined();

        // Strict raycast (radius 0 → NO neighbor-cell leniency) at x=3.5 —
        // squarely in the FAR half (cell x=3) that E's pre-merge short
        // segment (x ∈ {0,1,2}) never covered. Pre-fix E is missing here;
        // post-fix the re-rasterized E spans the full extent and is found.
        const farProbe = mesh.spatialIndex.raycast(
            new Vector3(3.5, 0, 10), new Vector3(0, 0, -1), 0, 100, 0,
        );
        expect(farProbe.some((item) => item.id === E!.id)).toBe(true);

        // ...and at x=0.5 — in the NEAR half (cell x=0) that Et's pre-merge
        // short segment (x ∈ {2,3,4}) never covered. Symmetric check for the
        // twin survivor.
        const nearProbe = mesh.spatialIndex.raycast(
            new Vector3(0.5, 0, 10), new Vector3(0, 0, -1), 0, 100, 0,
        );
        expect(nearProbe.some((item) => item.id === Et!.id)).toBe(true);

        // The marquee `queryBox` scenario from the bug report: a box over the
        // far-half cell (x=3) must surface the merged edge E.
        const box = mesh.spatialIndex.queryBox(
            new Vector3(3.1, -0.1, -0.1), new Vector3(3.9, 0.1, 0.1),
        );
        expect(box.some((item) => item.id === E!.id)).toBe(true);
    });

});
