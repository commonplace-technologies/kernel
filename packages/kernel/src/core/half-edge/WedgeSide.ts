/**
 * Whether a direction leaving a vertex lies inside the wedge between two of
 * its edges, about a face normal. Split out of FaceRegion's `wireLiesInWedge`
 * (ADR-109) for the tie case: a wire leaving along a side of the wedge.
 */
import { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { TOLERANCES } from '../math/KernelTolerances';
import * as libm from '../math/fdlibm';

/** The angle, counter-clockwise about `n` in [0, 2π), from direction `from` to `to`. */
function ccwAngleAbout(from: Vector3, to: Vector3, n: Vector3): number {
    const u = from.clone().addScaledVector(n, -from.dot(n));
    if (u.lengthSq() === 0) return 0;
    u.normalize();
    const w = new Vector3().crossVectors(n, u);
    const a = libm.atan2(to.dot(w), to.dot(u));
    return a < 0 ? a + 2 * Math.PI : a;
}

/**
 * Whether the wire `w`, leaving along `tw`, lies inside the wedge counter-clockwise
 * about `n` from side `s` (leaving along `a`) to side `p` (along `b`); `p === s`
 * is a whole turn.
 * @internal
 */
export function wireInWedge(w: HalfEdge, s: HalfEdge, p: HalfEdge, a: Vector3, b: Vector3, tw: Vector3, n: Vector3): boolean {
    const span = p === s ? 2 * Math.PI : ccwAngleAbout(a, b, n);
    const ang = ccwAngleAbout(a, tw, n);
    const eps = TOLERANCES.sinThetaDegeneracy;
    if (ang > eps && ang < span - eps) return true;
    // Leaving along a side of the wedge: a straight wire leaving along a round
    // (NIST CTC 01: a pocket's wall meets a slot's inner side where a
    // round starts, the round tangent to that side) is inside when the
    // side bends away from it. Read at a short distance, by secants; two
    // straight edges tied are one line (outside).
    const tiedS = ang <= eps || ang >= 2 * Math.PI - eps;
    const side = tiedS ? s : ang >= span - eps ? p : null;
    return side !== null && bendsIntoWedge(w, side, n, tiedS);
}

/**
 * Whether the wire `w`, leaving along the wedge's side `side` (its first side
 * counter-clockwise about `n` when `first`, else its last), bends into the
 * wedge: read at a short distance, by secants. Two straight edges tied are
 * one line (outside).
 * @internal
 */
export function bendsIntoWedge(w: HalfEdge, side: HalfEdge, n: Vector3, first: boolean): boolean {
    const eps = TOLERANCES.sinThetaDegeneracy;
    if (side.curve.type === 'line' && w.curve.type === 'line') return false;
    const sw = secantLeaving(w), ss = secantLeaving(side);
    if (!sw || !ss) return false;
    const bent = ccwAngleAbout(ss, sw, n);
    return first ? bent > eps && bent < Math.PI : bent > Math.PI && bent < 2 * Math.PI - eps;
}

/** Where the outgoing `h` heads a short way along: the secant to its point at {@link SECANT_PARAM}. */
const SECANT_PARAM = 1 / 16;
function secantLeaving(h: HalfEdge): Vector3 | null {
    const from = h.twin?.vertex.position;
    if (!from) return null;
    let q: Vector3;
    try {
        q = h.curve.type === 'line' ? h.vertex.position : sampleHalfEdgeAtParameters(h, [SECANT_PARAM])[0];
    } catch {
        return null;
    }
    const d = q.clone().sub(from);
    return d.lengthSq() > 0 ? d.normalize() : null;
}
