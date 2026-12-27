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
 * A pair with no torsal path at all (the twisted arch: `F` keeps one
 * sign) has no developable through both rails, so any paper answer moves
 * one of them. Rail A is kept exactly and the chain is chosen to bring
 * its far rail as close to rail B as it can: the same cone chain, its
 * ideal rulings aimed at points `B(wᵢ)`, the `wᵢ` fitted by the
 * Levenberg–Marquardt algorithm to the far rail's offsets from rail B
 * (least squares, the start the straight correspondence `wᵢ = uᵢ`), the
 * first ruling free to leave rail B so the chain's first tangent plane
 * can turn. The
 * miss does not fall with more pieces: it is the twist's own size (about
 * 0.29 of the control-point twist on the Brush's arch, zero on a flat
 * pair), so the fit is taken only when it lands within `bound`, and
 * otherwise reports how far it came (`bound`, with `deviation`).
 *
 * Every piece is a `developable-bezier` (or planar) strip, constructed
 * paper, no new face kind.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { LANG_ROSCHEL_TOLERANCE, pointOnBezier, splitBezierAtParameter } from '../math/BezierMath';
import { torsalResidual, type ChainDecomposition } from '../math/DevelopableChain';
import { coneChain } from './courses/CourseDevelopable';
import { solveLinear } from '../math/FaceFaceRoots';
import { hypot3 } from '../math/hypot';
import { APPROXIMATION_REL, CENTRAL_DIFFERENCE_STEP, decades } from '../math/tolerances/basis';

/** Fewest pieces a fit starts with. */
const FIT_MIN_PIECES = 4;
/**
 * Most pieces a fit may use before it gives up.
 * @internal
 */
const FIT_MAX_PIECES = 256;
/** Samples of `F(u, ·)` a root is bracketed among. */
const ROOT_SAMPLES = 64;
/** Bisection steps on a bracketed root (to well under one part in 1e12). */
const ROOT_BISECTIONS = 48;
/** Samples per far-rail piece the deviation is measured at. */
const DEVIATION_SAMPLES = 8;
/** Samples of rail B a closest point is seeded from. */
const CLOSEST_SEEDS = 256;
/** Golden-section steps refining a closest point (the bracket shrinks to under 1e-12 of it). */
const GOLDEN_STEPS = 60;
/** The golden section's ratio. */
const GOLDEN = (Math.sqrt(5) - 1) / 2;
/**
 * Pieces of a twisted pair's chain. The miss there is the twist's, not
 * the pieces': 8 already reads it to three digits on the Brush's arch.
 */
const TWIST_FIT_PIECES = 8;
/** Samples per far-rail piece a twisted fit's residual reads (the deviation is then measured at {@link DEVIATION_SAMPLES}). */
const TWIST_FIT_SAMPLES = 4;
/** Seeds of a closest point inside the twisted fit's residual (coarser than the measure's; refined the same way). */
const TWIST_CLOSEST_SEEDS = 32;
/** The most Levenberg–Marquardt steps a twisted fit takes; it settles in well under this. */
const TWIST_FIT_ITERATIONS = 40;
/** The first damping of a step, relative to the normal equations' diagonal. */
const TWIST_FIT_DAMPING = decades(APPROXIMATION_REL, 3); // 1e-3
/** The factor the damping grows by on a refused step, and shrinks by on a taken one. */
const TWIST_FIT_DAMPING_RATIO = 10;
/** Dampings tried for one step before the fit stops. */
const TWIST_FIT_DAMPING_TRIES = 8;
/** The share of its cost a step must take off for the fit to go on. */
const TWIST_FIT_PROGRESS = APPROXIMATION_REL;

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
    /**
     * `true` when the pair has no developable through both rails (no
     * torsal path) and the chain stands within `bound` of rail B, not
     * converging on it.
     */
    twisted: boolean;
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
        if (!path) return fitTwisted(railA, railB, bound);
        const pieces = cutAt(railA, n);
        const rulings = path.map((w, i) => pointOnBezier(railB, w).sub(pointOnBezier(railA, i / n)));
        if (rulings.some((r) => !(r.length() > 0))) return { ok: false, reason: 'no-torsal-path' };
        const w0 = rulings[0].length();
        const built = coneChain(pieces, rulings.map((r) => r.normalize()), w0);
        if (!built.ok) return { ok: false, reason: 'edge-of-regression' };
        const chain = built.chains[0];
        const deviation = farRailDeviation(chain, railB);
        if (deviation <= bound) return { ok: true, chain, pieces: n, deviation, twisted: false };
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

/** Distance from `p` to the cubic `c`. */
function distanceToCurve(p: Vector3, c: BezierCurve): number {
    return closestOnCurve(p, c, CLOSEST_SEEDS).distanceTo(p);
}

/**
 * A pair with no torsal path: the chain on rail A whose far rail lies
 * nearest rail B in least squares (see the module notes), taken when its
 * largest miss is within `bound`.
 */
