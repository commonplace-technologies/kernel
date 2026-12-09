/**
 * WireSurgery — the splices the erase makes when it turns a face's edges
 * into wires and takes a wire out (plan 122 H6: link writes live in
 * `half-edge/`, behind primitives; moved unchanged from
 * `EraseController.ts`).
 * @internal
 */
import { releaseFromRing, writeRingFromThreading } from './VertexRing';
import type { HalfEdgeMesh, Face, HalfEdge, Vertex } from './HalfEdgeMesh';

/**
 * Null the face pointers (outer + inner loops) of a dying face and drop
 * it from the registry — its edges demote to wires. Inner-loop edges are
 * included (raw `deleteEntities` historically nulled only the outer
 * loop, leaking pointers to a deleted face).
 *
 * @internal
 */
export function demoteFaceToWires(mesh: HalfEdgeMesh, face: Face): void {
    const guardMax = mesh.halfEdges.size + 1;
    const nullLoop = (start: HalfEdge | null) => {
        if (!start) return;
        let h: HalfEdge | null = start;
        let steps = 0;
        do {
            // A (u, v) trim was in the face's surface (ADR-002 D1): it goes with the face.
            if (h.face === face) { h.face = null; if (h.paramTrim) h.paramTrim = undefined; }
            h = h.next;
            steps++;
        } while (h && h !== start && steps < guardMax);
    };
    nullLoop(face.outerLoop);
    for (const inner of face.innerLoops) nullLoop(inner);
    mesh.spatialIndex.remove(face.id);
    mesh.faces.delete(face.id);
}

/**
 * Unthread a wire half-edge pair from the `.next` chains at BOTH
 * endpoints using the per-VERTEX splice rule:
 *
 *   at origin O:  he.prev  → twin.next   (p.next = s)
 *   at dest   D:  twin.prev → he.next    (q.next = r)
 *
 * This is the correct inverse of `linkEdgePairAtVertex`'s threading.
 * (The naive per-HALF-EDGE splice `prev.next = next` — what raw
 * `deleteEntities` does — sets `null` at a slit dead-end where
 * `he.next === twin`, breaking the face loop.) Degenerate forms fall
 * out naturally: a slit dead-end at D has `he.next === twin`, so the
 * D-splice self-skips; an isolated segment self-skips at both ends.
 *
 * @internal
 */
export function unthreadWirePair(he: HalfEdge, twin: HalfEdge): void {
    // ADR-109 phase 4 — the ring entries the threading below does not
    // write (a detached wire just before the pair in a ring).
    releaseFromRing(he);
    releaseFromRing(twin);
    const p = he.prev;
    const s = twin.next;
    if (p && s && p !== twin && s !== he) {
        p.next = s;
        s.prev = p;
        writeRingFromThreading([p]); // ADR-109 phase 1
    }
    const q = twin.prev;
    const r = he.next;
    if (q && r && q !== he && r !== twin) {
        q.next = r;
        r.prev = q;
        writeRingFromThreading([q]); // ADR-109 phase 1
    }
}

/**
 * Remove the pair from the maps + spatial index, rescuing `vertex.halfEdge` pointers first.
 *
 * @internal
 */
export function deletePair(mesh: HalfEdgeMesh, he: HalfEdge, twin: HalfEdge): void {
    rescueVertexPointer(mesh, twin.vertex, he, twin); // origin's outgoing is he
    rescueVertexPointer(mesh, he.vertex, twin, he); // dest's outgoing is twin
    mesh.spatialIndex.remove(he.id);
    mesh.spatialIndex.remove(twin.id);
    mesh.halfEdges.delete(he.id);
    mesh.halfEdges.delete(twin.id);
}

/**
 * If `v.halfEdge` is one of the dying pair, repoint it at another
 * outgoing half-edge (candidate.twin.vertex === v), or null if none —
 * the same rescue `killEdge` performs.
 *
 * @internal
 */
export function rescueVertexPointer(
    mesh: HalfEdgeMesh,
    v: Vertex,
    dyingA: HalfEdge,
    dyingB: HalfEdge,
): void {
    if (v.halfEdge !== dyingA && v.halfEdge !== dyingB) return;
    let replacement: HalfEdge | null = null;
    for (const candidate of mesh.halfEdges.values()) {
        if (candidate === dyingA || candidate === dyingB) continue;
        if (candidate.twin && candidate.twin.vertex === v) {
            replacement = candidate;
            break;
        }
    }
    v.halfEdge = replacement;
}
