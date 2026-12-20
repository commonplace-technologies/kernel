import { expansionSum, twoProduct, twoTwoDiff } from '../math/ExactArithmetic';
import { orient2d } from '../math/ExactPredicates';
import { allFinite, inExactRange, rangeScale, shoelaceSignExact, timesPowerOfTwo } from '../math/ExactRange';
import { UNIT_ROUNDOFF } from '../math/tolerances/basis';

/**
 * Robust 2D geometric predicates for the ADR-080 planar arrangement spike.
 *
 * `orient2d` is the kernel's one adaptive-precision orientation predicate
 * (`math/ExactPredicates.ts`, Shewchuk's), re-exported here; the signed
 * area's exact fallback uses the same expansion arithmetic
 * (`math/ExactArithmetic.ts`). The returned SIGN is exact for any finite
 * IEEE-754 double inputs (outside the range of `math/ExactRange.ts` it is
 * computed with integers); the magnitude is approximate.
 *
 * ADR-080 D2 discipline: no float epsilon participates in a topological
 * decision. All topology inside `Arrangement2D` (turn direction, cycle
 * orientation, point-in-region) routes through `orient2d` /
 * `signedAreaSign` on the WELDED (post-snap) coordinates, which are then
 * treated as exact rationals. Approximation is confined to input welding.
 *
 * References: Shewchuk, "Adaptive Precision Floating-Point Arithmetic and
 * Fast Robust Geometric Predicates", Discrete & Computational Geometry 18
 * (1997).
 * @internal
 */

export interface Pt {
    readonly x: number;
    readonly y: number;
}

export { orient2d };

// ---------------------------------------------------------------------------
// Exact-sign signed area (shoelace) for cycle-orientation classification.
// ---------------------------------------------------------------------------

/**
 * Sign of the doubled signed area (shoelace sum) of a closed polyline.
 *
 * Fast path: the float shoelace sum with a forward error bound over the
 * running magnitude. If the bound cannot certify the sign (near-degenerate
 * cycles: slits, slivers), falls back to an exact expansion sum of the
 * per-edge cross products — the same discipline as `orient2d`.
 *
 * Returns 1 (counter-clockwise / positive area), -1 (clockwise), or
 * 0 (exactly zero area — e.g. an out-and-back slit cycle).
 * @internal
 */
export function signedAreaSign(pts: readonly Pt[]): -1 | 0 | 1 {
    const n = pts.length;
    if (n < 3) return 0;
    if (!pts.every((p) => inExactRange(p.x) && inExactRange(p.y))) {
        const xs = pts.flatMap((p) => [p.x, p.y]);
        if (allFinite(xs)) {
            const k = rangeScale(xs);
            if (k === null) return shoelaceSignExact(pts);
            return signedAreaSign(pts.map((p) => ({ x: timesPowerOfTwo(p.x, k), y: timesPowerOfTwo(p.y, k) })));
        }
    }
    let sum = 0;
    let mag = 0;
    for (let i = 0; i < n; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % n];
        const cross = p.x * q.y - p.y * q.x;
        sum += cross;
        mag += Math.abs(p.x * q.y) + Math.abs(p.y * q.x);
    }
    // Forward bound: each term carries O(eps)·mag error; the summation adds
    // O(n·eps)·mag. 4(n+2) is a comfortably safe constant factor.
    const errbound = 4 * (n + 2) * UNIT_ROUNDOFF * mag;
    if (sum > errbound) return 1;
    if (sum < -errbound) return -1;

    // Exact fallback: expansion sum of exact per-edge cross products.
    let acc: number[] = [0];
    for (let i = 0; i < n; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % n];
        const [lErr, l] = twoProduct(p.x, q.y);
        const [rErr, r] = twoProduct(p.y, q.x);
        acc = expansionSum(acc, twoTwoDiff(l, lErr, r, rErr));
    }
    // Zero-eliminated, so the last component carries the sign (0 when empty).
    const msw = acc.length > 0 ? acc[acc.length - 1] : 0;
    return msw > 0 ? 1 : msw < 0 ? -1 : 0;
}

/**
 * Approximate (float) doubled signed area — for REPORTING only, never topology.
 *
 * @internal
 */
export function signedArea2(pts: readonly Pt[]): number {
    let sum = 0;
    const n = pts.length;
    for (let i = 0; i < n; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % n];
        sum += p.x * q.y - p.y * q.x;
    }
    return sum;
}
