/**
 * Merge away a face whose corners have come to one point (validator rule
 * 34: a zero-area face).
 *
 * The curved re-fit (ADR-026 §G) puts cut vertices on their surface. Where
 * the BSP soup left a thin triangle at a tangent touch (OCCT ZG4: a
 * frustum's top circle touching a box's side plane at its top edge), the
 * re-fit puts all its corners on the circle at the same point, and the
 * triangle encloses nothing. Points closer than `RESOLUTION_REL · L` are
 * one point (`tolerances/basis.ts`), so the corners are merged into one
 * vertex and the face and its edges go: each neighbor loses the
 * half-edge it shared with the face, and the faces round the point meet
 * at the one vertex. V − E + F changes by −(n−1) + n − 1 = 0 for an
 * n-gon.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { writeRingFromThreading } from '../half-edge/VertexRing';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { retargetEnd, setOutgoing, unthreadFromLoop } from '../half-edge/LinkSplice';

function loopOf(head: HalfEdge, cap: number): HalfEdge[] | null {
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = head;
    for (let i = 0; h && i <= cap; i++) {
        out.push(h);
        h = h.next;
        if (h === head) return out;
    }
    return null;
}

/**
 * Merge every flat face of `mesh` whose corners all lie within the kernel's
 * resolution of one another into a single vertex, in place. A face is
 * left as it is when it has an inner loop, when a corner carries a wire
 * or an open edge, or when a neighbor would be left with fewer than
 * three sides. Returns the number of faces merged away.
 * @internal
 */
export function collapsePointFaces(mesh: HalfEdgeMesh, cap: number): number {
    const tol = RESOLUTION_REL * scaleFor([...mesh.vertices.values()].map((v) => v.position));
    let merged = 0;
    for (const face of [...mesh.faces.values()]) {
        if (!mesh.faces.has(face.id) || face.surface.kind !== 'planar' || !face.outerLoop || face.innerLoops.length > 0) continue;
        const loop = loopOf(face.outerLoop, cap);
        if (!loop || loop.length < 3) continue;
        const keep = loop[0].vertex;
        if (!loop.every((h) => h.vertex.position.distanceTo(keep.position) <= tol)) continue;
        if (collapse(mesh, face, loop, keep, cap)) merged++;
    }
    return merged;
}

function collapse(mesh: HalfEdgeMesh, face: Face, loop: readonly HalfEdge[], keep: Vertex, cap: number): boolean {
    const corners = new Set(loop.map((h) => h.vertex));
    const inLoop = new Set(loop);
    // Each neighbor keeps three sides or more.
    const lost = new Map<Face, number>();
    for (const h of loop) {
        const t = h.twin;
        if (!t || !t.face || t.face === face || inLoop.has(t)) return false;
        lost.set(t.face, (lost.get(t.face) ?? 0) + 1);
    }
    for (const [f, n] of lost) {
        let size = 0;
        for (const head of [f.outerLoop, ...f.innerLoops]) {
            if (!head) continue;
            const l = loopOf(head, cap);
            if (!l) return false;
            if (l.some((x) => x.twin && inLoop.has(x.twin))) size = l.length;
        }
        if (size - n < 3) return false;
    }
    // No wire or open edge at a corner: the ring there is all face loops.
    // `incident`: the half-edges arriving at a corner that stay.
    const incident: HalfEdge[] = [];
    for (const he of mesh.halfEdges.values()) {
        if (!corners.has(he.vertex)) continue;
        if (!he.face || !he.twin || !he.twin.face) return false;
        if (!inLoop.has(he) && !inLoop.has(he.twin)) incident.push(he);
    }

    for (const h of loop) {
        const t = h.twin!;
        unthreadFromLoop(t);
        for (const x of [h, t]) {
            mesh.halfEdges.delete(x.id);
            mesh.spatialIndex.remove(x.id);
        }
    }
    mesh.faces.delete(face.id);
    mesh.spatialIndex.remove(face.id);
    for (const he of incident) if (he.vertex !== keep) retargetEnd(he, keep);
    for (const v of corners) {
        if (v === keep) continue;
        mesh.vertices.delete(v.id);
        mesh.spatialIndex.remove(v.id);
    }
    // An outgoing half-edge: the one after any arriving one, the loops spliced.
    setOutgoing(keep, incident[0]?.next ?? null);
    writeRingFromThreading(incident);
    return true;
}
