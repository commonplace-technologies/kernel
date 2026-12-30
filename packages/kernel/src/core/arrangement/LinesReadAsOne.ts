/**
 * The straight edges of a plane read with the vertices standing at one point
 * taken for one ({@link SplitPoints}), where two solids that touch have edges
 * of their own along one line.
 * @internal
 */
import type { HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import type { Arrangement2D, SegmentId } from './Arrangement2D';
import { ptNear2 } from './ArrangementSync';
import { projectToPlane, type PlaneFrame } from './PlanarClusters';

/**
 * Give every fragment of `arr` its edge, all of `lines` inserted: the edge
 * that spans it, or, where a corner of another solid stands on an edge, the
 * longer edge it is a part of. Of two edges between the same two points, one
 * with an open side is taken before one with faces on both. False where that
 * tells no edge: two of them have an open side, or lines cross at no vertex.
 * @internal
 */
export function readLinesAsOne(
    arr: Arrangement2D,
    lines: ReadonlyMap<SegmentId, HalfEdge>,
    frame: PlaneFrame,
    planeTol: number,
    registerVid: (vid: number, v: Vertex) => boolean,
    vidToVertex: ReadonlyMap<number, Vertex>,
    fragToHe: Map<number, HalfEdge>,
    heToFrag: Map<string, number>,
    halvesRead: (he: HalfEdge) => HalfEdge[],
): boolean {
    const tol = Math.max(arr.weldTolerance(), planeTol);
    const spans = new Set<number>();
    const isOpen = (he: HalfEdge) => !he.face || !he.twin!.face;
    for (const [segId, he] of lines) {
        const origin = he.twin!.vertex, dest = he.vertex;
        const o2 = projectToPlane(frame, origin.position);
        const d2 = projectToPlane(frame, dest.position);
        const frags = arr.fragmentsOwnedBy(segId);
        if (frags.length === 0) return false;
        for (const f of frags) {
            const pa = arr.vertexPosition(f.a);
            const pb = arr.vertexPosition(f.b);
            if (!pa || !pb) return false;
            const along = (pb.x - pa.x) * (d2.x - o2.x) + (pb.y - pa.y) * (d2.y - o2.y) > 0;
            const [first, last] = along ? [f.a, f.b] : [f.b, f.a];
            const [pf, pl] = along ? [pa, pb] : [pb, pa];
            if (ptNear2(pf, d2, tol) || ptNear2(pl, o2, tol)) return false; // shorter than tol
            const starts = ptNear2(pf, o2, tol), ends = ptNear2(pl, d2, tol);
            if (starts && !registerVid(first, origin)) return false;
            if (ends && !registerVid(last, dest)) return false;
            const whole = starts && ends;
            const other = fragToHe.get(f.id);
            if (other && isOpen(other) && isOpen(he)) return false;
            if (!other || isOpen(he) || (whole && !spans.has(f.id) && !isOpen(other))) {
                fragToHe.set(f.id, along ? he : he.twin!);
                if (whole) spans.add(f.id);
                else spans.delete(f.id);
            }
            for (const x of halvesRead(he)) heToFrag.set(x.id, f.id);
        }
    }
    return arr.allFragments().every((f) => fragToHe.has(f.id) && vidToVertex.has(f.a) && vidToVertex.has(f.b));
}
