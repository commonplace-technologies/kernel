/**
 * The parameter where a continuous function changes sign, to rounding,
 * from a bracket whose ends' signs differ, by the ITP method (Oliveira and
 * Takahashi, "An Enhancement of the Bisection Method Average Performance
 * Preserving Minmax Optimality", ACM TOMS 47(1), 2020): each step reads
 * the false-position point, moved toward the bracket's middle by a
 * truncation that shrinks with the bracket (so a root at the
 * interpolation point is straddled, not approached from one side), and
 * projected into the range that keeps the worst case within a step of
 * bisection's. Near a simple root it converges superlinearly: a root read
 * to rounding takes about ten evaluations instead of the some fifty
 * bisection takes.
 *
 * Used where every evaluation is a solve of its own (a point of an
 * intersection curve, a projection onto a patch): the trim region's
 * crossings of a row (`FaceTrimRegion`), the face–face clip's track cuts
 * (`FaceFaceIntersection`).
 *
 * At rounding the bracket is two adjacent parameters with the class
 * (`f ≥ 0`) changing between them, as bisection's is; where `f` is noise
 * (a query point on the curve itself, to rounding) it may be a different
 * such pair than bisection's, as any root finder's may.
 * @internal
 */
import { FLOAT64_EPSILON } from './tolerances/basis';
import * as libm from './fdlibm';

/**
 * A bracket of a sign change, with what was read at its ends.
 * @internal
 */
export interface SignChangeBracket<P> {
    lo: number;
    hi: number;
    /** What the function read at each end (handed back, for the caller's own use). */
    pLo: P;
    pHi: P;
}

/**
 * Narrow `[lo, hi]` (`f(pLo)` and `f(pHi)` on opposite sides of zero, by
 * the class `f ≥ 0`) to rounding, or until `enough` holds of the
 * bracket's end points (checked after each read). `at` reads the point
 * at a parameter, `f` its signed value. The parameters read do not depend
 * on `enough`: it only stops the reading sooner, so a bracket narrowed
 * to rounding is the same with or without it.
 * @internal
 */
export function narrowSignChange<P>(
    at: (s: number) => P, f: (p: P) => number, b: SignChangeBracket<P>,
    enough?: (pLo: P, pHi: P) => boolean,
): SignChangeBracket<P> {
    let { lo, hi, pLo, pHi } = b;
    let fLo = f(pLo), fHi = f(pHi);
    const loClass = fLo >= 0;
    const read = (m: number): void => {
        const pm = at(m);
        const fm = f(pm);
        if ((fm >= 0) === loClass) { lo = m; pLo = pm; fLo = fm; } else { hi = m; pHi = pm; fHi = fm; }
        if (enough?.(pLo, pHi)) stop = true;
    };
    // Set once `enough` holds of the bracket's ends: the caller needs no narrower.
    let stop = false;
    // ITP to a few units in the last place of the bracket's ends …
    const w0 = hi - lo;
    const eps = 4 * FLOAT64_EPSILON * Math.max(Math.abs(lo), Math.abs(hi), Number.MIN_VALUE);
    if (w0 > 2 * eps) {
        const k1 = 0.2 / w0;
        const nMax = Math.ceil(libm.log2(w0 / (2 * eps))) + 1;
        for (let j = 0; j < nMax && hi - lo > 2 * eps && !stop; j++) {
            const w = hi - lo;
            const mid = lo + w / 2;
            const r = eps * 2 ** (nMax - j) - w / 2;
            const delta = k1 * w * w;
            const xf = Number.isFinite(fLo) && Number.isFinite(fHi) && fLo !== fHi ? (fHi * lo - fLo * hi) / (fHi - fLo) : mid;
            const sigma = Math.sign(mid - xf);
            const xt = delta <= Math.abs(mid - xf) ? xf + sigma * delta : mid;
            let m = Math.abs(xt - mid) <= r ? xt : mid - sigma * r;
            if (!(m > lo && m < hi)) m = mid;
            if (m <= lo || m >= hi) break;
            read(m);
        }
    }
    // … then bisection to adjacent parameters.
    for (let k = 0; k < 64 && !stop; k++) {
        const m = lo + (hi - lo) / 2;
        if (m <= lo || m >= hi) break;
        read(m);
    }
    return { lo, hi, pLo, pHi };
}
