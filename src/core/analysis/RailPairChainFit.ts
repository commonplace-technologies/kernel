/**
 * ADR-031 §6, closing "a rail pair with no developable chain makes one
 * ruled face" where it can be closed: a chain of exact cones and
 * cylinders fitted to a rail pair whose developable has a CURVED torsal
 * path (the rails meet along a non-affine correspondence), within a
 * bound on how far the far rail moves.
 *
 * `decomposeRailPair` finds a chain only where the torsal set
 * `F(u, w) = r̂·(Â′(u) × B̂′(w)) = 0` holds straight segments of the
 * `(u, w)` square (strips at an affine correspondence) and fans from a
 * rail point. A developable through both rails whose torsal path curves
 * has no such segments, and was made one bending `ruled` face. Here:
 *
 * 1. the torsal path is traced from `(0, w₀)`: at each node `uᵢ` of rail
 *    A the root `wᵢ` of `F(uᵢ, ·)` next along from the last (the ruling
 *    of the developable through both rails at `A(uᵢ)` runs to `B(wᵢ)`);
 * 2. course fitting's piece builder (`coneChain`, plan 113 §2.3) makes
 *    the chain: rail A cut at the nodes is kept exactly, each node's ideal
 *    ruling is projected into the plane of the last so neighbors meet
 *    (a cone between them, or a cylinder when parallel), and the far rail
 *    is where the shared rulings carry it;
 * 3. the far rail is measured against rail B. Within `bound` the chain
 *    is the result, the far rail standing for rail B; past it the nodes
 *    double, up to {@link FIT_MAX_PIECES}.
 *
 * Every piece is a `developable-bezier` (or planar) strip, constructed
 * paper, no new face kind. A pair with no torsal path
 * at all (the twisted arch: `F` keeps one sign) has no developable to
 * fit and stays the stated ruled fallback.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { LANG_ROSCHEL_TOLERANCE, pointOnBezier, splitBezierAtParameter } from '../math/BezierMath';
import { torsalResidual, type ChainDecomposition } from '../math/DevelopableChain';
import { coneChain } from './courses/CourseDevelopable';

/** Fewest pieces a fit starts with. */
const FIT_MIN_PIECES = 4;
/**
 * Most pieces a fit may use before it gives up.
 * @internal
 */
export const FIT_MAX_PIECES = 256;
/** Samples of `F(u, ·)` a root is bracketed among. */
const ROOT_SAMPLES = 64;
/** Bisection steps on a bracketed root (to well under one part in 1e12). */
const ROOT_BISECTIONS = 48;
/** Samples per far-rail piece the deviation is measured at. */
const DEVIATION_SAMPLES = 8;
/** Samples of rail B a closest point is seeded from. */
const CLOSEST_SEEDS = 256;

/**
 * A fitted chain, how many pieces it took, and how far its far rail lies
 * from rail B.
 * @internal
 */
export interface RailPairFit {
    ok: true;
    chain: ChainDecomposition;
    pieces: number;
    deviation: number;
}

/**
 * Why no chain was fitted: `no-torsal-path` (no developable runs through
 * both rails), `edge-of-regression` (the rulings meet between the rails),
 * `bound` (the best fit with {@link FIT_MAX_PIECES} pieces is farther than
 * `bound`, which `deviation` says).
 * @internal
 */
export interface RailPairFitRefusal {
    ok: false;
    reason: 'no-torsal-path' | 'edge-of-regression' | 'bound';
    deviation?: number;
}

/**
 * Fit a developable chain to rails `railA` and `railB` with its far rail
 * within `bound` of `railB` (see the module notes). Pure geometry.
 * @internal
 */
export function fitRailPairChain(railA: BezierCurve, railB: BezierCurve, bound: number): RailPairFit | RailPairFitRefusal {
    let best: number | undefined;
    for (let n = FIT_MIN_PIECES; n <= FIT_MAX_PIECES; n *= 2) {
        const path = torsalPath(railA, railB, n);
        if (!path) return { ok: false, reason: 'no-torsal-path' };
        const pieces = cutAt(railA, n);
        const rulings = path.map((w, i) => pointOnBezier(railB, w).sub(pointOnBezier(railA, i / n)));
        if (rulings.some((r) => !(r.length() > 0))) return { ok: false, reason: 'no-torsal-path' };
        const w0 = rulings[0].length();
        const built = coneChain(pieces, rulings.map((r) => r.normalize()), w0);
        if (!built.ok) return { ok: false, reason: 'edge-of-regression' };
        const chain = built.chains[0];
        const deviation = farRailDeviation(chain, railB);
        if (deviation <= bound) return { ok: true, chain, pieces: n, deviation };
        best = best === undefined ? deviation : Math.min(best, deviation);
    }
    return { ok: false, reason: 'bound', deviation: best };
}

