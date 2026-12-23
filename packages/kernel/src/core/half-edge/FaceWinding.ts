/**
 * Reverse the winding of a closed set of faces, apart from the cuboid
 * builder (`CuboidBuilder.ts`) so a Mirror placement can turn a shell
 * inside out without loading the builder, which is in the edit lane, off
 * first paint.
 */
import type { Face, HalfEdge, Vertex } from './HalfEdgeMesh';
import { collectVertexRing, isDetachedWire, writeFanOrder, writeRingFromThreading } from './VertexRing';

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

    // A vertex whose ring holds a detached wire (ADR-109) cannot have its
    // ring written from the threading: a wire is in no `.next` chain, so
    // after the flip it would still lead to the member it led to before,
    // which the reversed order no longer puts after it; and each half-edge
    // that led to a wire now leaves the other end of its edge, still
    // naming that wire. Where the set holds such a vertex, every ring of
    // the set whose members are all in it or detached wires is kept as it
    // was, read the other way round (the flip reverses the order around
    // each vertex, and a wire stays between the same two edges). A ring
    // shared with faces outside the set is left to the threading, as
    // before, and so is every ring of a set with no wire.
    const kept = ringsToKeep(halfEdges);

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
    // Each threaded member now arrives at the vertex and its twin leaves
    // it; `writeFanOrder` takes the ring in the order the threading reads
    // it backward, which is the old order.
    for (const ring of kept) writeFanOrder(ring.map(({ h, wire }) => (wire ? h : h.twin!)), new Set(ring.filter((m) => m.wire).map((m) => m.h)));

    // Re-seed vertex.halfEdge so each vertex still points at one of its
    // outgoing half-edges. In the new state, a half-edge `h` is outgoing
    // from `h.prev.vertex`.
    for (const h of halfEdges) {
        if (h.prev) h.prev.vertex.halfEdge = h;
    }
}

/**
 * The rings to keep through the flip, read before it: none when no ring
 * around an origin of `halfEdges` holds a detached wire; otherwise every
 * such ring with no member outside `halfEdges` but detached wires, each in
 * ring order with which members are wires.
 */
function ringsToKeep(halfEdges: ReadonlySet<HalfEdge>): { h: HalfEdge; wire: boolean }[][] {
    const out: { h: HalfEdge; wire: boolean }[][] = [];
    const seen = new Set<HalfEdge>();
    let wires = false;
    // A ring holds every edge at its vertex once; bound the walk by the set
    // and a generous allowance for wires.
    const bound = 2 * halfEdges.size + 4096;
    for (const h of halfEdges) {
        if (seen.has(h) || !h.twin) continue;
        let ring: HalfEdge[];
        try {
            ring = collectVertexRing(h.twin.vertex, bound, 'reverseFaceWindingByComponent', h);
        } catch {
            continue; // a ring that does not close: the validator reports it
        }
        for (const m of ring) seen.add(m);
        const members = ring.map((m) => ({ h: m, wire: isDetachedWire(m) }));
        if (!members.every((m) => m.wire || halfEdges.has(m.h))) continue;
        if (members.some((m) => m.wire)) wires = true;
        out.push(members);
    }
    return wires ? out : [];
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
