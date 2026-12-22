/**
 * ADR-026 §4c.8 — the pieces of the straight drill that do not depend on
 * what is being drilled.
 *
 * The 4c-8 disc through-cut (`DevelopedDiscThroughCut`, lazy) and the
 * hosted opening on a curved host (hosted opening cutter, loaded
 * with the compositor) drill the same way: a straight prism
 * along `a = −N(c)`, refused when the wall turns more than 80° across the
 * profile (the graph condition), with its bottom past the farthest exit of
 * the wall it enters and short of the nearest re-entry. This leaf module
 * holds those three rules so both callers read one definition. It imports
 * nothing but `three` and the tolerance table, and both its callers are
 * lazy, so it stays off first paint (its own small chunk).
 *
 * @see ADR-026 §4c.8
 * @internal
 */
import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import * as libm from '../math/fdlibm';

/**
 * `cos 80°`: the graph-condition bound on how far the wall's normal may
 * turn, from the drill axis's, across the profile. Past it the wall is no
 * longer a graph over the plane ⟂ the axis, and a straight drill would
 * chord it.
 * @internal
 */
export const GRAPH_CONDITION_COS = libm.cos((80 * Math.PI) / 180);

/**
 * The turn (degrees) the graph condition reports for a worst dot product
 * `N(Pᵢ)·N(c)`.
 * @internal
 */
export function graphConditionTurnDegrees(worstDot: number): number {
    return (libm.acos(Math.max(-1, Math.min(1, worstDot))) * 180) / Math.PI;
}

/**
 * One crossing of a line with a triangle soup: its parameter and the
 * triangle's index (the triangle's first `triVerts` slot / 3).
 * @internal
 */
export interface SoupHit {
    t: number;
    tri: number;
}

/**
 * Every crossing of the line `o + t·d` (t ≥ 0) with a triangle soup,
 * sorted, with coincident crossings (a line through a shared edge or
 * vertex meets two triangles at one point) merged: within `merge` of each
 * other, the first is kept.
 * @internal
 */
export function soupHits(
    pos: ArrayLike<number>, tris: ArrayLike<number>, o: Vector3, d: Vector3, merge: number,
): SoupHit[] {
    // Barycentric slack (dimensionless) and the parallel-ray cut-off.
    const bary = TOLERANCES.zeroVectorLength;
    const parallel = TOLERANCES.zeroVectorLength * TOLERANCES.zeroVectorLength;
    const hits: SoupHit[] = [];
    const ex = new Vector3(), ey = new Vector3(), p = new Vector3(), s = new Vector3(), q = new Vector3();
    const a = new Vector3();
    for (let k = 0; k < tris.length; k += 3) {
        const i0 = tris[k] * 3, i1 = tris[k + 1] * 3, i2 = tris[k + 2] * 3;
        a.set(pos[i0], pos[i0 + 1], pos[i0 + 2]);
        ex.set(pos[i1] - a.x, pos[i1 + 1] - a.y, pos[i1 + 2] - a.z);
        ey.set(pos[i2] - a.x, pos[i2 + 1] - a.y, pos[i2 + 2] - a.z);
        p.crossVectors(d, ey);
        const det = ex.dot(p);
        if (Math.abs(det) < parallel) continue;
        const inv = 1 / det;
        s.subVectors(o, a);
        const bu = s.dot(p) * inv;
        if (bu < -bary || bu > 1 + bary) continue;
        q.crossVectors(s, ex);
        const bv = d.dot(q) * inv;
        if (bv < -bary || bu + bv > 1 + bary) continue;
        const t = ey.dot(q) * inv;
        if (t >= 0) hits.push({ t, tri: k / 3 });
    }
    hits.sort((x, y) => x.t - y.t);
    const out: SoupHit[] = [];
    for (const h of hits) if (out.length === 0 || h.t - out[out.length - 1].t > merge) out.push(h);
    return out;
}

/**
 * {@link soupHits}, parameters only.
 * @internal
 */
export function soupCrossings(
    pos: ArrayLike<number>, tris: ArrayLike<number>, o: Vector3, d: Vector3, merge: number,
): number[] {
    return soupHits(pos, tris, o, d, merge).map((h) => h.t);
}

/**
 * The unit normal of soup triangle `tri`, by its winding (a composer soup
 * is wound outward), or `null` for a degenerate triangle.
 * @internal
 */
export function soupTriangleNormal(pos: ArrayLike<number>, tris: ArrayLike<number>, tri: number): Vector3 | null {
    const i0 = tris[3 * tri] * 3, i1 = tris[3 * tri + 1] * 3, i2 = tris[3 * tri + 2] * 3;
    const e1 = new Vector3(pos[i1] - pos[i0], pos[i1 + 1] - pos[i0 + 1], pos[i1 + 2] - pos[i0 + 2]);
    const e2 = new Vector3(pos[i2] - pos[i0], pos[i2 + 1] - pos[i0 + 1], pos[i2 + 2] - pos[i0 + 2]);
    const n = e1.cross(e2);
    const len = n.length();
    return len > 0 ? n.divideScalar(len) : null;
}

/**
 * The depth of the drill's bottom: past `exitMax` (the farthest exit over
 * the drill's lines) and short of `reentryMin` (the nearest re-entry;
 * `Infinity` when none) — `margin` past the exit, or halfway to the
 * re-entry when that is closer. `null` when no bottom exists (an exit at
 * or past a re-entry: the wall behind is too close to drill through
 * cleanly).
 * @internal
 */
export function drillBottom(exitMax: number, reentryMin: number, margin: number): number | null {
    if (!(exitMax < reentryMin)) return null;
    return exitMax + Math.min(margin, 0.5 * (reentryMin - exitMax));
}
