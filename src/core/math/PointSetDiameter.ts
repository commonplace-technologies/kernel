/**
 * The diameter of a point set (the largest distance between two of its
 * points): the length every scale-relative band is multiplied by.
 *
 * Why the diameter. A band is `REL · L`, and two modules (or one module
 * before and after the model turns) that ask "is A on B?" must use the
 * same `L` or they give two answers. The diagonal of the axis-aligned
 * bounding box, which `scaleFor` and `railPairScale` used, depends on the
 * frame: a unit square has diagonal √2 axis-aligned and 2 turned 45°, and
 * a body in 3D grows by up to √3. The diameter depends only on distances
 * between the points, so it is the same in every frame (rigid motions
 * preserve it), and it is continuous in the points (a maximum of
 * continuous functions), so a tiny move never makes the band jump. It
 * equals the box diagonal on the corners of an axis-aligned box and on
 * any two points, so the calibration of every `*_REL` constant (chosen at
 * unit box diagonal) is unchanged there.
 *
 * How. Up to {@link ALL_PAIRS_LIMIT} points, every pair is measured
 * (brute force, at most 496 pairs). Past that, a lower bound `d0` comes
 * from the iterated farthest-point sweep (the double sweep: from the
 * centroid to its farthest point, then to that point's farthest, and on
 * while the distance grows), and an exact search over the pairs that can
 * still beat it. Both ends `p`, `q` of a diameter satisfy
 * `|p − c| ≥ D − |q − c| ≥ d0 − r`, with `c` the centroid and `r` the
 * largest distance from it, so only points that far from the centroid are
 * candidates, and a pair is measured only when the sum of their
 * distances from the centroid could still beat the best pair found
 * (branch and bound), in the points' own order, which is the same in
 * every frame. When {@link PAIR_BUDGET} pairs have not settled
 * it (a finely sampled sphere, where every point is at the same radius)
 * the best pair so far is returned: never above the diameter, never
 * below the sweep's `d0` (so never under half of it), and in practice the
 * diameter.
 * @module
 */

import { hypot2, hypot3 } from './hypot';
import { FLOAT64_EPSILON } from './tolerances/basis';

/** The relative slack on the pruning bounds, so that rounding never drops an end of the diameter. */
const SLACK = 64 * FLOAT64_EPSILON;

/**
 * At most this many points: every pair is measured.
 * @internal
 */
export const ALL_PAIRS_LIMIT = 32;

/**
 * At most this many candidate pairs are measured past
 * {@link ALL_PAIRS_LIMIT} points; when the bound has not ended the search
 * by then, the farthest pair found so far is the answer.
 * @internal
 */
export const PAIR_BUDGET = 4096;

/** How many more sweeps after the first two, at most. */
const EXTRA_SWEEPS = 4;

// Scratch coordinates, grown as needed and reused, so a call allocates
// nothing once warm. `busy` guards a nested call (an iterable that calls
// back in), which takes its own buffers.
let scratch = new Float64Array(3 * 64);
let busy = false;

/**
 * A point of a set to measure: 2D when `z` is left out.
 * @internal
 */
export interface DiameterPoint {
    /** The x coordinate. */
    readonly x: number;
    /** The y coordinate. */
    readonly y: number;
    /** The z coordinate. Left out for a point in the plane. */
    readonly z?: number;
}

/**
 * The diameter of `points`: the largest distance between two of them, 0
 * for none or one. In the plane (`hypot2`) when no point carries a `z`,
 * in space otherwise (a missing `z` then reads 0), as the box diagonal it
 * replaces did.
 * @internal
 */
