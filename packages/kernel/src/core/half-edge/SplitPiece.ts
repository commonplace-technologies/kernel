/**
 * Which piece of an edge, already split by this gesture, holds a point.
 *
 * A tool that resolves several snapped points before it splits anything
 * holds each point's edge as it was when the point was snapped. When two
 * of the points name ONE edge (a chord across a circle's rim, a line laid
 * along a box edge, a chord between two points of an arc, an ellipse or a
 * Bezier), the first split leaves that half-edge holding only one of the
 * two pieces: `splitEdge` keeps the half-edge from its origin to the new
 * vertex. Splitting it again at the second point puts the vertex on a
 * piece it is not on: a fold along a straight edge (the new vertex lies
 * past the end of the piece, and the edge runs out and back), or a curve
 * cut at a parameter clamped to its span, which leaves its ends off its
 * vertices.
 *
 * {@link edgePieceHolding} answers it: from the snapped half-edge, walk the
 * pieces through the vertices this gesture made by splitting, and take
 * the piece nearest the point, measured to its own curve (a straight
 * piece as the segment, an arc or an ellipse within its span, a freeform
 * curve by its nearest point). A gesture that split nothing gets its
 * half-edge back unchanged.
 * @internal
 */
import { Line3, Vector3 } from '../math/linear';
import { closestPointOnLine } from '../math/PinnedThreeMath';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { nearestPointOnArc } from '../math/ArcMath';
import { nearestPointOnEllipse } from '../math/EllipseMath';
import { edgeDrawPolyline, nearestOnHalfEdgeCurve } from './CurvedEdgeGeometry';
import { collectVertexRing } from './VertexRing';

/**
 * Distance from `p` to the curve of `h` over its own span (not the whole
 * circle or ellipse it is a piece of, and not its chord).
 * @internal
 */
export function distanceToEdgeCurve(mesh: HalfEdgeMesh, h: HalfEdge, p: Vector3): number {
    if (!h.twin) return Infinity;
    const c = h.curve;
    if (c.type === 'line') {
        const closest = closestPointOnLine(new Line3(h.twin.vertex.position, h.vertex.position), p, true, new Vector3());
        return closest.distanceTo(p);
    }
    if (c.type === 'arc') return nearestPointOnArc(c, p).distance;
    if (c.type === 'ellipse') return nearestPointOnEllipse(c, p).distance;
    const near = nearestOnHalfEdgeCurve(h, p, mesh);
    if (near) return near.distance;
    // The freeform evaluator has not loaded: the drawn polyline.
    const pts = edgeDrawPolyline(h, mesh);
    let best = Infinity;
    const seg = new Line3();
    const q = new Vector3();
    for (let i = 1; i < pts.length; i++) {
        closestPointOnLine(seg.set(pts[i - 1], pts[i]), p, true, q);
        best = Math.min(best, q.distanceTo(p));
    }
    return best;
}

/**
 * The half-edge leaving `m` that continues `h` (which arrives at `m`):
 * the one other edge at a vertex a split made. `null` when `m` carries
 * anything else.
 */
function continuation(mesh: HalfEdgeMesh, h: HalfEdge, m: Vertex): HalfEdge | null {
    let ring: HalfEdge[];
    try {
        ring = collectVertexRing(m, mesh.loopWalkBound(), 'edgePieceHolding');
    } catch {
        return null;
    }
    if (ring.length !== 2 || !ring.includes(h.twin!)) return null;
    return ring[0] === h.twin ? ring[1] : ring[0];
}

/**
 * The piece of `edge` that holds `p`, after this gesture has split `edge`
 * at each vertex in `madeBySplit` (see the module header). `edge` itself
 * when nothing in `madeBySplit` is on it.
 * @internal
 */
export function edgePieceHolding(
    mesh: HalfEdgeMesh,
    edge: HalfEdge,
    p: Vector3,
    madeBySplit: ReadonlySet<Vertex>,
): HalfEdge {
    if (madeBySplit.size === 0 || !edge.twin) return edge;
    const pieces: HalfEdge[] = [edge];
    // Forward from `edge`'s end, and back from its origin (along its twin).
    for (const start of [edge, edge.twin]) {
        let cur = start;
        for (let guard = 0; guard <= madeBySplit.size && madeBySplit.has(cur.vertex); guard++) {
            const next = continuation(mesh, cur, cur.vertex);
            if (!next || next === start || pieces.includes(next) || pieces.includes(next.twin!)) break;
            pieces.push(next);
            cur = next;
        }
    }
    if (pieces.length === 1) return edge;
    let best = edge;
    let bestD = Infinity;
    for (const h of pieces) {
        const d = distanceToEdgeCurve(mesh, h, p);
        if (d < bestD) { bestD = d; best = h; }
    }
    return best;
}
