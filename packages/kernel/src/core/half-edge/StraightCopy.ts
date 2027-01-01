/**
 * The imprint's check for a stretch already drawn (Imprint.ts, step 2 of
 * `applyPlan`).
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { faceHoldingWire } from './FaceRegion';
import { collectVertexRing, isDetachedWire } from './VertexRing';

/**
 * Whether a straight edge already runs from `a` or `b` to the other's
 * place (within `tol`): the stretch `a b` drawn again. A sheet meeting
 * a face at a corner and crossing it there is cut first, along the same
 * line, as a wire from that corner; splitting the face along a second
 * edge from the corner, coincident with the wire, leaves the vertex sort
 * a tie, and both faces' loops wound through each other. A ring that
 * does not close answers `false`.
 * @internal
 */
export function straightCopyAt(mesh: HalfEdgeMesh, a: Vertex, b: Vertex, tol: number): boolean {
    for (const [from, to] of [[a, b], [b, a]] as const) {
        let ring: HalfEdge[];
        try {
            ring = collectVertexRing(from, mesh.loopWalkBound(), 'imprint/straightCopyAt');
        } catch {
            return false;
        }
        if (ring.some((h) => h.curve.type === 'line' && h.vertex.position.distanceTo(to.position) <= tol)) return true;
    }
    return false;
}

/** Distance from `p` to the segment `a b`. */
function segmentDistance(p: Vector3, a: Vector3, b: Vector3): number {
    const ab = b.clone().sub(a), l2 = ab.lengthSq();
    const t = l2 > 0 ? Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / l2)) : 0;
    return a.clone().addScaledVector(ab, t).distanceTo(p);
}

/**
 * Whether a cut point `p` is at least as near the vertex `v` as every
 * straight edge of `edges` that does not end at `v`: the side the point
 * lies on holds `v`. Across a fan of sliver faces narrower than the band
 * (an STL soup's triangles meeting at an apex), a point on one long side
 * is within the band of a vertex another cut made on the other; snapped
 * there, the cut across the sliver ends where it starts, and the sliver
 * stays joined across it (Thingi10K 61201).
 * @internal
 */
export function vertexNearestAt(edges: readonly HalfEdge[], v: Vertex, p: Vector3): boolean {
    const d = v.position.distanceTo(p);
    return edges.every((h) => h.vertex === v || h.twin!.vertex === v || h.curve.type !== 'line' || segmentDistance(p, h.twin!.vertex.position, h.vertex.position) >= d);
}

/**
 * The edges of a face's loop nearest `p` first, where every edge is
 * straight (else as they are): a cut point within the band of two sides
 * of a sliver splits the side it lies on, not the first one met
 * (Thingi10K 61201, as `vertexNearestAt`).
 * @internal
 */
export function nearestSideFirst(edges: readonly HalfEdge[], p: Vector3): readonly HalfEdge[] {
    if (!edges.every((h) => h.curve.type === 'line')) return edges;
    const d = new Map(edges.map((h) => [h, segmentDistance(p, h.twin!.vertex.position, h.vertex.position)]));
    return [...edges].sort((x, y) => d.get(x)! - d.get(y)!);
}

/**
 * Whether the crossings `p` (of side `g`) and `q` (of side `h`) of a cut
 * are two points, though within the band of each other: two straight
 * sides that meet, if at all, away from both (a sliver's two long sides,
 * crossed where the sliver is narrower than the band; not a corner met
 * by both its edges). Merged, the cut across the sliver is a point (Thingi10K 61201).
 * @internal
 */
export function sidesApart(g: HalfEdge | undefined, h: HalfEdge | undefined, p: Vector3, q: Vector3, tol: number): boolean {
    if (!g || !h || g === h || g.curve.type !== 'line' || h.curve.type !== 'line' || p.distanceTo(q) === 0) return false;
    const ends = [h.vertex, h.twin!.vertex], a = g.twin!.vertex.position, b = g.vertex.position;
    // Two sides that part, not one seam's two halves (each end of one at an end of the other).
    if (ends.every((v) => Math.min(v.position.distanceTo(a), v.position.distanceTo(b)) <= tol)) return false;
    return [g.vertex, g.twin!.vertex].every((v) => !ends.includes(v) || (v.position.distanceTo(p) > tol && v.position.distanceTo(q) > tol));
}

/**
 * Every outgoing half-edge at `v` is a detached wire (or `v` has none).
 * @internal
 */
export function wireOnlyVertex(mesh: HalfEdgeMesh, v: Vertex): boolean {
    if (!v.halfEdge) return true;
    try {
        return collectVertexRing(v, mesh.loopWalkBound(), 'imprint').every(isDetachedWire);
    } catch {
        return false;
    }
}

/**
 * Whether the wire `h`, which passes through a point of one of `pieces`,
 * lies in it. A wire with both ends free is in no face's ring, so none is
 * named as holding it: in the pieces' plane it lies there.
 * @internal
 */
export function wireLiesIn(mesh: HalfEdgeMesh, h: HalfEdge, pieces: readonly Face[], plane: { n: Vector3; d: number } | null | undefined, tol: number): boolean {
    const holder = faceHoldingWire(mesh, h);
    if (holder) return pieces.includes(holder);
    if (!plane || !wireOnlyVertex(mesh, h.vertex) || !wireOnlyVertex(mesh, h.twin!.vertex)) return false;
    // A curve can leave the plane between two ends on it.
    return sampleHalfEdgeUniform(h, 9, mesh).every((p) => Math.abs(plane.d - plane.n.dot(p)) <= tol);
}

/**
 * The two vertices a short straight link of a cut (`ImprintTubes.linksChain`)
 * runs between. At each end, the nearest vertex within `tol` that the
 * imprint made (`made`) or that only wires meet; where both ends would
 * take one vertex, the nearer end takes it; a new vertex (`make`) where
 * an end has none left.
 * @internal
 */
export function linkEnds(mesh: HalfEdgeMesh, made: readonly Vertex[], ends: { start: Vector3; end: Vector3 }, tol: number, make: (p: Vector3) => Vertex): [Vertex, Vertex] {
    const near = (p: Vector3, not?: Vertex): Vertex | undefined => {
        const own = mesh.spatialIndex.query(p, tol).flatMap((c) => { const v = c.type === 'vertex' ? mesh.vertices.get(c.id) : undefined; return v && wireOnlyVertex(mesh, v) ? [v] : []; });
        return [...made, ...own].filter((v) => v !== not && v.position.distanceTo(p) <= tol).sort((x, y) => x.position.distanceTo(p) - y.position.distanceTo(p))[0];
    };
    const a0 = near(ends.start), b0 = near(ends.end);
    const aFirst = !a0 || !b0 || a0 !== b0 || a0.position.distanceTo(ends.start) <= a0.position.distanceTo(ends.end);
    const a = aFirst ? (a0 ?? make(ends.start)) : undefined;
    const b = near(ends.end, a) ?? make(ends.end);
    return [a ?? near(ends.start, b) ?? make(ends.start), b];
}
