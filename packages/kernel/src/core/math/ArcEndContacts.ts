/**
 * Where two arcs that cross meet at an end of one of them. The closed form
 * (`intersectArcArc`) keeps a circle-circle crossing only inside both
 * arcs' angular spans, to a fixed angle: an arc whose end was placed on
 * the other's circle to within the length band, but past that angle, is
 * read as missing it (ABC 00068911: a cutter wall's section of a flat face,
 * ending on the rim of a hole in it, met no edge there, so its end was
 * made a free vertex beside the rim's, and the bridge it closed never
 * divided the face).
 * @internal
 */
import { nearestPointOnArc, pointOnArc } from './ArcMath';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import type { CurveCrossing } from './CurveIntersection';

/**
 * `crossings` of `a1` with `a2`, with each end of either arc lying on the
 * other within `tol` added where no crossing already is (`tangent` read
 * by the caller's test), sorted on `a1`.
 * @internal
 */
export function withArcEndContacts(
    a1: ArcCurve, a2: ArcCurve, crossings: CurveCrossing[], tol: number, tangent: (tA: number, tB: number) => boolean,
): CurveCrossing[] {
    const out = [...crossings];
    for (const [x, y, first] of [[a1, a2, true], [a2, a1, false]] as const) {
        for (const t of [0, 1]) {
            const p = pointOnArc(x, t);
            if (out.some((c) => c.point.distanceTo(p) <= tol)) continue;
            const n = nearestPointOnArc(y, p);
            if (!(n.distance <= tol)) continue;
            const [tA, tB] = first ? [t, n.t] : [n.t, t];
            out.push({ point: p, tA, tB, tangent: tangent(tA, tB), gap: n.distance });
        }
    }
    return out.length === crossings.length ? crossings : out.sort((p, q) => p.tA - q.tA);
}
