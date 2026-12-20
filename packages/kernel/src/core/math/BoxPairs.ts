/**
 * The broad phase of a two-set pair search: which
 * boxes of `b` overlap each box of `a`, padded by `pad`, without testing
 * every pair. Sweep on the axis the boxes spread along most: `b` sorted by
 * its low end there, each `a` box reads only the `b` boxes whose low end
 * lies in `[a.lo − pad − longest, a.hi + pad]`, where `longest` is the
 * longest `b` box on that axis among the ordinary ones. A `b` box much
 * longer than the rest (a ground slab under many small parts) would widen
 * that window for everyone, so it is set aside and tested against every
 * `a` box.
 *
 * The answer is exactly the pairs the all-pairs box test keeps, each
 * `a` box's list in `b`'s own order, so a caller that walks the pairs in
 * order walks them as the all-pairs loop did.
 */
import type { Box3 } from './CurveSurfaceSolve';

/** A box as its low and high corners, read only. */
type BoxLike = { readonly lo: readonly number[]; readonly hi: readonly number[] };

/**
 * Do two boxes overlap, each grown by `pad`?
 * @internal
 */
export function boxesOverlap(a: BoxLike, b: BoxLike, pad: number): boolean {
    for (let k = 0; k < 3; k++) {
        if (a.lo[k] > b.hi[k] + pad || b.lo[k] > a.hi[k] + pad) return false;
    }
    return true;
}

/** Above this many times the upper-quartile length a `b` box is tested against every `a` box. */
const LONG_BOX_FACTOR = 8;
/** Below this many pairs the plain loop is as fast. */
const SWEEP_MIN_PAIRS = 64;

/**
 * For each box of `a`, the indices (ascending) of the boxes of `b` that
 * overlap it within `pad`.
 * @internal
 */
export function overlappingBoxPairs(a: readonly Box3[], b: readonly Box3[], pad: number): number[][] {
    const finite = (x: Box3) => x.lo.every(Number.isFinite) && x.hi.every(Number.isFinite);
    if (a.length * b.length < SWEEP_MIN_PAIRS || !a.every(finite) || !b.every(finite)) {
        return a.map((x) => b.flatMap((y, j) => (boxesOverlap(x, y, pad) ? [j] : [])));
    }
    const axis = spreadAxis(a, b);
    const len = b.map((y) => y.hi[axis] - y.lo[axis]);
    // The upper quartile: flat faces square to the axis have no length on it.
    const typical = [...len].sort((p, q) => p - q)[Math.floor(0.75 * (len.length - 1))];
    const long: number[] = [];
    const ordinary: number[] = [];
    for (let j = 0; j < b.length; j++) (len[j] > LONG_BOX_FACTOR * typical ? long : ordinary).push(j);
    ordinary.sort((p, q) => b[p].lo[axis] - b[q].lo[axis] || p - q);
    const lows = ordinary.map((j) => b[j].lo[axis]);
    let longest = 0;
    for (const j of ordinary) longest = Math.max(longest, len[j]);
    return a.map((x) => {
        const out: number[] = [];
        const from = firstAtLeast(lows, x.lo[axis] - pad - longest);
        const to = firstAbove(lows, x.hi[axis] + pad);
        for (let k = from; k < to; k++) if (boxesOverlap(x, b[ordinary[k]], pad)) out.push(ordinary[k]);
        for (const j of long) if (boxesOverlap(x, b[j], pad)) out.push(j);
        return out.sort((p, q) => p - q);
    });
}

/** The axis along which all the boxes' centers spread the most. */
function spreadAxis(a: readonly Box3[], b: readonly Box3[]): 0 | 1 | 2 {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const x of [...a, ...b]) {
        for (let k = 0; k < 3; k++) {
            const c = 0.5 * (x.lo[k] + x.hi[k]);
            lo[k] = Math.min(lo[k], c);
            hi[k] = Math.max(hi[k], c);
        }
    }
    const s = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    return s[0] >= s[1] && s[0] >= s[2] ? 0 : s[1] >= s[2] ? 1 : 2;
}

/** The first index whose value is `>= x` (`xs` ascending). */
function firstAtLeast(xs: readonly number[], x: number): number {
    let lo = 0, hi = xs.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] < x) lo = m + 1; else hi = m; }
    return lo;
}

/** The first index whose value is `> x` (`xs` ascending). */
function firstAbove(xs: readonly number[], x: number): number {
    let lo = 0, hi = xs.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] <= x) lo = m + 1; else hi = m; }
    return lo;
}
