/**
 * The split of a curve's stretch `[s0, s1]` into the pieces inside and
 * outside a trimmed face: at known cuts, or where a sampled inside test
 * changes, each change found by bisection. Moved out of
 * `CurveSurfaceIntersection` (the clip of a curve to a face, which reads
 * it with the plane section's and the face–face solve's clips) for its
 * size.
 * @module
 */

import { APPROXIMATION_REL } from './tolerances/basis';

/**
 * Cut `[s0, s1]` at `cuts` (plus sampled changes of `inside` when the cut
 * set is not exact), and classify each piece by its midpoint.
 *
 * `settled(i, n)`, when given, says that a change of `inside` between
 * samples `i − 1` and `i` of the `n`-interval sampling is not to be
 * bisected: the change is cut at sample `i` as it stands. A caller hands
 * it in where such a change is the inside test's rounding and the pieces
 * on either side of it come out as one (the plane section's clip, along
 * the face's own boundary: `PlaneFaceIntersection`'s `marchRecords`).
 * @internal
 */
export function splitStretch(
    s0: number, s1: number, cuts: number[] | null, insideOf: (s: number) => boolean,
    settled?: (i: number, n: number) => boolean,
): Array<{ s0: number; s1: number; inside: boolean }> {
    // Each finer resolution's bisections retrace the coarser one's, so
    // reads are kept by parameter (`insideOf` is a function of `s`).
    const seen = new Map<number, boolean>();
    const inside = (s: number): boolean => {
        let c = seen.get(s);
        if (c === undefined) { c = insideOf(s); seen.set(s, c); }
        return c;
    };
    let pts: number[];
    if (cuts) pts = cuts.filter((c) => c > s0 && c < s1);
    else {
        // Sampled at two agreeing resolutions, each change bisected.
        const run = (n: number) => {
            const out: number[] = [];
            let prev = inside(s0);
            for (let i = 1; i <= n; i++) {
                const s = s0 + ((s1 - s0) * i) / n;
                const c = inside(s);
                if (c !== prev) {
                    let lo = s0 + ((s1 - s0) * (i - 1)) / n, hi = s;
                    // Not bisected: the caller reads this change as rounding.
                    if (settled?.(i, n)) { out.push(hi); prev = c; continue; }
                    for (let k = 0; k < 60; k++) {
                        const mid = (lo + hi) / 2;
                        if (inside(mid) === prev) lo = mid; else hi = mid;
                    }
                    out.push(hi);
                }
                prev = c;
            }
            return out;
        };
        let n = 32;
        pts = run(n);
        for (let k = 0; k < 3; k++) {
            n *= 2;
            const next = run(n);
            const same = next.length === pts.length;
            pts = next;
            if (same) break;
        }
    }
    // A piece is classified by its midpoint, unless the points a quarter
    // of the way in from each end agree with each other and not with it:
    // then the midpoint is where the curve only touches the boundary (a
    // tangency whose two crossings lie closer than any cut or sample can
    // part, OCCT boptuc_simple X8: a box's side tangent to a cylinder to
    // 1e-13, the touch halfway between two crossings of the section).
    const classify = (a: number, b: number): boolean => {
        const mid = inside((a + b) / 2);
        const q1 = inside(a + (b - a) / 4);
        return q1 !== mid && inside(a + (3 * (b - a)) / 4) === q1 ? q1 : mid;
    };
    const ends = [s0, ...pts.sort((x, y) => x - y), s1];
    const out: Array<{ s0: number; s1: number; inside: boolean }> = [];
    for (let i = 0; i + 1 < ends.length; i++) {
        if (!(ends[i + 1] > ends[i])) continue;
        const inn = classify(ends[i], ends[i + 1]);
        const last = out[out.length - 1];
        if (last && last.inside === inn) last.s1 = ends[i + 1];
        else out.push({ s0: ends[i], s1: ends[i + 1], inside: inn });
    }
    return out;
}

/** How near a known cut the inside test is read, as a part of the stretch: what a curve is approximated to, far under any sampling's step. */
const BESIDE_CUT = APPROXIMATION_REL;
/** The sampling whose points the reads beside a cut are compared with (`splitStretch`'s first two, which it always reads). */
const SAMPLED_STEPS = 64;

/**
 * The changes of `inside` between a known cut and the sample points on
 * either side of it, which the sampling steps over where the curve goes in
 * at the cut and out again before the next sample: a circle across the
 * corner of a face between a straight edge and a freeform one, 1/90 of it
 * inside (ABC 00067825). Each is found by bisection.
 * @internal
 */
export function changesBesideCuts(cuts: readonly number[], insideOf: (s: number) => boolean): number[] {
    const out: number[] = [];
    for (const c of cuts) {
        for (const way of [-1, 1]) {
            let near = c + way * BESIDE_CUT;
            let far = (way < 0 ? Math.ceil(c * SAMPLED_STEPS) - 1 : Math.floor(c * SAMPLED_STEPS) + 1) / SAMPLED_STEPS;
            if (!(near > 0 && near < 1) || way * (far - near) <= 0) continue;
            const at = insideOf(near);
            if (insideOf(far) === at) continue;
            for (let mid = (near + far) / 2; mid !== near && mid !== far; mid = (near + far) / 2) {
                if (insideOf(mid) === at) near = mid; else far = mid;
            }
            out.push(far);
        }
    }
    return out;
}
