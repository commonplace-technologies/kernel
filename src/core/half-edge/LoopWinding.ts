/**
 * Which way a loop of edges winds, read off its corners and the midpoints
 * of its conic edges: a conic's midpoint is the same whichever way the
 * loop walks it, so the reading needs no edge's direction (a self-loop's
 * is what it is asked to decide). `EdgeTessellation.wallPropagatedSense`
 * reads a flat annulus's whole-circle outer loop off a hole that has been
 * cut into arcs (ABC 00060961: a gear's disc cut by a box, its bore in
 * seven arcs).
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { pointOnArc } from '../math/ArcMath';
import { pointOnEllipse } from '../math/EllipseMath';

/**
 * The Newell vector of the loop from `start` (corners, each conic edge's
 * midpoint after its origin), or `null` when the loop holds a self-loop,
 * a curve other than a line or conic, no conic at all (a polygon hole is
 * no bore, and a mirrored one must stay reported), or does
 * not close within `cap` steps.
 * @internal
 */
export function loopWindingVector(start: HalfEdge, cap = 4096): Vector3 | null {
    const pts: Vector3[] = [];
    let h: HalfEdge | null = start, steps = 0, conics = 0;
    do {
        const from = h.prev?.vertex;
        if (!from || from === h.vertex) return null;
        pts.push(from.position);
        const c = h.curve;
        if (c.type === 'arc' || c.type === 'ellipse') {
            pts.push(c.type === 'arc' ? pointOnArc(c, 0.5) : pointOnEllipse(c, 0.5));
            conics++;
        } else if (c.type !== 'line') return null;
        h = h.next;
        if (++steps > cap) return null;
    } while (h && h !== start);
    if (h !== start || pts.length < 3 || conics === 0) return null;
    const n = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n.lengthSq() > 0 ? n : null;
}
