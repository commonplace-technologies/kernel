/**
 * Where the imprint puts a vertex it splits into an edge: on the edge's
 * own curve. A cut's end is found by a solve (a plane across a ruled wall,
 * a march to a loop) and stands off the edge it ends on by the solve's
 * accuracy, inside the imprint's band, so the edge is split there; but a
 * vertex split into an exact line, arc or ellipse at that point leaves the
 * edge not ending at its vertex, and the faces beside the edge, which
 * hold the curve, not holding the vertex. ABC 0007-00073076: a box's top
 * plane cut a ruled wall along a ruling whose end stood 8.6e-10 off the
 * arc rim (the arc's own band 2.8e-10, the wall's 8.9e-11), and the
 * imprinted host failed rules 21 and 4.
 *
 * The point is put on the curve, square to it. An edge with a tolerance
 * (an imported tolerant edge, ADR-126) holds what lies in its tube and is
 * split where the cut ends, as before; so is any other curve kind.
 *
 * @module
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { nearestPointOnArc } from '../math/ArcMath';
import { nearestPointOnEllipse } from '../math/EllipseMath';
import { edgeTolerance } from './TouchBand';

/**
 * `p` on the curve of exact edge `he` (a line, arc or ellipse); `p`
 * itself for a tolerant edge or another curve kind.
 * @internal
 */
export function splitPointOnEdgeCurve(he: HalfEdge, a: Vector3, b: Vector3, p: Vector3): Vector3 {
    if (edgeTolerance(he) > 0 || (he.twin && edgeTolerance(he.twin) > 0)) return p.clone();
    const c = he.curve;
    if (c.type === 'line') {
        const ab = b.clone().sub(a);
        const len = ab.lengthSq();
        if (!(len > 0)) return p.clone();
        const t = p.clone().sub(a).dot(ab) / len;
        return t > 0 && t < 1 ? ab.multiplyScalar(t).add(a) : p.clone();
    }
    if (c.type === 'arc') return nearestPointOnArc(c, p).point.clone();
    if (c.type === 'ellipse') return nearestPointOnEllipse(c, p).point.clone();
    return p.clone();
}
