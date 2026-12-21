/**
 * Stray wire stubs an imprint's cut leaves on a face, taken out before
 * the seams are paired (`SolidImprint` step 4).
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { edgeHolds, edgesOf } from './ImprintTubes';
import { collectVertexRing, isDetachedWire } from './VertexRing';

export { zipLoopSpikes } from './ImprintSpikes';

/**
 * A stub: a detached wire whose ends lie within {@link STUB_TOLS} of the
 * imprint's tolerance of each other. A cut that ends that close to an
 * edge leaves one on its face. It bounds no piece, and it is taken out
 * before the seams are paired: it lies on the other solid only because
 * the whole of it is within the band of that solid's faces, so it found
 * no partner, and left in, it would stay a loose wire in the operand
 * (ABC 00064735, 0007 00070288, 00070634, 00075319: lines of 1.4 to 4.3
 * tolerances at a cutter's corner).
 */
function isStub(h: HalfEdge, tol: number): boolean {
    return isDetachedWire(h) && h.twin !== null && h.vertex.position.distanceTo(h.twin.vertex.position) <= STUB_TOLS * tol;
}

/** How many imprint tolerances long a detached wire may be and still be a stub. */
const STUB_TOLS = 8;

/** The edges at `v`, or `null` where its ring does not close. */
function ringAt(mesh: HalfEdgeMesh, v: Vertex): HalfEdge[] | null {
    if (!v.halfEdge) return [];
    try {
        return collectVertexRing(v, mesh.loopWalkBound(), 'imprint/stubs');
    } catch {
        return null;
    }
}

/**
 * A detached wire lying along an edge of a face, end to end within `tol`,
 * whose ends the edge does not share hold nothing else: the edge made
 * twice. One cut made the wire inside a face, a later cut made the edge
 * across the face through the wire's free end without meeting it, and
 * each side's seam would pair one edge with two (ABC 00062695, 00064735,
 * 00075934: a cutter's straight edge lying in a flat face of the host,
 * cut once as a wire and once across the face). Two lines are the same
 * by their ends; any other pair when each one's samples lie on the other
 * within `tol` (ABC 0007-00077510: a cutter's rim arc made as a wire and
 * again as the edge of a flat piece, 9e-11 apart). A wire made twice is
 * one too: the copy whose own end holds nothing else goes, the other
 * stays (the verb fuzzer, fuzz hunt fb9ff3ce53: an arc of a solid's outline
 * lying on the other's wall, cut onto the wall twice, its ends on two
 * vertices 4e-16 apart; the copy's loose end kept the outline from
 * closing, so it stayed wires and found no partner in one frame only).
 */
function isCopyOfEdge(mesh: HalfEdgeMesh, h: HalfEdge, tol: number): boolean {
    if (!isDetachedWire(h) || !h.twin) return false;
    const p = h.twin.vertex, q = h.vertex;
    for (const c of mesh.spatialIndex.query(p.position, tol)) {
        const v = c.type === 'vertex' ? mesh.vertices.get(c.id) : undefined;
        if (!v || v.position.distanceTo(p.position) > tol) continue;
        for (const e of ringAt(mesh, v) ?? []) {
            if (e === h || e === h.twin) continue;
            if (e.vertex.position.distanceTo(q.position) > tol) continue;
            if ((h.curve.type !== 'line' || e.curve.type !== 'line') && !alongEachOther(mesh, h, e, tol)) continue;
            const loose = [p, q].filter((x) => x !== v && x !== e.vertex);
            if (!loose.every((x) => ringAt(mesh, x)?.length === 1)) continue;
            if (!isDetachedWire(e)) return true;
            // Two wires: `h` goes unless `e` holds nothing at its own ends
            // either, and then only one of the two does.
            const eLoose = [e.twin!.vertex, e.vertex].filter((x) => x !== p && x !== q);
            if (!eLoose.every((x) => ringAt(mesh, x)?.length === 1) || h.id > e.id) return true;
        }
    }
    return false;
}

/** Samples of a curved wire and edge read to tell they are one curve ({@link isCopyOfEdge}). */
const COPY_SAMPLES = 7;

/** Each edge's interior samples lie on the other within `tol`. */
function alongEachOther(mesh: HalfEdgeMesh, h: HalfEdge, e: HalfEdge, tol: number): boolean {
    return sampleHalfEdgeUniform(h, COPY_SAMPLES, mesh).slice(1, -1).every((p) => edgeHolds(mesh, e, p, tol))
        && sampleHalfEdgeUniform(e, COPY_SAMPLES, mesh).slice(1, -1).every((p) => edgeHolds(mesh, h, p, tol));
}

/**
 * Take every stub out of `mesh`, and every straight wire that is a copy
 * of an edge (`isCopyOfEdge`), and an end either leaves with no edge.
 * Returns how many went.
 * @internal
 */
export function removeStubs(mesh: HalfEdgeMesh, tol: number): number {
    return removeWires(mesh, (h) => isStub(h, tol) || isCopyOfEdge(mesh, h, tol));
}

/**
 * Take out every straight wire that is a copy of an edge (`isCopyOfEdge`),
 * and an end either leaves with no edge. Returns how many went.
 * @internal
 */
export function removeEdgeCopies(mesh: HalfEdgeMesh, tol: number): number {
    return removeWires(mesh, (h) => isCopyOfEdge(mesh, h, tol));
}

function removeWires(mesh: HalfEdgeMesh, pick: (h: HalfEdge) => boolean): number {
    const stubs = [...edgesOf(mesh)].filter(pick);
    for (const h of stubs) {
        const ends = [h.vertex, h.twin!.vertex];
        mesh.deleteEntities(new Set([h.id, h.twin!.id]));
        for (const v of ends) if (mesh.vertices.get(v.id) === v && !v.halfEdge) mesh.killVertex(v);
    }
    return stubs.length;
}
