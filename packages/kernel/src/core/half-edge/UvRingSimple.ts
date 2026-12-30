/**
 * Whether a closed `(u, v)` ring is simple: no two of its sides cross at a
 * point inside both. Every pair of sides that do not share a corner is
 * tested, O(n²) in the ring's length; the trimmed-rail check runs it on
 * every loop of every face it validates. Moved out of `TrimmedRail.ts`
 * unchanged, with the orientation test a module function: as a closure
 * in {@link properCross} it was made anew for every pair.
 * @module
 */
import type { UvPoint } from '../math/RuledStripTrim';
import { FLOAT64_EPSILON } from '../math/tolerances/basis';

/** Twice the signed area of `p q r`. */
function orientUv(p: UvPoint, q: UvPoint, r: UvPoint): number {
    return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
}

/** Do segments `ab` and `cd` cross at an interior point of both? */
function properCross(a: UvPoint, b: UvPoint, c: UvPoint, d: UvPoint): boolean {
    const d1 = orientUv(a, b, c), d2 = orientUv(a, b, d), d3 = orientUv(c, d, a), d4 = orientUv(c, d, b);
    const e = 64 * FLOAT64_EPSILON;
    return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e));
}

/**
 * Whether the closed ring `ring` is simple (see the module comment). A
 * crossing of sides `i` and `j` (`i < j`) that `allowed` answers for does
 * not count (a tangent cusp's chords: `TrimmedRailCusp`).
 * @internal
 */
export function ringIsSimple(ring: readonly UvPoint[], allowed?: (i: number, j: number) => boolean): boolean {
    const n = ring.length;
    for (let i = 0; i < n; i++) {
        for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue;
            if (properCross(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n]) && !allowed?.(i, j)) return false;
        }
    }
    return true;
}
