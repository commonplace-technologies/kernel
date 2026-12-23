/**
 * Where a run of chords along a re-fitted wall turns at a corner of two
 * straight edges, rather than bending along a curve the soup chorded.
 *
 * The re-fit (`TrimmedRailRefit.restoreCurves`) reads a run of chords
 * between two vertices that nothing else is attached to as one curve. A
 * plane through a ruling of a hyperbolic paraboloid meets it in that
 * ruling and a second straight line (the section is a degenerate conic):
 * the wall and the flat face across share two lines meeting at a corner,
 * which has nothing else attached. Read as one run, the corner became a
 * node of a single `surface-intersection` edge that turns sharply there,
 * and the face's triangulation cut across it (fuzz hunt bucket
 * d288001ffe, a push of a flat face by two micrometers rebuilt the solid).
 * A chord of a curve the soup followed leaves the wall by the sag at its
 * middle; a straight edge of the wall does not leave it at all. So a
 * vertex where two chords, each lying on the wall, meet at an angle ends
 * the run.
 * @internal
 */
import type { HalfEdge } from '../half-edge/HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { type RailPairValue, projectToRailPair } from '../math/RailPairSurface';

/** Whether the chord `h` lies on the wall `rails` within `tol`: its middle as well as its ends. */
function onWall(h: HalfEdge, rails: RailPairValue, tol: number): boolean {
    const mid = new Vector3().lerpVectors(h.twin!.vertex.position, h.vertex.position, 0.5);
    return projectToRailPair(rails, mid).dist <= tol;
}

/**
 * Whether the loop edges `a` and then `b` (meeting at `a.vertex`) are two
 * straight edges of the wall `rails` that turn there: each on the wall
 * within `tol`, and not along one line.
 * @internal
 */
export function turnsAtStraightCorner(a: HalfEdge, b: HalfEdge, rails: RailPairValue, tol: number): boolean {
    if (a.curve.type !== 'line' || b.curve.type !== 'line' || !a.twin || !b.twin) return false;
    const p = a.twin.vertex.position, q = a.vertex.position, r = b.vertex.position;
    const u = new Vector3().subVectors(q, p), v = new Vector3().subVectors(r, q);
    const lu = u.length(), lv = v.length();
    if (!(lu > tol) || !(lv > tol)) return false;
    // Along one line: the far end within `tol` of the line through the near chord.
    if (new Vector3().crossVectors(u, v).length() <= tol * lu) return false;
    return onWall(a, rails, tol) && onWall(b, rails, tol);
}