export function pointSetDiameter(points: Iterable<DiameterPoint>): number {
    const own = busy;
    busy = true;
    try {
        let buf = own ? new Float64Array(3 * 64) : scratch;
        let n = 0;
        let hasZ = false;
        for (const p of points) {
            if (3 * n + 3 > buf.length) {
                const grown = new Float64Array(buf.length * 2);
                grown.set(buf);
                buf = grown;
                if (!own) scratch = grown;
            }
            buf[3 * n] = p.x;
            buf[3 * n + 1] = p.y;
            if (p.z !== undefined) { hasZ = true; buf[3 * n + 2] = p.z; } else buf[3 * n + 2] = 0;
            n++;
        }
        if (n < 2) return 0;
        const [i, j] = n <= ALL_PAIRS_LIMIT ? farthestPairAll(buf, n) : farthestPairPruned(buf, n);
        const dx = Math.abs(buf[3 * i] - buf[3 * j]);
        const dy = Math.abs(buf[3 * i + 1] - buf[3 * j + 1]);
        return hasZ ? hypot3(dx, dy, Math.abs(buf[3 * i + 2] - buf[3 * j + 2])) : hypot2(dx, dy);
    } finally {
        busy = own;
    }
}

function d2(b: Float64Array, i: number, j: number): number {
    const dx = b[3 * i] - b[3 * j], dy = b[3 * i + 1] - b[3 * j + 1], dz = b[3 * i + 2] - b[3 * j + 2];
    return dx * dx + dy * dy + dz * dz;
}

/** The farthest pair by brute force (the first such pair, in index order). */
function farthestPairAll(b: Float64Array, n: number): [number, number] {
    let best = -1, bi = 0, bj = 0;
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            const d = d2(b, i, j);
            if (d > best) { best = d; bi = i; bj = j; }
        }
    }
    return [bi, bj];
}

/** The point farthest from (x, y, z), and its squared distance. */
function farthestFrom(b: Float64Array, n: number, x: number, y: number, z: number): { at: number; d2: number } {
    let at = 0, best = -1;
    for (let k = 0; k < n; k++) {
        const dx = b[3 * k] - x, dy = b[3 * k + 1] - y, dz = b[3 * k + 2] - z;
        const d = dx * dx + dy * dy + dz * dz;
        if (d > best) { best = d; at = k; }
    }
    return { at, d2: best };
}

/** The farthest pair: the sweep's bound, then an exact search over the candidates that can beat it. */
function farthestPairPruned(b: Float64Array, n: number): [number, number] {
    let cx = 0, cy = 0, cz = 0;
    for (let k = 0; k < n; k++) { cx += b[3 * k]; cy += b[3 * k + 1]; cz += b[3 * k + 2]; }
    cx /= n; cy /= n; cz /= n;
    const fromC = farthestFrom(b, n, cx, cy, cz);
    const r = Math.sqrt(fromC.d2);
    // The iterated farthest-point sweep: each step is never shorter.
    let p = fromC.at;
    let far = farthestFrom(b, n, b[3 * p], b[3 * p + 1], b[3 * p + 2]);
    let bi = p, bj = far.at, best = far.d2;
    for (let s = 0; s < EXTRA_SWEEPS; s++) {
        p = bj;
        far = farthestFrom(b, n, b[3 * p], b[3 * p + 1], b[3 * p + 2]);
        if (!(far.d2 > best)) break;
        bi = p; bj = far.at; best = far.d2;
    }
    // Candidates: |p − c| ≥ d0 − r, loosened by a relative hair so that
    // rounding never drops an end of the diameter. A pair is measured only
    // when the bound |p − q| ≤ |p − c| + |q − c| says it could beat `best`.
    const floor = (Math.sqrt(best) - r) * (1 - SLACK) - SLACK * r;
    const cand: number[] = [];
    const radius: number[] = [];
    for (let k = 0; k < n; k++) {
        const dx = b[3 * k] - cx, dy = b[3 * k + 1] - cy, dz = b[3 * k + 2] - cz;
        const rk = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (rk >= floor) { cand.push(k); radius.push(rk); }
    }
    let budget = PAIR_BUDGET;
    let bestLen = Math.sqrt(best);
    for (let x = 1; x < cand.length; x++) {
        const rx = radius[x];
        for (let y = 0; y < x; y++) {
            if ((rx + radius[y]) * (1 + SLACK) < bestLen) continue;
            const d = d2(b, cand[x], cand[y]);
            if (d > best) { best = d; bestLen = Math.sqrt(d); bi = cand[x]; bj = cand[y]; }
            if (--budget === 0) return [bi, bj];
        }
    }
    return [bi, bj];
}
