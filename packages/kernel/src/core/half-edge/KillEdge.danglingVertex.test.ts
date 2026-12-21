/**
 * `killEdge` left a dangling `Vertex.halfEdge` pointer.
 *
 * `killEdge(edge)` removes a twin pair (`edge` and `edge.twin`) from
 * the mesh, merging the face on each side into one. Pre-fix it called
 * `this.halfEdges.delete(...)` on both halves without checking whether
 * either endpoint vertex's `halfEdge` pointer happened to be one of
 * the removed edges. If `vertexA.halfEdge === edge` (an outgoing
 * half-edge of A that's about to be deleted), the pointer survived as
 * a stale UUID, and the validator surfaced *"Vertex X: halfEdge Y not
 * found in mesh.halfEdges"*.
 *
 * The user-visible trigger: moving a face caused an auto-merge
 * with an adjacent face, calling `killEdge` on the shared boundary. A
 * face Move shouldn't normally drop half-edges — but when the new
 * geometry leaves an edge coincident with another, the cleanup path
 * fires `killEdge`. The pointer audit needed to happen regardless of
 * caller.
 *
 * Fix: before deleting, if either endpoint's `halfEdge` pointer is one
 * of the doomed half-edges, swap it to a still-valid outgoing edge of
 * the same vertex (`t_next` for A, `e_next` for B — both established
 * by the relink step above the deletion).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';

describe('killEdge — vertex.halfEdge pointer cleanup', () => {
    it('updates endpoint vertices when their .halfEdge points at the deleted edges', () => {
        // Build a 2-face mesh sharing a single edge — the simplest
        // killEdge scenario.
        //
        //   v0 ─── v1
        //   │  A   │
        //   │      │
        //   v3 ─── v2
        //
        //   killEdge on (v1 → v2) should merge into a single quad face;
        //   but if v1.halfEdge or v2.halfEdge was pointing at the
        //   deleted edge, pre-fix it dangled.
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const v1 = mesh.addVertex(new Vector3(1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 1, 0));
        const v3 = mesh.addVertex(new Vector3(0, 1, 0));
        const v4 = mesh.addVertex(new Vector3(2, 0, 0));
        const v5 = mesh.addVertex(new Vector3(2, 1, 0));

        // Face A: v0-v1-v2-v3
        mesh.makeFaceEdge(v0, v1);
        mesh.makeFaceEdge(v1, v2);
        mesh.makeFaceEdge(v2, v3);
        mesh.makeFaceEdge(v3, v0);

        // Face B: v1-v4-v5-v2 (shares edge v1-v2 with A)
        mesh.makeFaceEdge(v1, v4);
        mesh.makeFaceEdge(v4, v5);
        mesh.makeFaceEdge(v5, v2);

        expect(mesh.faces.size).toBe(2);

        // Find the shared edge v1 → v2 (or v2 → v1).
        const shared = mesh.findHalfEdge(v1, v2);
        expect(shared).not.toBeNull();
        if (!shared) return;

        // Force the canonical dangling-pointer scenario: aim both
        // endpoint vertices' halfEdge fields at the half-edge pair
        // that killEdge will delete.
        v1.halfEdge = shared;             // outgoing from v1 about to die
        v2.halfEdge = shared.twin!;       // outgoing from v2 about to die

        const result = mesh.killEdge(shared);
        expect(result).toBe(true);
        expect(mesh.faces.size).toBe(1);

        // Pointer audit — both v1 and v2 must point to a half-edge
        // that's still in the mesh.
        expect(v1.halfEdge).not.toBeNull();
        expect(v2.halfEdge).not.toBeNull();
        expect(mesh.halfEdges.has(v1.halfEdge!.id)).toBe(true);
        expect(mesh.halfEdges.has(v2.halfEdge!.id)).toBe(true);

        // And the pointer must be an outgoing edge — its twin's
        // vertex (= origin) should equal the vertex it belongs to.
        expect(v1.halfEdge!.twin!.vertex).toBe(v1);
        expect(v2.halfEdge!.twin!.vertex).toBe(v2);
    });
});