/**
 * The torsal path at `n + 1` nodes `uᵢ = i/n`: each `wᵢ` the root of
 * `F(uᵢ, ·)` nearest the last one at or after it (the first node's
 * nearest `w = 0`). `null` where a node has none.
 */
function torsalPath(railA: BezierCurve, railB: BezierCurve, n: number): number[] | null {
    const out: number[] = [];
    let last = 0;
    for (let i = 0; i <= n; i++) {
        const u = i / n;
        const f = (w: number) => torsalResidual(railA, railB, u, w);
        const root = rootFrom(f, i === 0 ? 0 : last);
        if (root === null) return null;
        out.push(root);
        last = root;
    }
    return out;
}

/** The root of `f` on `[0, 1]` nearest `from` and not before it (by more than one sample step). */
function rootFrom(f: (w: number) => number, from: number): number | null {
    const step = 1 / ROOT_SAMPLES;
    const start = Math.max(0, from - step);
    let best: number | null = null;
    let a = start;
    let fa = f(a);
    // A root on an end of the range (a corner ruling) reads as one within
    // the Brush's own torsal threshold, which a sign change may not show.
    if (Math.abs(fa) <= LANG_ROSCHEL_TOLERANCE) return a;
    for (let k = 1; a < 1; k++) {
        const b = Math.min(1, start + k * step);
        const fb = f(b);
        if (fb === 0 || Math.sign(fa) !== Math.sign(fb)) {
            let lo = a, hi = b, flo = fa;
            for (let it = 0; it < ROOT_BISECTIONS && fb !== 0; it++) {
                const m = (lo + hi) / 2;
                const fm = f(m);
                if (Math.sign(fm) === Math.sign(flo)) { lo = m; flo = fm; } else hi = m;
            }
            best = fb === 0 ? b : (lo + hi) / 2;
            break;
        }
        a = b;
        fa = fb;
    }
    if (best === null && Math.abs(fa) <= LANG_ROSCHEL_TOLERANCE) return 1;
    return best;
}

/** `c` cut into `n` equal parameter pieces. */
function cutAt(c: BezierCurve, n: number): BezierCurve[] {
    const out: BezierCurve[] = [];
    let rest = c;
    for (let k = n; k > 1; k--) {
        const [head, tail] = splitBezierAtParameter(rest, 1 / k);
        out.push(head);
        rest = tail;
    }
    out.push(rest);
    return out;
}

/** The largest distance from the chain's far rail to `railB`, and from `railB`'s ends to the far rail's. */
function farRailDeviation(chain: ChainDecomposition, railB: BezierCurve): number {
    const strips = chain.pieces.filter((p) => p.type === 'strip');
    let worst = 0;
    for (const s of strips) {
        for (let k = 0; k <= DEVIATION_SAMPLES; k++) worst = Math.max(worst, distanceToCurve(pointOnBezier(s.railB, k / DEVIATION_SAMPLES), railB));
    }
    const first = strips[0]?.railB.controls[0];
    const last = strips[strips.length - 1]?.railB.controls[3];
    if (!first || !last) return Infinity;
    return Math.max(worst, first.distanceTo(railB.controls[0]), last.distanceTo(railB.controls[3]));
}

/** Distance from `p` to the cubic `c` (seeded samples, then golden-section refinement). */
function distanceToCurve(p: Vector3, c: BezierCurve): number {
    const d = (t: number) => pointOnBezier(c, t).distanceToSquared(p);
    let k0 = 0;
    for (let k = 1; k <= CLOSEST_SEEDS; k++) if (d(k / CLOSEST_SEEDS) < d(k0 / CLOSEST_SEEDS)) k0 = k;
    let lo = Math.max(0, (k0 - 1) / CLOSEST_SEEDS), hi = Math.min(1, (k0 + 1) / CLOSEST_SEEDS);
    const g = (Math.sqrt(5) - 1) / 2;
    for (let it = 0; it < 60; it++) {
        const m1 = hi - g * (hi - lo), m2 = lo + g * (hi - lo);
        if (d(m1) < d(m2)) hi = m2; else lo = m1;
    }
    return Math.sqrt(d((lo + hi) / 2));
}
