/**
 * ADR-026 4c-0 — the walking sense a whole-conic self-loop half-edge is
 * forced to by a hole: one inner loop of its face, or one written into
 * its face's outer loop.
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { ellipseNormal } from '../math/EllipseMath';

/**
 * The sense a self-loop arc half-edge is FORCED to by a hole: `false`
 * when it is itself a hole (an inner loop, or {@link pinchedLoopSense}'s
 * hole touching the outline), `true` when its twin is, and `null` when
 * neither is.
 * @internal
 */
export function holeAnchoredSense(he: HalfEdge): boolean | null {
    if (isInnerLoopMember(he)) return false;
    if (he.twin && isInnerLoopMember(he.twin)) return true;
    const own = pinchedLoopSense(he);
    if (own !== null) return own;
    const twin = he.twin ? pinchedLoopSense(he.twin) : null;
    return twin === null ? null : !twin;
}

/**
 * True iff `he` lies on one of its face's INNER loops (ADR-006 holes).
 * Bounded walk per loop; a face normally carries only a handful of holes.
 */
function isInnerLoopMember(he: HalfEdge): boolean {
    const face = he.face;
    if (!face || face.innerLoops.length === 0) return false;
    for (const start of face.innerLoops) {
        let h: HalfEdge | null = start;
        let steps = 0;
        do {
            if (h === he) return true;
            h = h.next;
        } while (h && h !== start && ++steps < 4096);
    }
    return false;
}

/** How far round a face loop {@link pinchedLoopSense} walks. */
const PINCH_LOOP_STEPS = 4096;

/**
 * A whole conic that a flat face's outer loop runs between its other edges,
 * through the one vertex it shares with them: a hole touching the outline
 * there (as Onshape writes one, ABC 00060671, rather than an inner loop,
 * which would pinch the face at that vertex), walked against the rest of
 * the loop's winding; or a lobe outside it, walked with it. Which, by
 * whether the conic's center lies inside the polygon of the rest of the
 * loop's vertices. Returns whether `he` walks its curve forward, `null`
 * when it is not such a conic or the rest of the loop has no area. (On a
 * curved face a whole conic beside other edges is a band's rail, with its
 * other rim across the band: `EdgeTessellation`'s wall propagation.)
 */
function pinchedLoopSense(he: HalfEdge): boolean | null {
    const face = he.face, c = he.curve;
    if (!face || face.surface.kind !== 'planar' || !he.twin || he.twin.vertex !== he.vertex || (c.type !== 'arc' && c.type !== 'ellipse')) return null;
    const n = c.type === 'arc' ? c.normal : ellipseNormal(c);
    if (!n) return null;
    const rest: Vector3[] = [];
    let onOuter = false, h: HalfEdge | null = face.outerLoop, steps = 0;
    do {
        if (!h) return null;
        if (h === he) onOuter = true;
        else if (!(h.twin?.vertex === h.vertex)) rest.push(h.vertex.position);
        h = h.next;
    } while (h !== face.outerLoop && ++steps < PINCH_LOOP_STEPS);
    if (!onOuter || rest.length < 3) return null;
    // The rest's winding (Newell) and the conic's center against it, in its plane.
    const w = new Vector3();
    for (let i = 0; i < rest.length; i++) {
        const p = rest[i], q = rest[(i + 1) % rest.length];
        w.x += (p.y - q.y) * (p.z + q.z);
        w.y += (p.z - q.z) * (p.x + q.x);
        w.z += (p.x - q.x) * (p.y + q.y);
    }
    if (!(w.lengthSq() > 0)) return null;
    w.normalize();
    const e1 = new Vector3().crossVectors(w, Math.abs(w.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)).normalize();
    const e2 = new Vector3().crossVectors(w, e1);
    const cx = c.center.dot(e1), cy = c.center.dot(e2);
    let inside = false;
    for (let i = 0, j = rest.length - 1; i < rest.length; j = i++) {
        const xi = rest[i].dot(e1), yi = rest[i].dot(e2), xj = rest[j].dot(e1), yj = rest[j].dot(e2);
        if ((yi > cy) !== (yj > cy) && cx < ((xj - xi) * (cy - yi)) / (yj - yi) + xi) inside = !inside;
    }
    const sweep = Math.sign(c.sweepAngle) || 1;
    const turnsWithRest = sweep * n.dot(w) > 0;
    return inside ? !turnsWithRest : turnsWithRest;
}