function fitTwisted(railA: BezierCurve, railB: BezierCurve, bound: number): RailPairFit | RailPairFitRefusal {
    const n = TWIST_FIT_PIECES;
    const pieces = cutAt(railA, n);
    // The unknowns: `wᵢ` for each node, then a 3D shift of the first
    // ruling's target off rail B (the start ruling sets the chain's first
    // tangent plane; held to `B(w₀)` it can hold the chain in rail A's
    // plane when that plane is rail B's at the corner).
    const build = (x: readonly number[]): { chain: ChainDecomposition; offsets: number[] } | null => {
        const rulings = x.slice(0, n + 1).map((w, i) => pointOnBezier(railB, clamp01(w)).sub(pointOnBezier(railA, i / n)));
        rulings[0].add(new Vector3(x[n + 1], x[n + 2], x[n + 3]));
        if (rulings.some((r) => !(r.length() > 0))) return null;
        const built = coneChain(pieces, rulings.map((r) => r.clone().normalize()), rulings[0].length());
        if (!built.ok || built.chains.length !== 1) return null;
        const chain = built.chains[0];
        const offsets = farRailOffsets(chain, railB);
        return offsets ? { chain, offsets } : null;
    };
    let ws = [...Array.from({ length: n + 1 }, (_, i) => i / n), 0, 0, 0];
    let cur = build(ws);
    if (!cur) return { ok: false, reason: 'edge-of-regression' };
    let cost = sumSquares(cur.offsets);
    // Least squares leads the steps; the chain kept is the one whose
    // largest offset is smallest, which a step that lowers the sum can raise.
    let best = { chain: cur.chain, worst: largestOffset(cur.offsets) };
    let damping = TWIST_FIT_DAMPING;
    for (let it = 0; it < TWIST_FIT_ITERATIONS; it++) {
        // Forward differences in each wᵢ: the Jacobian, column by column.
        const columns: number[][] = [];
        for (let j = 0; j < ws.length; j++) {
            const t = ws.slice();
            t[j] += CENTRAL_DIFFERENCE_STEP;
            const moved = build(t);
            if (!moved) break;
            columns.push(moved.offsets.map((x, k) => (x - cur!.offsets[k]) / CENTRAL_DIFFERENCE_STEP));
        }
        if (columns.length !== ws.length) break;
        const normal = columns.map((a) => columns.map((b) => dot(a, b)));
        const gradient = columns.map((a) => -dot(a, cur!.offsets));
        const meanDiagonal = normal.reduce((sum, row, a) => sum + row[a], 0) / normal.length;
        let stepped = false;
        for (let tries = 0; tries < TWIST_FIT_DAMPING_TRIES; tries++) {
            // Marquardt's scaling by the diagonal, floored at its mean so
            // an unknown the far rail does not feel (`w` held at an end of
            // rail B) still gets a step of zero, not a singular system.
            const damped = normal.map((row, a) => row.map((x, b) => (a === b ? x + damping * Math.max(x, meanDiagonal) : x)));
            const dx = solveLinear(damped, gradient);
            if (dx) {
                const next = ws.map((w, i) => (i <= n ? clamp01(w + dx[i]) : w + dx[i]));
                const tried = build(next);
                if (tried && sumSquares(tried.offsets) < cost) {
                    const gain = cost - sumSquares(tried.offsets);
                    ws = next;
                    cur = tried;
                    cost = sumSquares(tried.offsets);
                    const worst = largestOffset(tried.offsets);
                    if (worst < best.worst) best = { chain: tried.chain, worst };
                    damping /= TWIST_FIT_DAMPING_RATIO;
                    stepped = gain > cost * TWIST_FIT_PROGRESS;
                    break;
                }
            }
            damping *= TWIST_FIT_DAMPING_RATIO;
        }
        if (!stepped) break;
    }
    const deviation = farRailDeviation(best.chain, railB);
    if (deviation <= bound) return { ok: true, chain: best.chain, pieces: n, deviation, twisted: true };
    return { ok: false, reason: 'bound', deviation };
}

/** The far rail's offsets from rail B (x, y, z per sample, and its two ends from rail B's), or `null` without strips. */
function farRailOffsets(chain: ChainDecomposition, railB: BezierCurve): number[] | null {
    const strips = chain.pieces.filter((p) => p.type === 'strip');
    if (strips.length === 0) return null;
    const out: number[] = [];
    const push = (d: Vector3) => out.push(d.x, d.y, d.z);
    for (const s of strips) {
        for (let k = 0; k < TWIST_FIT_SAMPLES; k++) {
            const p = pointOnBezier(s.railB, k / TWIST_FIT_SAMPLES);
            push(p.clone().sub(closestOnCurve(p, railB, TWIST_CLOSEST_SEEDS)));
        }
    }
    push(strips[0].railB.controls[0].clone().sub(railB.controls[0]));
    push(strips[strips.length - 1].railB.controls[3].clone().sub(railB.controls[3]));
    return out;
}

/** The point of the cubic `c` nearest `p` (seeded samples, then golden-section refinement). */
function closestOnCurve(p: Vector3, c: BezierCurve, seeds: number): Vector3 {
    const d = (t: number) => pointOnBezier(c, t).distanceToSquared(p);
    let k0 = 0;
    let d0 = d(0);
    for (let k = 1; k <= seeds; k++) {
        const dk = d(k / seeds);
        if (dk < d0) { k0 = k; d0 = dk; }
    }
    let lo = Math.max(0, (k0 - 1) / seeds), hi = Math.min(1, (k0 + 1) / seeds);
    for (let it = 0; it < GOLDEN_STEPS; it++) {
        const m1 = hi - GOLDEN * (hi - lo), m2 = lo + GOLDEN * (hi - lo);
        if (d(m1) < d(m2)) hi = m2; else lo = m1;
    }
    return pointOnBezier(c, (lo + hi) / 2);
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const dot = (a: readonly number[], b: readonly number[]) => a.reduce((s, x, i) => s + x * b[i], 0);
const sumSquares = (a: readonly number[]) => dot(a, a);
/** The longest of the 3D offsets packed in `a`. */
function largestOffset(a: readonly number[]): number {
    let worst = 0;
    for (let i = 0; i < a.length; i += 3) worst = Math.max(worst, hypot3(a[i], a[i + 1], a[i + 2]));
    return worst;
}
