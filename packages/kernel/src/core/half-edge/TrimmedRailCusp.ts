/**
 * The tangent cusps of a trimmed-rail face's loop: corners where the edge
 * arriving and the edge leaving meet at a zero angle, the leaving edge
 * going back along the one that arrived (a cone's rim and the curve where
 * a cylinder tangent to the rim cuts the cone, both ending at the point of
 * contact). Near such a corner the two edges are closer than any chord's
 * sag, so whether the loop's `(u, v)` ring crosses itself there depends on
 * where each edge happened to be sampled, which a rigid motion changes:
 * the same face read valid in one frame and self-intersecting in another.
 * As for a trimmed patch (`TrimmedPatchCusp`), the simplicity of the ring
 * at such a corner is read off the edges themselves.
 *
 * A corner counts as a tangent cusp only when the edges show it, read in
 * space so every frame reads it alike:
 *
 * - **Tangent within tolerance.** Where the two edges stand
 *   {@link TANGENT_READ_BANDS} bands apart, the angle between their
 *   chords from the corner is read at that distance and at half of it,
 *   and extrapolated to the corner (Richardson extrapolation: the angle
 *   between tangent curves falls in step with the distance). What is left
 *   must be within what the band lets a distance that short resolve. A
 *   corner that is sharp but narrow (an angle that stays put as the
 *   distance halves) is not a cusp, however small it is.
 * - **On one side.** The leaving edge keeps to one side of the arriving
 *   one at every distance read, from a quarter of the shorter edge's reach
 *   down to where they are within the band: crossing, it is a fold.
 *
 * A crossing is let through only between ring segments of the two edges
 * that lie within that reach of the corner.
 * @module
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdge, Vertex } from './HalfEdgeMesh';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { TOLERANCES } from '../math/KernelTolerances';
import * as libm from '../math/fdlibm';

/** Where the tangency is read: the edges this many bands apart. */
const TANGENT_READ_BANDS = 64;
/** How far off zero the extrapolated angle may be, in bands over the distance it was read at. */
const TANGENT_SLACK_BANDS = 4;
/** Distances read, each half the last. */
const HALVINGS = 64;
/** Bisection steps for the point of an edge at a given distance from the corner. */
const BISECT_STEPS = 52;

/**
 * The point of `he` (leaving the corner `from` at parameter 0) at distance `d` from it, `null` past its reach.
 * @internal
 */
export function pointAt(he: HalfEdge, from: Vector3, d: number): Vector3 | null {
    let lo = 0, hi = 1;
    if (!(sampleHalfEdgeAtParameters(he, [1])[0].distanceTo(from) >= d)) return null;
    for (let k = 0; k < BISECT_STEPS; k++) {
        const m = (lo + hi) / 2;
        if (sampleHalfEdgeAtParameters(he, [m])[0].distanceTo(from) < d) lo = m; else hi = m;
    }
    return sampleHalfEdgeAtParameters(he, [hi])[0];
}

function angle(a: Vector3, b: Vector3): number {
    return libm.atan2(a.clone().cross(b).length(), a.dot(b));
}

/**
 * The reach within which the corner at the end of `arriving` (where
 * `leaving` starts) is a tangent cusp, or 0 when it is not one.
 */
function cuspReach(arriving: HalfEdge, leaving: HalfEdge, band: number): number {
    const back = arriving.twin;
    if (!back || !(band > 0)) return 0;
    const w = arriving.vertex.position;
    const far = Math.min(back.vertex.position.distanceTo(w), leaving.vertex.position.distanceTo(w)) / 4;
    if (!(far > band)) return 0;
    let side: Vector3 | null = null, tangent = false;
    for (let k = 0, s = far; k < HALVINGS; k++, s /= 2) {
        const a = pointAt(back, w, s), l = pointAt(leaving, w, s);
        if (!a || !l) return 0;
        const apart = l.clone().sub(a), sep = apart.length();
        if (!tangent && sep <= TANGENT_READ_BANDS * band) {
            const a2 = pointAt(back, w, s / 2), l2 = pointAt(leaving, w, s / 2);
            if (!a2 || !l2) return 0;
            const at0 = 2 * angle(a2.clone().sub(w), l2.clone().sub(w)) - angle(a.clone().sub(w), l.clone().sub(w));
            if (!(at0 <= TANGENT_SLACK_BANDS * band / s + TOLERANCES.tangentParallelism)) return 0;
            tangent = true;
        }
        if (sep <= band) break;
        const t = a.clone().add(l).sub(w).sub(w).normalize();
        const across = apart.sub(t.multiplyScalar(t.dot(apart)));
        if (across.length() <= band) continue;
        if (side && !(across.dot(side) > 0)) return 0;
        side ??= across;
    }
    return tangent && side ? far : 0;
}

/**
 * The ring segment pairs a trimmed-rail loop's tangent cusps answer for:
 * one segment on each of the cusp's two half-edges, both within the
 * cusp's reach of its corner. `pts` are the loop's points (each edge's
 * from `starts[e]`), `src[k]` the point ring point `k` was read from,
 * and `band(v)` how far off a point may be at the vertex `v`. Read only
 * when a crossing is met, each corner once.
 * @internal
 */
export function railCuspPairs(
    loop: readonly HalfEdge[], pts: readonly Vector3[], starts: readonly number[], src: readonly number[],
    band: (v: Vertex) => number,
): (i: number, j: number) => boolean {
    const n = loop.length, m = src.length;
    const reach = new Map<number, number>();
    const edgeOf = (k: number) => { const at = src[k % m]; let e = 0; while (e + 1 < starts.length && starts[e + 1] <= at) e++; return e; };
    const within = (k: number, w: Vector3, r: number) => pts[src[k % m]].distanceTo(w) <= r && pts[src[(k + 1) % m]].distanceTo(w) <= r;
    return (i, j) => {
        const a = edgeOf(i), b = edgeOf(j);
        const e = b === (a + 1) % n ? a : a === (b + 1) % n ? b : -1;
        if (e < 0 || n < 2) return false;
        if (!reach.has(e)) reach.set(e, cuspReach(loop[e], loop[(e + 1) % n], band(loop[e].vertex)));
        const r = reach.get(e)!, w = loop[e].vertex.position;
        return r > 0 && within(i, w, r) && within(j, w, r);
    };
}

/**
 * A loop's dense boundary points (each edge's samples, shared corners
 * once), and where each edge starts in the list: the points
 * {@link railCuspPairs} reads. Moved from `TrimmedRail.ts` unchanged.
 * @internal
 */
export function loopPoints(
    loop: readonly HalfEdge[],
    samplesOf: (he: HalfEdge) => readonly Vector3[],
): { pts: Vector3[]; starts: number[] } {
    const pts: Vector3[] = [];
    const starts: number[] = [];
    for (const he of loop) {
        const s = samplesOf(he);
        starts.push(pts.length);
        for (let i = 0; i + 1 < s.length; i++) pts.push(s[i]);
    }
    return { pts, starts };
}
