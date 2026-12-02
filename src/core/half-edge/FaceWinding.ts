/**
 * Reverse the winding of a closed set of faces, apart from the cuboid
 * builder (`CuboidBuilder.ts`) so a Mirror placement can turn a shell
 * inside out without loading the builder, which is in the edit lane, off
 * first paint.
 */
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import { writeRingFromThreading } from './VertexRing';

/**
 * Reverse the orientation of every face in a closed-manifold subset.
 * Every face's outer loop (and any inner loops) is traversed in the
 * opposite direction; the resulting geometric normal points the other
 * way. Topology (twin relationships, face ownership) is preserved, and
 * face IDs are unchanged — so the caller's spatial index entries remain
 * valid.
 *
 * Algorithm: for each half-edge in the subset, swap its `next` and
 * `prev` pointers and reassign its `vertex` to the old `prev.vertex` —
 * equivalent to swapping each half-edge's endpoints. This is the
 * standard mesh-orientation-flip procedure restricted to one connected
 * component.
 *
 * **Preconditions:**
 *  - The union of the given faces' half-edges forms a closed manifold:
 *    every half-edge's twin must also be in the subset. If violated,
 *    the function throws and leaves the mesh un-modified.
 * @internal
 */
export function reverseFaceWindingByComponent(faces: Face[]): void {
    const halfEdges = new Set<HalfEdge>();
    for (const face of faces) {
        collectLoopHalfEdges(face.outerLoop, halfEdges);
        for (const inner of face.innerLoops) collectLoopHalfEdges(inner, halfEdges);
    }

    for (const h of halfEdges) {
        if (!h.twin || !halfEdges.has(h.twin)) {
            throw new Error(
                'reverseFaceWindingByComponent: face set is not a closed manifold ' +
                '(a half-edge has a twin outside the subset)',
            );
        }
    }

    // Flipping every loop's direction produces a new
    // outer-loop walk; cached simplicity is stale. Deferred until
    // AFTER the closed-manifold precondition check so the function
    // preserves all-or-nothing contract: if the check throws above,
    // no caches have been touched.
    for (const face of faces) {
        face.isSimpleCache = null;
    }

    // Snapshot before mutation so each update reads the old graph state.
    const oldNext = new Map<HalfEdge, HalfEdge>();
    const oldPrev = new Map<HalfEdge, HalfEdge>();
    const oldVertex = new Map<HalfEdge, Vertex>();
    for (const h of halfEdges) {
        if (!h.next || !h.prev) {
            throw new Error(
                'reverseFaceWindingByComponent: encountered a half-edge with null next/prev',
            );
        }
        oldNext.set(h, h.next);
        oldPrev.set(h, h.prev);
        oldVertex.set(h, h.vertex);
    }

    for (const h of halfEdges) {
        h.next = oldPrev.get(h)!;
        h.prev = oldNext.get(h)!;
        h.vertex = oldVertex.get(oldPrev.get(h)!)!;
        // A whole circle walked the other way (curve-sense plan 2026-11-25).
        if (h.curveForward !== undefined) h.curveForward = !h.curveForward;
    }
    writeRingFromThreading(halfEdges); // ADR-109 phase 1

    // Re-seed vertex.halfEdge so each vertex still points at one of its
    // outgoing half-edges. In the new state, a half-edge `h` is outgoing
    // from `h.prev.vertex`.
    for (const h of halfEdges) {
        if (h.prev) h.prev.vertex.halfEdge = h;
    }
}

function collectLoopHalfEdges(start: HalfEdge | null, out: Set<HalfEdge>): void {
    if (!start) return;
    let h: HalfEdge = start;
    // Guard against corrupted loops — bound the walk.
    let steps = 0;
    const maxSteps = 1_000_000;
    do {
        out.add(h);
        if (!h.next) return;
        h = h.next;
        if (++steps > maxSteps) {
            throw new Error('collectLoopHalfEdges: loop exceeded max traversal steps');
        }
    } while (h !== start);
}
