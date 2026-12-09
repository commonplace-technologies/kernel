/**
 * ADR-026 §G — a cut vertex on the straight ruling two walls share.
 *
 * Two ruled walls that continue one smooth wall (the faces of a curved
 * prism built from a run of Bezier segments, a band split at a ruling)
 * meet along a whole straight ruling, TANGENTLY. A third surface crossing
 * that ruling puts a cut vertex on all three, but the two walls do not
 * cross each other there, so solving it as the meeting of three surfaces
 * has no isolated root (it reads as near-tangent or as no solution; the
 * same trouble as two patches of one wall, `PatchSideSnap`). The line
 * they share is known exactly, though: it is a side ruling of one wall
 * that lies on the other. So the vertex is solved ON that line, on the
 * remaining surfaces and planes — one equation in one parameter.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { type RailPairValue, projectToRailPair, railPairPoint, railPairScale } from '../math/RailPairSurface';
import { TRIMMED_RAIL_ON_SURFACE_REL } from '../half-edge/TrimmedRail';

/** Points of a side ruling tested against the other wall. */
const LINE_SAMPLES = 6;
/** Golden-section steps: the bracket shrinks by 0.618 each, far below rounding. */
const REFINE_STEPS = 120;

interface Plane { normal: Vector3; point: Vector3 }

/** A side ruling of one of `surfaces` that lies on another and passes within `reach` of `p`, and the surfaces left. */
function sharedRuling(
    surfaces: readonly RailPairValue[],
    p: Vector3,
    reach: number,
): { a: Vector3; b: Vector3; rest: RailPairValue[] } | null {
    for (let i = 0; i < surfaces.length; i++) {
        for (const u of [0, 1]) {
            const a = railPairPoint(surfaces[i], u, 0), b = railPairPoint(surfaces[i], u, 1);
            const d = new Vector3().subVectors(b, a);
            const len2 = d.lengthSq();
            if (!(len2 > 0)) continue;
            const t = new Vector3().subVectors(p, a).dot(d) / len2;
            if (a.clone().addScaledVector(d, t).distanceTo(p) > reach) continue;
            for (let j = 0; j < surfaces.length; j++) {
                if (j === i) continue;
                const tol = TRIMMED_RAIL_ON_SURFACE_REL * railPairScale(surfaces[j]);
                let on = true;
                for (let k = 0; k <= LINE_SAMPLES && on; k++) {
                    on = projectToRailPair(surfaces[j], a.clone().lerp(b, k / LINE_SAMPLES)).dist <= tol;
                }
                if (on) return { a, b, rest: surfaces.filter((_, k) => k !== i && k !== j) };
            }
        }
    }
    return null;
}

/**
 * The point near `p`, within `reach`, on a straight ruling two of
 * `surfaces` share, that lies on every other surface and plane (within
 * `residualTol`); `null` when no two share a ruling there, or the rest do
 * not meet it.
 * @internal
 */
export function solveOnSharedRuling(
    p: Vector3,
    surfaces: readonly RailPairValue[],
    planes: readonly Plane[],
    residualTol: number,
    reach: number,
): Vector3 | null {
    const line = sharedRuling(surfaces, p, reach);
    if (!line || line.rest.length + planes.length === 0) return null;
    const d = new Vector3().subVectors(line.b, line.a);
    const len = d.length();
    const at = (t: number) => line.a.clone().addScaledVector(d, t);
    const t0 = new Vector3().subVectors(p, line.a).dot(d) / (len * len);
    const miss = (q: Vector3) => {
        let m = 0;
        for (const s of line.rest) m = Math.max(m, projectToRailPair(s, q).dist);
        for (const pl of planes) m = Math.max(m, Math.abs(pl.normal.dot(new Vector3().subVectors(q, pl.point))));
        return m;
    };
    let t: number;
    const pl = planes[0];
    const along = pl ? pl.normal.dot(d) : 0;
    if (pl && Math.abs(along) > 0) {
        t = pl.normal.dot(new Vector3().subVectors(pl.point, line.a)) / along;
    } else {
        // The crossing is where the distance to the rest is least.
        let lo = t0 - reach / len, hi = t0 + reach / len;
        const phi = (Math.sqrt(5) - 1) / 2;
        for (let s = 0; s < REFINE_STEPS; s++) {
            const c = hi - phi * (hi - lo), e = lo + phi * (hi - lo);
            if (miss(at(c)) < miss(at(e))) hi = e; else lo = c;
        }
        t = (lo + hi) / 2;
    }
    const q = at(t);
    if (q.distanceTo(p) > reach || miss(q) > residualTol) return null;
    return q;
}
