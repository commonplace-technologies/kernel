/**
 * ADR-106 Phase 1 — the curve two rail-pair surfaces share.
 *
 * Each surface is `S(u, v) = A(u) + v·D(u)` with `D = B − A`
 * (`RailPairSurface.ts`). Ruling `u` of the first and ruling `s` of the
 * second are two lines; they meet when they are coplanar and not
 * parallel, so the whole intersection is the zero set of ONE scalar
 * function of the two ruling parameters (Heo, Kim & Elber 1999):
 * 
 *
 *     g(u, s) = (A₂(s) − A₁(u)) · (D₁(u) × D₂(s))
 *
 * and `(v, t)` at a root is the lines' meeting point, in closed form.
 * The curve is that zero set, clipped to `v, t ∈ [0, 1]`.
 *
 * What this module gives:
 *
 *  - {@link traceRuledIntersection} — every branch of the curve, as
 *    ordered nodes that lie on both surfaces to rounding, with each end
 *    named (a rail, an end ruling, or a closed loop). `g` is sampled on
 *    a grid over the `(u, s)` square; each grid edge with a sign change
 *    holds one exact point, found by bisection along that edge; points
 *    are chained cell by cell, clipped, and joined across the seam of a
 *    closed band. The trace runs at two resolutions and must agree.
 *  - {@link evaluateRuledIntersectionSpan} — a point between two nodes:
 *    one parameter is held, the other solved from the nodes' own values.
 *    Deterministic, with no state.
 *  - {@link projectToRuledIntersection} — a point of the curve near a
 *    given 3D point.
 *
 * Special cases (ADR-106 D6):
 *
 *  - **Rulings parallel everywhere** (two walls extruded one way): `g`
 *    vanishes identically. The intersection is whole rulings, found by
 *    intersecting the two cross-section curves in the plane across the
 *    rulings; each is a `ruling` branch.
 *  - **Refused, typed, returned:** `coincident-surfaces` (the surfaces
 *    overlap over an area), `near-tangent` (they meet at under
 *    `ruledIntersectionNearTangentSin` somewhere on the curve, where it
 *    is ill-conditioned or crosses itself), `unresolved-topology` (two
 *    resolutions never agreed).
 *
 * Limits of Phase 1, by design:
 *
 *  - The trace is resolution-limited: a loop smaller than a grid cell,
 *    or two branches closer than one, can be missed. The two-resolution
 *    check catches a trace that has not settled, not one that has
 *    settled wrongly.
 *  - Surfaces that touch without crossing give no sign change and no
 *    branch.
 *  - A single shared ruling between surfaces whose rulings are not
 *    parallel everywhere is not reported.
 *  - **Rulings through one common point** (two cone sectors on one apex,
 *    ADR-028 R4 slice 2): any two rulings meet there, so `g` vanishes
 *    identically and the grid has no signs to chain. What two such
 *    surfaces share is whole rulings through the apex, which, like a
 *    single shared ruling, is not reported: no branches.
 *  - {@link projectToRuledIntersection} does not serve the parallel case.
 *
 * Pure math: no mesh, no topology.
 * @internal
 */
import { Vector3 } from './linear';
import {
    type RailPairValue,
    projectToRailPair,
    railDerivative,
    railPairIsClosed,
    railPairNormal,
    railPairPoint,
} from './RailPairSurface';
import { railPoint, railPairScale } from './RailPairScale';
import { TOLERANCES } from './KernelTolerances';
import { FLOAT64_EPSILON } from './tolerances/basis';
import { commonApex, overlapPoint, traceParallel } from './RuledRuledParallel';
import { circularHeldRoot, circularRailPair, type CircularRailPair } from './RailPairCircular';
import { alongSharedRail, onSharedRail, spanAlongSharedRuling } from './RuledSharedRail';

/** Rulings are parallel under this `sin²`. */
const PARALLEL_SINSQ = TOLERANCES.ruledIntersectionParallelSinSq;
/** The surfaces must meet at no less than this sine along the curve. */
const NEAR_TANGENT_SIN = TOLERANCES.ruledIntersectionNearTangentSin;
/** `(u, v)` agreement on `[0, 1]²`. */
const PARAM_EPS = TOLERANCES.railSurfaceParam;
/** A point is on a surface within this fraction of the pair's scale. */
const ON_SURFACE_REL = TOLERANCES.railSurfaceIncidenceRel;

/** Grid cells per side, coarsest to finest. Two consecutive levels must agree. */
const LEVELS = [48, 96, 192, 384] as const;
/** A grid node whose `v` or `t` is within this of `[0, 1]` can still matter to the clipped curve. */
const LIVE_PAD = 0.25;
/** A span with an end under this sine is searched for a tangency. */
const WATCH_SIN = 0.25;

/**
 * A point of the curve: its parameters on both surfaces and its position.
 * @internal
 */
export interface RuledIntersectionNode {
    /** Ruling parameter on the first surface. */
    u: number;
    /** Position along that ruling, in `[0, 1]`. */
    v: number;
    /** Ruling parameter on the second surface. */
    s: number;
    /** Position along that ruling, in `[0, 1]`. */
    t: number;
    /** `S₁(u, v)`, which equals `S₂(s, t)` to rounding. */
    point: Vector3;
}

/**
 * How the curve is followed between two consecutive nodes: `u` or `s` is
 * the parameter that is held (stepped) while the other is solved;
 * `seam` joins the two copies of one point across a closed band's seam;
 * `ruling` is a straight shared ruling (the parallel case).
 * @internal
 */
export type RuledIntersectionHold = 'u' | 's' | 'seam' | 'ruling';

/**
 * Where an open branch stops.
 * @internal
 */
export type RuledIntersectionEnd =
    /** It runs off a rail of one surface (`v` or `t` reaches 0 or 1). */
    | { kind: 'rail'; surface: 0 | 1; rail: 'A' | 'B' }
    /** It runs off the first or last ruling of one surface (`u` or `s` reaches 0 or 1). */
    | { kind: 'end-ruling'; surface: 0 | 1; at: 0 | 1 };

/**
 * One connected piece of the curve.
 * @internal
 */
export interface RuledIntersectionBranch {
    /** `curve`: a zero of `g`. `ruling`: a straight shared ruling. */
    kind: 'curve' | 'ruling';
    /** In order along the branch. A closed branch repeats its first point last. */
    nodes: RuledIntersectionNode[];
    /** `hold[k]` is how the span from `nodes[k]` to `nodes[k + 1]` is followed. */
    hold: RuledIntersectionHold[];
    closed: boolean;
    /** The two ends of an open branch, first node then last; `null` when closed. */
    ends: [RuledIntersectionEnd, RuledIntersectionEnd] | null;
}

/**
 * Why a trace was refused (ADR-106 D6).
 * @internal
 */
export type RuledIntersectionRefusal = 'coincident-surfaces' | 'near-tangent' | 'unresolved-topology';

/**
 * The outcome of {@link traceRuledIntersection}. A refusal is returned,
 * never thrown.
 * @internal
 */
export type RuledIntersectionResult =
    | {
        kind: 'curves';
        /** Empty when the surfaces do not cross. */
        branches: RuledIntersectionBranch[];
        /** Grid cells per side of the trace that was returned (0 in the parallel case). */
        resolution: number;
    }
    | {
        kind: 'refused';
        reason: RuledIntersectionRefusal;
        message: string;
        /** Where, when the refusal has a place. */
        at: Vector3 | null;
    };

/**
 * Two surfaces prepared for intersection: their common scale, which of
 * them are closed bands, and whether their rulings are parallel
 * everywhere.
 * @internal
 */
export interface RuledPair {
    s1: RailPairValue;
    s2: RailPairValue;
    /** The larger of the two surfaces' scales. */
    scale: number;
    closed1: boolean;
    closed2: boolean;
    parallel: boolean;
    /** The largest squared sine between a ruling of each (sampled 7 × 7). */
    maxSinSq: number;
    /** When given, counts the evaluations of `g` (each reads four rail points). */
    stats?: { residuals: number };
    /** Each surface as a circular cylinder or cone (`circularRailPair`): a held solve on one has a closed-form root. */
    circ1?: CircularRailPair | null; circ2?: CircularRailPair | null;
}

// ── The two rulings ──────────────────────────────────────────────────

const rulingStart = (s: RailPairValue, u: number): Vector3 => railPoint(s.railA, u);
const rulingVector = (s: RailPairValue, u: number): Vector3 => railPoint(s.railB, u).sub(railPoint(s.railA, u));
const rulingVectorRate = (s: RailPairValue, u: number): Vector3 =>
    railDerivative(s.railB, u).sub(railDerivative(s.railA, u));

/**
 * `g(u, s) = (A₂(s) − A₁(u)) · (D₁(u) × D₂(s))`: zero exactly when
 * ruling `u` of the first surface and ruling `s` of the second are
 * coplanar.
 * @internal
 */
export function ruledPairResidual(pair: RuledPair, u: number, s: number): number {
    if (pair.stats) pair.stats.residuals++;
    const w = rulingStart(pair.s2, s).sub(rulingStart(pair.s1, u));
    return w.dot(rulingVector(pair.s1, u).cross(rulingVector(pair.s2, s)));
}

/**
 * `∂g/∂u` and `∂g/∂s`, from the rails' own derivatives.
 * @internal
 */
export function ruledPairGradient(pair: RuledPair, u: number, s: number): { gu: number; gs: number } {
    const w = rulingStart(pair.s2, s).sub(rulingStart(pair.s1, u));
    const d1 = rulingVector(pair.s1, u);
    const d2 = rulingVector(pair.s2, s);
    const c = new Vector3().crossVectors(d1, d2);
    const gu = -railDerivative(pair.s1.railA, u).dot(c)
        + w.dot(new Vector3().crossVectors(rulingVectorRate(pair.s1, u), d2));
    const gs = railDerivative(pair.s2.railA, s).dot(c)
        + w.dot(new Vector3().crossVectors(d1, rulingVectorRate(pair.s2, s)));
    return { gu, gs };
}

/**
 * Where ruling `u` of the first surface meets ruling `s` of the second,
 * as `(v, t)` along each. `sinSq` is the squared sine of the angle
 * between the rulings; under `ruledIntersectionParallelSinSq` they are
 * parallel and `v`, `t` are `NaN`. The result is the meeting point of
 * the two LINES only when `g(u, s) = 0`.
 * @internal
 */
export function meetRulings(pair: RuledPair, u: number, s: number): { v: number; t: number; sinSq: number } {
    return meetOf(rulingOf(pair.s1, u), rulingOf(pair.s2, s));
}

/** {@link meetRulings} of two rulings already read. */
function meetOf(r1: Ruling, r2: Ruling): { v: number; t: number; sinSq: number } {
    const d1 = r1.dir;
    const d2 = r2.dir;
    const w = r2.start.clone().sub(r1.start);
    const c = new Vector3().crossVectors(d1, d2);
    const cc = c.lengthSq();
    const denom = d1.lengthSq() * d2.lengthSq();
    const sinSq = denom > 0 ? cc / denom : 0;
    if (!(sinSq >= PARALLEL_SINSQ)) return { v: NaN, t: NaN, sinSq: sinSq || 0 };
    return {
        v: new Vector3().crossVectors(w, d2).dot(c) / cc,
        t: new Vector3().crossVectors(w, d1).dot(c) / cc,
        sinSq,
    };
}

/**
 * Prepare two surfaces for intersection.
 * @internal
 */
export function prepareRuledPair(s1: RailPairValue, s2: RailPairValue): RuledPair {
    const scale = Math.max(railPairScale(s1), railPairScale(s2));
    const tol = ON_SURFACE_REL * scale;
    const pair: RuledPair = {
        s1, s2, scale,
        closed1: railPairIsClosed(s1, tol),
        closed2: railPairIsClosed(s2, tol),
        parallel: false,
        maxSinSq: 0,
        circ1: circularRailPair(s1), circ2: circularRailPair(s2),
    };
    let maxSinSq = 0;
    for (let i = 0; i <= 6; i++) {
        for (let j = 0; j <= 6; j++) {
            const d1 = rulingVector(s1, i / 6);
            const d2 = rulingVector(s2, j / 6);
            const denom = d1.lengthSq() * d2.lengthSq();
            if (denom > 0) maxSinSq = Math.max(maxSinSq, new Vector3().crossVectors(d1, d2).lengthSq() / denom);
        }
    }
    pair.parallel = maxSinSq < PARALLEL_SINSQ;
    pair.maxSinSq = maxSinSq;
    return pair;
}

// ── One-dimensional solves ───────────────────────────────────────────

/** Zero counts as positive, everywhere, so every cell sees one sign per corner. */
const positive = (x: number): boolean => x >= 0;

/** The root of `f` in a bracket whose ends differ in sign, to the last bit. */
function bisect(f: (x: number) => number, a0: number, fa0: number, b0: number): number {
    let a = a0, b = b0;
    const pa = positive(fa0);
    for (let k = 0; k < 200; k++) {
        const m = 0.5 * (a + b);
        if (m === a || m === b) break;
        if (positive(f(m)) === pa) a = m; else b = m;
    }
    // `a` kept the sign of the start: when the start is the positive
    // side, the first non-positive value is at `b`, and vice versa. The
    // two are adjacent doubles; return the positive-side one, where a
    // zero of `f` sits under the "zero is positive" rule.
    return pa ? a : b;
}

/**
 * One ruling of a surface, read once: its start `A(u)` and vector
 * `D(u) = B(u) − A(u)`, and (on demand) `A′(u)` and `D′(u)`. The values
 * are the ones {@link ruledPairResidual} and {@link ruledPairGradient}
 * read (the same rail evaluations, the same arithmetic), so a solve that
 * holds one ruling reads it once instead of at every step.
 */
interface Ruling {
    /** `A(u)` and `B(u)`, the two rail points (`start` is `a`). */
    a: Vector3;
    b: Vector3;
    start: Vector3;
    dir: Vector3;
    dStart: Vector3 | null;
    rate: Vector3 | null;
}

function rulingOf(s: RailPairValue, u: number): Ruling {
    const a = railPoint(s.railA, u), b = railPoint(s.railB, u);
    // `rulingStart` and `rulingVector`, from the same two rail points.
    return { a, b, start: a, dir: b.clone().sub(a), dStart: null, rate: null };
}

/** `railPairPoint` at `v` along a ruling read by {@link rulingOf}, value for value. */
function pointOnRuling(r: Ruling, v: number): Vector3 {
    return r.a.clone().multiplyScalar(1 - v).addScaledVector(r.b, v);
}

/** `A′(u)` and `D′(u)` of a ruling read by {@link rulingOf}. */
function rulingRates(s: RailPairValue, u: number, r: Ruling): { dStart: Vector3; rate: Vector3 } {
    r.dStart ??= railDerivative(s.railA, u);
    r.rate ??= rulingVectorRate(s, u);
    return { dStart: r.dStart, rate: r.rate };
}

/** {@link ruledPairResidual} of ruling `r1` of the first surface and `r2` of the second, value for value. */
function residualOf(pair: RuledPair, r1: Ruling, r2: Ruling): number {
    if (pair.stats) pair.stats.residuals++;
    const w = r2.start.clone().sub(r1.start);
    return w.dot(r1.dir.clone().cross(r2.dir));
}

/**
 * `g` with one ruling held (`hold === 'u'`: the first surface's at `held`,
 * the argument the second's `s`; `'s'`: the other way round), the held
 * ruling read once and the free one once per argument (the last one
 * kept, for the gradient at the same point). Value for value
 * {@link ruledPairResidual}.
 */
function heldResidual(pair: RuledPair, hold: 'u' | 's', held: number): {
    f: (x: number) => number;
    free: (x: number) => Ruling;
    H: Ruling;
} {
    const H = rulingOf(hold === 'u' ? pair.s1 : pair.s2, held);
    const freeSurf = hold === 'u' ? pair.s2 : pair.s1;
    let lastX = NaN;
    let last: Ruling | null = null;
    const free = (x: number): Ruling => {
        if (last && Object.is(x, lastX)) return last;
        lastX = x;
        last = rulingOf(freeSurf, x);
        return last;
    };
    const f = hold === 'u'
        ? (x: number): number => residualOf(pair, H, free(x))
        : (x: number): number => residualOf(pair, free(x), H);
    return { f, free, H };
}

/**
 * The root of `f` in `[lo, hi]` when `f` changes sign there, or `null`
 * when the ends do not differ in sign. Each step evaluates `f` at the
 * current point, moves the end of the bracket that has the same sign, and
 * then takes the Newton step from the point when it lands strictly inside
 * the bracket and the bracket is at most half as wide as it was two steps
 * ago; otherwise it takes the bracket's midpoint. So every two steps at
 * least halve the bracket, and near a simple root the steps are Newton's.
 * Done when a step moves less than a few ulps of the point.
 */
function solveBracketed(
    f: (x: number) => number, df: (x: number) => number, lo: number, hi: number, guess: number,
): number | null {
    let a = lo, b = hi;
    let fa = f(a);
    const fb = f(b);
    if (fa === 0) return a;
    if (fb === 0) return b;
    if (positive(fa) === positive(fb)) return null;
    let x = guess > a && guess < b ? guess : 0.5 * (a + b);
    let widthBefore = Infinity, widthBeforeThat = Infinity;
    for (let it = 0; it < 200; it++) {
        const fx = f(x);
        if (fx === 0) return x;
        if (positive(fx) === positive(fa)) { a = x; fa = fx; } else b = x;
        const width = b - a;
        const slope = df(x);
        let next = slope !== 0 && Number.isFinite(slope) ? x - fx / slope : NaN;
        const shrinking = width <= 0.5 * widthBeforeThat;
        if (!(next > a && next < b) || !shrinking) next = 0.5 * (a + b);
        widthBeforeThat = widthBefore;
        widthBefore = width;
        const moved = Math.abs(next - x);
        x = next;
        if (moved <= 4 * FLOAT64_EPSILON * Math.max(1, Math.abs(x))) return x;
        if (x === a || x === b) break;
    }
    return bisect(f, a, fa, b);
}

/**
 * Solve `g = 0` for one ruling parameter with the other held, by Newton
 * from `guess`, kept inside `[lo, hi]`; a bracketed bisection takes over
 * if Newton does not settle. `f` and `df` are {@link ruledPairResidual}
 * and the matching part of {@link ruledPairGradient}, value for value: the
 * held ruling is read once, and the free one once per parameter.
 */
function solveHeld(
    pair: RuledPair, hold: 'u' | 's', held: number, guess: number, lo: number, hi: number,
): number | null {
    return solveHeldWith(pair, hold, held, guess, lo, hi)?.x ?? null;
}

type HeldRoot = { x: number; r1: Ruling; r2: Ruling };

/** `g` with one ruling held, its derivative in the free parameter, and the root record at `x`. */
function heldSolver(pair: RuledPair, hold: 'u' | 's', held: number): {
    f: (x: number) => number;
    df: (x: number) => number;
    out: (x: number) => HeldRoot; H: Ruling;
} {
    // `hold === 'u'`: the first surface's ruling is held, `x` is the second's `s`.
    const freeSurf = hold === 'u' ? pair.s2 : pair.s1;
    const { f, free, H } = heldResidual(pair, hold, held);
    const out = (x: number): HeldRoot => {
        const X = free(x);
        return hold === 'u' ? { x, r1: H, r2: X } : { x, r1: X, r2: H };
    };
    const df = (x: number): number => {
        const X = free(x);
        const [r1, r2] = hold === 'u' ? [H, X] : [X, H];
        const w = r2.start.clone().sub(r1.start);
        const c = new Vector3().crossVectors(r1.dir, r2.dir);
        if (hold === 'u') {
            // ∂g/∂s.
            const { dStart, rate } = rulingRates(freeSurf, x, X);
            return dStart.dot(c) + w.dot(new Vector3().crossVectors(r1.dir, rate));
        }
        // ∂g/∂u.
        const { dStart, rate } = rulingRates(freeSurf, x, X);
        return -dStart.dot(c) + w.dot(new Vector3().crossVectors(rate, r2.dir));
    };
    return { f, df, out, H };
}

/**
 * {@link solveHeld}, with the two rulings at the root (the first
 * surface's, then the second's) for the node built there.
 */
function solveHeldWith(
    pair: RuledPair, hold: 'u' | 's', held: number, guess: number, lo: number, hi: number,
): HeldRoot | null {
    const { f, df, out } = heldSolver(pair, hold, held);
    let x = Math.min(hi, Math.max(lo, guess));
    let fx = f(x);
    for (let it = 0; it < 40; it++) {
        if (fx === 0) return out(x);
        const d = df(x);
        if (d === 0 || !Number.isFinite(d)) break;
        const step = fx / d;
        const next = Math.min(hi, Math.max(lo, x - step));
        const settled = Math.abs(step) <= 4 * FLOAT64_EPSILON * Math.max(1, Math.abs(x));
        if (next === x) {
            if (settled) return out(x);
            break; // pinned against the bracket
        }
        x = next;
        fx = f(x);
        if (settled) return out(x);
    }
    const flo = f(lo), fhi = f(hi);
    if (positive(flo) !== positive(fhi)) return out(bisect(f, lo, flo, hi));
    return null;
}

/** The root in `[lo, hi]` with one ruling held, when `g` changes sign there ({@link solveBracketed}). */
function solveHeldBracketed(
    pair: RuledPair, hold: 'u' | 's', held: number, guess: number, lo: number, hi: number,
): HeldRoot | null {
    const { f, df, out, H } = heldSolver(pair, hold, held);
    // A circular free surface has its root in closed form; anything else, or a near-tangent line, is solved by iteration.
    const circ = hold === 'u' ? pair.circ2 : pair.circ1;
    const root = (circ && circularHeldRoot(circ, f, H.start, H.dir, lo, hi)) ?? solveBracketed(f, df, lo, hi, guess);
    return root === null ? null : out(root);
}

// ── Nodes ────────────────────────────────────────────────────────────

/** A curve point before clipping: `v`, `t` unclamped (possibly `NaN`). */
interface RawNode {
    u: number;
    s: number;
    v: number;
    t: number;
    sinSq: number;
    /** The square side this node sits on, if any (a chain can only end there). */
    side: RuledIntersectionEnd | null;
    /**
     * The two rulings the node was solved on, at `u` and `s` (kept so the
     * points read off them later are not read again; checked against
     * `u` and `s` before use).
     */
    rul?: { u: number; s: number; r1: Ruling; r2: Ruling };
}

function rawNode(pair: RuledPair, u: number, s: number, uEval = u, sEval = s): RawNode {
    const m = meetRulings(pair, uEval, sEval);
    return { u, s, v: m.v, t: m.t, sinSq: m.sinSq, side: null };
}

/** {@link rawNode} on the rulings at `u` and `s` already read (`meetRulings`, value for value). */
function rawNodeOn(u: number, s: number, r1: Ruling, r2: Ruling): RawNode {
    const m = meetOf(r1, r2);
    return { u, s, v: m.v, t: m.t, sinSq: m.sinSq, side: null, rul: { u, s, r1, r2 } };
}

/** The rulings a node was solved on, when they are still its own. */
function rulingsOf(n: RawNode): { r1: Ruling; r2: Ruling } | null {
    const r = n.rul;
    return r && Object.is(r.u, n.u) && Object.is(r.s, n.s) ? r : null;
}

const within = (x: number, pad: number): boolean => x >= -pad && x <= 1 + pad;
/** Strictly inside both patches: a clipped end is then found to the last bit, not to a slack. */
const isInside = (n: RawNode): boolean => within(n.v, 0) && within(n.t, 0);
const isLive = (n: RawNode): boolean => within(n.v, LIVE_PAD) && within(n.t, LIVE_PAD);
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

function finish(pair: RuledPair, n: RawNode): RuledIntersectionNode {
    const v = clamp01(n.v), t = clamp01(n.t);
    const r = rulingsOf(n);
    return { u: n.u, v, s: n.s, t, point: r ? pointOnRuling(r.r1, v) : railPairPoint(pair.s1, n.u, v) };
}

/** The two surfaces agree at this raw node, to the on-surface band. */
function agrees(pair: RuledPair, n: RawNode): boolean {
    if (!Number.isFinite(n.v) || !Number.isFinite(n.t)) return false;
    const r = rulingsOf(n);
    const p1 = r ? pointOnRuling(r.r1, n.v) : railPairPoint(pair.s1, n.u, n.v);
    const p2 = r ? pointOnRuling(r.r2, n.t) : railPairPoint(pair.s2, n.s, n.t);
    return p1.distanceTo(p2) <= ON_SURFACE_REL * pair.scale;
}

/** The sine of the angle at which the surfaces meet at a node (0 at a singular point of either). */
function meetingSine(pair: RuledPair, n: { u: number; v: number; s: number; t: number }): number {
    const n1 = railPairNormal(pair.s1, n.u, clamp01(n.v));
    const n2 = railPairNormal(pair.s2, n.s, clamp01(n.t));
    return n1.cross(n2).length();
}

function holdFor(a: { u: number; s: number }, b: { u: number; s: number }): 'u' | 's' {
    return Math.abs(b.u - a.u) >= Math.abs(b.s - a.s) ? 'u' : 's';
}

/**
 * A raw point of the span from `a` to `b`, at `lambda ∈ [0, 1]`; `null`
 * when it cannot be solved. `within`: look only between the span's ends
 * in the free parameter (a hair past a side of a patch included), and
 * only where `g` changes sign there; otherwise Newton from the linear
 * guess, inside the span's reach.
 */
function rawOnSpan(
    pair: RuledPair,
    a: { u: number; s: number },
    b: { u: number; s: number },
    hold: 'u' | 's',
    lambda: number,
    within = false,
): RawNode | null {
    const other = hold === 'u' ? 's' : 'u';
    const held = a[hold] + lambda * (b[hold] - a[hold]);
    const guess = a[other] + lambda * (b[other] - a[other]);
    const reach = Math.max(Math.abs(b[other] - a[other]), Math.abs(b[hold] - a[hold]));
    // The two ends are one point to within rounding: there is no span.
    if (reach <= 64 * FLOAT64_EPSILON) return rawNode(pair, a.u, a.s);
    let sol: HeldRoot | null;
    if (within) {
        // A span may end on a side of a patch, where `g` is rounding: its
        // root a hair off that end can fall a hair outside the patch.
        const lo = Math.max(-PARAM_EPS, Math.min(a[other], b[other]) - PARAM_EPS);
        const hi = Math.min(1 + PARAM_EPS, Math.max(a[other], b[other]) + PARAM_EPS);
        sol = solveHeldBracketed(pair, hold, held, guess, lo, hi);
    } else {
        const lo = Math.max(0, Math.min(a[other], b[other]) - reach);
        const hi = Math.min(1, Math.max(a[other], b[other]) + reach);
        sol = solveHeldWith(pair, hold, held, guess, lo, hi);
    }
    if (sol === null) return null;
    return hold === 'u' ? rawNodeOn(held, sol.x, sol.r1, sol.r2) : rawNodeOn(sol.x, held, sol.r1, sol.r2);
}

/** The narrowest window {@link nearestOnSpan} tries, as a fraction of the span's reach. */
const NEAREST_FIRST_WINDOW = 1 / 256;

/**
 * {@link rawOnSpan} by the root nearest the linear guess: a window round
 * the guess, doubled until `g` changes sign across it. Where a ruling of
 * one surface lies in the other (a twisted wall's end ruling on a box
 * face), `g` is zero along that whole ruling, so the span's free
 * parameter has a second root at its end: a bracket between the ends
 * holds both roots and sees no sign change, and Newton's method from the
 * guess can fall onto that ruling. The window finds the span's own root
 * before it reaches the other. Each window's root is offered to `keep`.
 */
function nearestOnSpan(
    pair: RuledPair,
    a: { u: number; s: number },
    b: { u: number; s: number },
    hold: 'u' | 's',
    lambda: number,
    keep: (n: RawNode) => boolean,
): RawNode | null {
    const other = hold === 'u' ? 's' : 'u';
    const held = a[hold] + lambda * (b[hold] - a[hold]);
    const guess = a[other] + lambda * (b[other] - a[other]);
    const reach = Math.max(Math.abs(b[other] - a[other]), Math.abs(b[hold] - a[hold]));
    for (let w = NEAREST_FIRST_WINDOW * reach; w <= reach; w *= 2) {
        const lo = Math.max(-PARAM_EPS, guess - w), hi = Math.min(1 + PARAM_EPS, guess + w);
        const sol = solveHeldBracketed(pair, hold, held, guess, lo, hi);
        if (!sol) continue;
        const node = hold === 'u' ? rawNodeOn(held, sol.x, sol.r1, sol.r2) : rawNodeOn(sol.x, held, sol.r1, sol.r2);
        if (keep(node)) return node;
    }
    return null;
}

/** Steps {@link followSpan} tries, coarse to fine. */
const FOLLOW_STEPS = [8, 64] as const;

/**
 * {@link rawOnSpan} by continuation, for a span the one-shot solve
 * misses: the held parameter is walked from the nearer end of the span
 * to `lambda` in small steps, each solved from the root before it inside
 * a window a few steps wide. Each root is then the span's own branch,
 * where the one-shot solve may see no sign change (the free parameter
 * turns inside the span, so the held line crosses the curve twice, or
 * the span's end sits on a patch side and `g` there is rounding) or land
 * on another root. `null` when no step count follows it.
 */
function followSpan(
    pair: RuledPair,
    a: { u: number; s: number },
    b: { u: number; s: number },
    hold: 'u' | 's',
    lambda: number,
): RawNode | null {
    const other = hold === 'u' ? 's' : 'u';
    const [from, to, mu] = lambda <= 0.5 ? [a, b, lambda] : [b, a, 1 - lambda];
    const dHeld = to[hold] - from[hold], dOther = to[other] - from[other];
    for (const m of FOLLOW_STEPS) {
        const w = 8 * mu * Math.max(Math.abs(dHeld), Math.abs(dOther)) / m + 64 * FLOAT64_EPSILON;
        let x = from[other];
        let sol: HeldRoot | null = null;
        let held = from[hold];
        for (let j = 1; j <= m; j++) {
            held = from[hold] + (mu * j / m) * dHeld;
            const lo = Math.max(-PARAM_EPS, x - w), hi = Math.min(1 + PARAM_EPS, x + w);
            sol = solveHeldBracketed(pair, hold, held, x, lo, hi) ?? solveHeldWith(pair, hold, held, x, lo, hi);
            if (!sol) break;
            x = sol.x;
        }
        if (!sol) continue;
        const node = hold === 'u' ? rawNodeOn(held, sol.x, sol.r1, sol.r2) : rawNodeOn(sol.x, held, sol.r1, sol.r2);
        if (agrees(pair, node)) return node;
    }
    return null;
}

/**
 * The point of the shared curve on one ruling: `hold` names the surface
 * whose ruling parameter is held at `held` (`'u'`: the first surface's,
 * `'s'`: the second's), and the other ruling parameter is solved within
 * `reach` of `guess`. On both surfaces to rounding; `null` when there is
 * no root in that bracket or the point falls outside either patch.
 * @internal
 */
export function solveRuledIntersectionHeld(
    pair: RuledPair, hold: 'u' | 's', held: number, guess: number, reach: number,
): RuledIntersectionNode | null {
    if (pair.parallel) return null;
    const root = solveHeld(pair, hold, held, guess, Math.max(0, guess - reach), Math.min(1, guess + reach));
    if (root === null) return null;
    const raw = hold === 'u' ? rawNode(pair, held, root) : rawNode(pair, root, held);
    if (!within(raw.v, PARAM_EPS) || !within(raw.t, PARAM_EPS) || !agrees(pair, raw)) return null;
    return finish(pair, raw);
}

/**
 * The point of a branch at `lambda ∈ [0, 1]` of the span from `nodes[k]`
 * to `nodes[k + 1]`. It lies on both surfaces to rounding. The answer
 * depends only on the branch and the arguments. Returns `null` when the
 * span cannot be solved there (a branch from {@link traceRuledIntersection}
 * has every span checked at its middle).
 * @internal
 */
export function evaluateRuledIntersectionSpan(
    pair: RuledPair,
    branch: RuledIntersectionBranch,
    k: number,
    lambda: number,
): RuledIntersectionNode | null {
    const a = branch.nodes[k], b = branch.nodes[k + 1];
    const hold = branch.hold[k];
    if (!a || !b || !hold) return null;
    if (lambda <= 0) return { ...a, point: a.point.clone() };
    if (lambda >= 1) return { ...b, point: b.point.clone() };
    if (hold === 'seam') return lambda < 0.5 ? { ...a, point: a.point.clone() } : { ...b, point: b.point.clone() };
    const straight = spanAlongSharedRuling(pair, a, b, lambda, hold === 'ruling'); // a shared ruling is straight: held at a ruling, its point is ill-posed
    if (straight || hold === 'ruling') return straight;
    // Between the span's ends first (where the held parameter turns at an end, the held line meets the curve on both sides of it); then the span's reach; then by continuation from the nearer end; then the root nearest the guess. Never a shared rail's root.
    // Near a node where two branches cross, the held line meets the other
    // branch too, and a solve can land there. The span's own point stays
    // near its nearer end: where the held parameter turns, the point moves
    // like a root of `lambda` (square root at a fold, cube root at an
    // inflection), so a root farther than that is another branch's.
    const near = lambda <= 0.5 ? a : b;
    const reachFromEnd = 4 * a.point.distanceTo(b.point) * Math.cbrt(Math.min(lambda, 1 - lambda)) + ON_SURFACE_REL * pair.scale;
    const onSpan = (n: RawNode): boolean => finish(pair, n).point.distanceTo(near.point) <= reachFromEnd;
    const ok = (n: RawNode | null): n is RawNode =>
        !!n && agrees(pair, n) && !(onSharedRail(pair, n) && !alongSharedRail(pair, a, b)) && onSpan(n);
    let raw = rawOnSpan(pair, a, b, hold, lambda, true);
    if (!ok(raw)) raw = rawOnSpan(pair, a, b, hold, lambda);
    if (!ok(raw)) raw = followSpan(pair, a, b, hold, lambda);
    if (!ok(raw)) raw = nearestOnSpan(pair, a, b, hold, lambda, ok);
    if (!ok(raw)) return null;
    const node = finish(pair, raw);
    // A root a hair past a side of a patch (see `rawOnSpan`) is on that side.
    node.u = clamp01(node.u);
    node.s = clamp01(node.s);
    return node;
}

// ── The trace at one resolution ──────────────────────────────────────

interface RawBranch {
    nodes: RawNode[];
    /** End descriptors of an open branch, first then last. */
    ends: [RuledIntersectionEnd, RuledIntersectionEnd] | null;
    closed: boolean;
    /** Index pairs `(k, k + 1)` that are seam joins. */
    seams: Set<number>;
}

interface LevelTrace {
    branches: RawBranch[];
    /** The trace is not trustworthy at this resolution. */
    unsettled: boolean;
    /** A place where the surfaces meet too nearly tangent. */
    tangentAt: RawNode | null;
}

function traceAt(pair: RuledPair, n: number): LevelTrace {
    const n1 = n + 1;
    const out: LevelTrace = { branches: [], unsettled: false, tangentAt: null };

    // `g` on the grid. A closed band's last column (row) is its first.
    const uOf = (i: number): number => (pair.closed1 && i === n ? 0 : i / n);
    const sOf = (j: number): number => (pair.closed2 && j === n ? 0 : j / n);
    const grid = new Float64Array(n1 * n1);
    // Each ruling read once (value for value `ruledPairResidual`).
    const r1s = Array.from({ length: n1 }, (_, i) => rulingOf(pair.s1, uOf(i)));
    const r2s = Array.from({ length: n1 }, (_, j) => rulingOf(pair.s2, sOf(j)));
    for (let j = 0; j < n1; j++) {
        for (let i = 0; i < n1; i++) grid[j * n1 + i] = residualOf(pair, r1s[i], r2s[j]);
    }
    const at = (i: number, j: number): number => grid[j * n1 + i];

    // One exact crossing per grid edge with a sign change. Keys: an edge
    // running in `u` from node (i, j) is `2·(j·n1 + i)`, one running in
    // `s` is that plus one.
    const crossings = new Map<number, RawNode>();
    const crossingU = (i: number, j: number): number | null => {
        if (positive(at(i, j)) === positive(at(i + 1, j))) return null;
        const key = 2 * (j * n1 + i);
        if (!crossings.has(key)) {
            const sEval = sOf(j);
            // The last cell of a closed band ends at `u = 1`, which is `u = 0` again.
            const hi = (i + 1) / n;
            const g = heldResidual(pair, 's', sEval).f;
            const u = bisect((x) => g(x === 1 && pair.closed1 ? 0 : x), i / n, at(i, j), hi);
            const node = rawNode(pair, u, j / n, u === 1 && pair.closed1 ? 0 : u, sEval);
            if (j === 0) node.side = { kind: 'end-ruling', surface: 1, at: 0 };
            else if (j === n) node.side = { kind: 'end-ruling', surface: 1, at: 1 };
            crossings.set(key, node);
        }
        return key;
    };
    const crossingS = (i: number, j: number): number | null => {
        if (positive(at(i, j)) === positive(at(i, j + 1))) return null;
        const key = 2 * (j * n1 + i) + 1;
        if (!crossings.has(key)) {
            const uEval = uOf(i);
            const hi = (j + 1) / n;
            const g = heldResidual(pair, 'u', uEval).f;
            const s = bisect((x) => g(x === 1 && pair.closed2 ? 0 : x), j / n, at(i, j), hi);
            const node = rawNode(pair, i / n, s, uEval, s === 1 && pair.closed2 ? 0 : s);
            if (i === 0) node.side = { kind: 'end-ruling', surface: 0, at: 0 };
            else if (i === n) node.side = { kind: 'end-ruling', surface: 0, at: 1 };
            crossings.set(key, node);
        }
        return key;
    };

    // Link the two crossings of each cell.
    const links = new Map<number, number[]>();
    const link = (a: number, b: number): void => {
        (links.get(a) ?? links.set(a, []).get(a)!).push(b);
        (links.get(b) ?? links.set(b, []).get(b)!).push(a);
    };
    for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
            const keys: number[] = [];
            for (const k of [crossingU(i, j), crossingS(i + 1, j), crossingU(i, j + 1), crossingS(i, j)]) {
                if (k !== null) keys.push(k);
            }
            if (keys.length === 2) link(keys[0], keys[1]);
            else if (keys.length === 4) {
                // A saddle: which pairs join is not decided by the corner
                // signs. It matters only if the curve is near the patch here.
                const live = keys.map((k) => crossings.get(k)!).filter(isLive);
                if (live.length > 0) {
                    out.unsettled = true;
                    for (const node of live) {
                        if (!out.tangentAt && meetingSine(pair, node) < WATCH_SIN) out.tangentAt = node;
                    }
                }
            }
        }
    }

    // Chain the links into polylines: open chains first, then loops.
    const visited = new Set<number>();
    const chains: Array<{ nodes: RawNode[]; loop: boolean }> = [];
    const walk = (start: number, loop: boolean): void => {
        const nodes: RawNode[] = [];
        let prev = -1, cur = start;
        for (let guard = 0; guard <= crossings.size; guard++) {
            visited.add(cur);
            nodes.push(crossings.get(cur)!);
            const next = (links.get(cur) ?? []).find((k) => k !== prev && !visited.has(k));
            if (next === undefined) break;
            prev = cur;
            cur = next;
        }
        chains.push({ nodes, loop });
    };
    const keys = [...links.keys()].sort((a, b) => a - b);
    for (const k of keys) if (!visited.has(k) && links.get(k)!.length === 1) walk(k, false);
    for (const k of keys) if (!visited.has(k)) walk(k, true);

    // Clip each chain to `v, t ∈ [0, 1]`.
    const clipEnd = (inside: RawNode, outside: RawNode): { node: RawNode; end: RuledIntersectionEnd } | null => {
        const hold = holdFor(inside, outside);
        let lo = 0, hi = 1, last = inside;
        for (let k = 0; k < 200; k++) {
            const m = 0.5 * (lo + hi);
            if (m === lo || m === hi) break;
            const node = rawOnSpan(pair, inside, outside, hold, m);
            if (node && isInside(node) && agrees(pair, node)) { lo = m; last = node; } else hi = m;
        }
        // Which bound did it reach?
        const bounds: Array<{ d: number; end: RuledIntersectionEnd; set: (x: RawNode) => void }> = [
            { d: Math.abs(last.v), end: { kind: 'rail', surface: 0, rail: 'A' }, set: (x) => { x.v = 0; } },
            { d: Math.abs(1 - last.v), end: { kind: 'rail', surface: 0, rail: 'B' }, set: (x) => { x.v = 1; } },
            { d: Math.abs(last.t), end: { kind: 'rail', surface: 1, rail: 'A' }, set: (x) => { x.t = 0; } },
            { d: Math.abs(1 - last.t), end: { kind: 'rail', surface: 1, rail: 'B' }, set: (x) => { x.t = 1; } },
        ];
        bounds.sort((a, b) => a.d - b.d);
        if (!(bounds[0].d <= Math.sqrt(PARAM_EPS))) return null;
        const node = { ...last, side: null };
        bounds[0].set(node);
        return { node, end: bounds[0].end };
    };

    for (const chain of chains) {
        let nodes = chain.nodes;
        const inside = nodes.map(isInside);
        if (!inside.some(Boolean)) continue;
        if (chain.loop && inside.every(Boolean)) {
            out.branches.push({ nodes: [...nodes, nodes[0]], ends: null, closed: true, seams: new Set() });
            continue;
        }
        if (chain.loop) {
            // Start the walk at an outside node, so no run wraps round.
            const k0 = inside.indexOf(false);
            nodes = [...nodes.slice(k0), ...nodes.slice(0, k0), nodes[k0]];
        }
        const flags = nodes.map(isInside);
        let run: RawNode[] = [];
        let startEnd: RuledIntersectionEnd | null = null;
        const close = (endEnd: RuledIntersectionEnd | null): void => {
            if (run.length >= 2 && startEnd && endEnd) {
                out.branches.push({ nodes: run, ends: [startEnd, endEnd], closed: false, seams: new Set() });
            } else if (run.length >= 2) out.unsettled = true;
            run = [];
            startEnd = null;
        };
        // A grid node can sit on a rail itself (the curve reaches the rail
        // exactly on a grid line). The clipped end is then that node: it
        // takes the node's place, with no zero-length span between them.
        const same = (p: RawNode, q: RawNode): boolean =>
            Math.abs(p.u - q.u) <= PARAM_EPS && Math.abs(p.s - q.s) <= PARAM_EPS;
        for (let k = 0; k < nodes.length; k++) {
            if (!flags[k]) continue;
            let replaced = false;
            if (run.length === 0) {
                if (k === 0) startEnd = nodes[k].side;
                else {
                    const c = clipEnd(nodes[k], nodes[k - 1]);
                    if (c) {
                        run.push(c.node);
                        startEnd = c.end;
                        replaced = same(c.node, nodes[k]);
                    } else out.unsettled = true;
                }
            }
            if (!replaced) run.push(nodes[k]);
            if (k === nodes.length - 1) close(nodes[k].side);
            else if (!flags[k + 1]) {
                const c = clipEnd(nodes[k], nodes[k + 1]);
                if (c) {
                    if (same(c.node, run[run.length - 1])) run[run.length - 1] = c.node;
                    else run.push(c.node);
                    close(c.end);
                } else { out.unsettled = true; close(null); }
            }
        }
    }

    // Join across the seam of a closed band: `u = 1` is `u = 0` again.
    const joinSeam = (surface: 0 | 1): void => {
        const key: 'u' | 's' = surface === 0 ? 's' : 'u';
        const along: 'v' | 't' = surface === 0 ? 'v' : 't';
        const isSeamEnd = (e: RuledIntersectionEnd, at: 0 | 1): boolean =>
            e.kind === 'end-ruling' && e.surface === surface && e.at === at;
        for (let guard = 0; guard <= out.branches.length * 2 + 2; guard++) {
            let joined = false;
            for (const a of out.branches) {
                if (a.closed || !a.ends) continue;
                // Orient `a` to END on the seam's `1` side.
                if (!isSeamEnd(a.ends[1], 1)) {
                    if (!isSeamEnd(a.ends[0], 1)) continue;
                    reverseRaw(a);
                }
                const tail = a.nodes[a.nodes.length - 1];
                const b = out.branches.find((c) => !c.closed && c.ends !== null
                    && (isSeamEnd(c.ends[0], 0) || isSeamEnd(c.ends[1], 0))
                    && (() => {
                        const head = isSeamEnd(c.ends![0], 0) ? c.nodes[0] : c.nodes[c.nodes.length - 1];
                        return Math.abs(head[key] - tail[key]) <= PARAM_EPS && Math.abs(head[along] - tail[along]) <= PARAM_EPS;
                    })());
                if (!b) continue;
                if (b === a) {
                    // Its own two ends meet across the seam: a closed loop.
                    if (!isSeamEnd(a.ends[0], 0)) continue;
                    a.closed = true;
                    a.ends = null;
                } else {
                    if (!isSeamEnd(b.ends![0], 0)) reverseRaw(b);
                    const offset = a.nodes.length;
                    a.seams.add(offset - 1);
                    for (const k of b.seams) a.seams.add(k + offset);
                    a.nodes = [...a.nodes, ...b.nodes];
                    a.ends = [a.ends[0], b.ends![1]];
                    out.branches.splice(out.branches.indexOf(b), 1);
                }
                joined = true;
                break;
            }
            if (!joined) break;
        }
    };
    if (pair.closed1) joinSeam(0);
    if (pair.closed2) joinSeam(1);
    // A closed band has no end ruling: an end left on its seam found no partner.
    for (const br of out.branches) {
        for (const e of br.ends ?? []) {
            if (e.kind === 'end-ruling' && (e.surface === 0 ? pair.closed1 : pair.closed2)) out.unsettled = true;
        }
    }

    // Every span must be solvable at its middle, and the surfaces must
    // meet well everywhere on the curve.
    for (const br of out.branches) {
        for (let k = 0; k < br.nodes.length; k++) {
            const sine = meetingSine(pair, br.nodes[k]);
            if (sine < NEAR_TANGENT_SIN) { out.tangentAt = br.nodes[k]; return out; }
            if (k === br.nodes.length - 1 || br.seams.has(k)) continue;
            const a = br.nodes[k], b = br.nodes[k + 1];
            const hold = holdFor(a, b);
            const watch = sine < WATCH_SIN || meetingSine(pair, b) < WATCH_SIN;
            for (const lambda of watch ? [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875] : [0.5]) {
                const mid = rawOnSpan(pair, a, b, hold, lambda);
                if (!mid || !agrees(pair, mid)) { out.unsettled = true; continue; }
                if (meetingSine(pair, mid) < NEAR_TANGENT_SIN) { out.tangentAt = mid; return out; }
            }
        }
    }
    return out;
}

function reverseRaw(b: RawBranch): void {
    const last = b.nodes.length - 1;
    b.nodes.reverse();
    b.seams = new Set([...b.seams].map((k) => last - 1 - k));
    if (b.ends) b.ends = [b.ends[1], b.ends[0]];
}

const endLabel = (e: RuledIntersectionEnd): string =>
    (e.kind === 'rail' ? `rail${e.surface}${e.rail}` : `ruling${e.surface}${e.at}`);

/** What two resolutions must agree on: how many branches, which are closed, and how each open one ends. */
function signature(level: LevelTrace): string {
    return level.branches
        .map((b) => (b.closed || !b.ends ? 'closed' : [endLabel(b.ends[0]), endLabel(b.ends[1])].sort().join('~')))
        .sort()
        .join('|');
}

function finishBranch(pair: RuledPair, raw: RawBranch): RuledIntersectionBranch {
    // An open branch runs from its lexicographically smaller `(u, s)` end.
    if (!raw.closed) {
        const a = raw.nodes[0], b = raw.nodes[raw.nodes.length - 1];
        if (a.u > b.u || (a.u === b.u && a.s > b.s)) reverseRaw(raw);
    }
    const nodes = raw.nodes.map((nd) => finish(pair, nd));
    const hold: RuledIntersectionHold[] = [];
    for (let k = 0; k + 1 < raw.nodes.length; k++) {
        hold.push(raw.seams.has(k) ? 'seam' : holdFor(raw.nodes[k], raw.nodes[k + 1]));
    }
    return { kind: 'curve', nodes, hold, closed: raw.closed, ends: raw.closed ? null : raw.ends };
}

const firstKey = (b: RuledIntersectionBranch): [number, number] => {
    let u = Infinity, s = Infinity;
    for (const nd of b.nodes) if (nd.u < u || (nd.u === u && nd.s < s)) { u = nd.u; s = nd.s; }
    return [u, s];
};

function sortBranches(branches: RuledIntersectionBranch[]): RuledIntersectionBranch[] {
    return branches
        .map((b) => ({ b, key: firstKey(b) }))
        .sort((x, y) => x.key[0] - y.key[0] || x.key[1] - y.key[1])
        .map((x) => x.b);
}

// ── The trace ────────────────────────────────────────────────────────

/**
 * Every branch of the curve two rail-pair surfaces share, inside both
 * patches. Refusals are returned (see the module header for the cases
 * and the limits).
 * @internal
 */
export function traceRuledIntersection(
    s1: RailPairValue, s2: RailPairValue, stats?: { residuals: number },
): RuledIntersectionResult {
    const pair = prepareRuledPair(s1, s2);
    if (stats) pair.stats = stats;
    const overlap = overlapPoint(pair);
    if (overlap) {
        return {
            kind: 'refused',
            reason: 'coincident-surfaces',
            message: 'The two surfaces lie on each other over an area, so they share no single curve.',
            at: overlap,
        };
    }
    if (pair.parallel) return traceParallel(pair);
    if (commonApex(s1, s2)) return { kind: 'curves', branches: [], resolution: 0 };

    const tangent = (node: RawNode): RuledIntersectionResult => ({
        kind: 'refused',
        reason: 'near-tangent',
        message: 'The two surfaces meet almost tangent to each other somewhere along their shared curve.',
        at: railPairPoint(pair.s1, node.u, clamp01(node.v)),
    });
    let previous: LevelTrace | null = null;
    let last: LevelTrace | null = null;
    for (const n of LEVELS) {
        const level = traceAt(pair, n);
        last = level;
        if (level.tangentAt && !level.unsettled) return tangent(level.tangentAt);
        if (!level.unsettled && previous && !previous.unsettled && signature(previous) === signature(level)) {
            return {
                kind: 'curves',
                branches: sortBranches(level.branches.map((b) => finishBranch(pair, b))),
                resolution: n,
            };
        }
        previous = level;
    }
    if (last?.tangentAt) return tangent(last.tangentAt);
    return {
        kind: 'refused',
        reason: 'unresolved-topology',
        message: 'The shared curve of the two surfaces could not be traced reliably.',
        at: null,
    };
}

/**
 * A point of the shared curve near `p` (a faceted cut vertex, say): `p`
 * is dropped onto each surface, and `g = 0` is solved from there with
 * the better-conditioned ruling parameter held. The result is on both
 * surfaces to rounding; it is near `p`, not the closest point to it. A
 * result within `railSurfaceParam` of a patch edge is clamped onto it.
 * `null` when no point of the curve inside both patches is found within
 * `maxDistance` of `p`, or the pair's rulings are parallel everywhere.
 * @internal
 */
export function projectToRuledIntersection(
    pair: RuledPair, p: Vector3, maxDistance: number,
): RuledIntersectionNode | null {
    const raw = projectRaw(pair, p, maxDistance, PARAM_EPS);
    return raw ? finish(pair, raw) : null;
}

/**
 * Is there a point of the shared curve near `p` that lies just PAST a
 * rail of one of the patches? A faceted cut reaches a chord's sagitta
 * further than the true one, so the last facet vertex before a rim can
 * have its curve point beyond the rim. Such a vertex has no image of its
 * own; the caller places it between its neighbors on the curve.
 * @internal
 */
export function ruledIntersectionRunsPastPatch(pair: RuledPair, p: Vector3, maxDistance: number): boolean {
    return projectRaw(pair, p, maxDistance, PARAM_EPS) === null
        && projectRaw(pair, p, maxDistance, LIVE_PAD) !== null;
}

/**
 * {@link projectToRuledIntersection} before clamping: the curve point may
 * lie up to `pad` outside either patch along its ruling (the curve does
 * not stop at a rail; the patch does).
 */
function projectRaw(pair: RuledPair, p: Vector3, maxDistance: number, pad: number): RawNode | null {
    if (pair.parallel) return null;
    const q1 = projectToRailPair(pair.s1, p);
    const q2 = projectToRailPair(pair.s2, p);
    const { gu, gs } = ruledPairGradient(pair, q1.u, q2.u);
    const order: Array<'u' | 's'> = Math.abs(gs) >= Math.abs(gu) ? ['u', 's'] : ['s', 'u'];
    for (const hold of order) {
        const held = hold === 'u' ? q1.u : q2.u;
        const guess = hold === 'u' ? q2.u : q1.u;
        const root = solveHeld(pair, hold, held, guess, Math.max(0, guess - LIVE_PAD), Math.min(1, guess + LIVE_PAD));
        if (root === null) continue;
        const raw = hold === 'u' ? rawNode(pair, held, root) : rawNode(pair, root, held);
        if (!within(raw.v, pad) || !within(raw.t, pad) || !agrees(pair, raw)) continue;
        if (railPairPoint(pair.s1, raw.u, raw.v).distanceTo(p) <= maxDistance) return raw;
    }
    return null;
}

/**
 * The sine of the angle at which the two surfaces meet at a point of
 * their curve (0 where either surface is singular). Under
 * `ruledIntersectionNearTangentSin` the curve is ill-conditioned there.
 * @internal
 */
export function ruledIntersectionMeetingSine(
    pair: RuledPair, node: { u: number; v: number; s: number; t: number },
): number {
    return meetingSine(pair, node);
}

/**
 * The point where the shared curve crosses a plane, near `p`: the point
 * three surfaces have in common (two rail pairs and a flat face). `p` is
 * first put on the curve ({@link projectToRuledIntersection}); the curve
 * is then followed, by the secant method in its held ruling parameter,
 * to the plane. `null` when no such point is found within `maxDistance`
 * of `p`, or the curve runs (nearly) in the plane there.
 * @internal
 */
export function projectToRuledIntersectionOnPlane(
    pair: RuledPair,
    p: Vector3,
    plane: { normal: Vector3; point: Vector3 },
    maxDistance: number,
): RuledIntersectionNode | null {
    // The plane is often a cap, whose rim is a rail: the curve point
    // nearest `p` may then lie just past the rail, outside the patch.
    const start = projectRaw(pair, p, maxDistance, LIVE_PAD);
    if (!start) return null;
    const { gu, gs } = ruledPairGradient(pair, start.u, start.s);
    const hold: 'u' | 's' = Math.abs(gs) >= Math.abs(gu) ? 'u' : 's';
    const other = hold === 'u' ? 's' : 'u';
    const tol = ON_SURFACE_REL * pair.scale * FLOAT64_EPSILON / PARAM_EPS;
    let guess = start[other];
    const at = (w: number): { raw: RawNode; f: number } | null => {
        if (w < 0 || w > 1) return null;
        const root = solveHeld(pair, hold, w, guess, Math.max(0, guess - LIVE_PAD), Math.min(1, guess + LIVE_PAD));
        if (root === null) return null;
        const raw = hold === 'u' ? rawNode(pair, w, root) : rawNode(pair, root, w);
        if (!agrees(pair, raw)) return null;
        guess = root;
        const q = railPairPoint(pair.s1, raw.u, raw.v);
        return { raw, f: plane.normal.dot(q.sub(plane.point)) };
    };
    let w0 = start[hold];
    let a = at(w0);
    if (!a) return null;
    // A second point a small step along, to start the secant.
    const step = Math.sqrt(PARAM_EPS);
    let w1 = w0 + (w0 + step <= 1 ? step : -step);
    let b = at(w1);
    if (!b) return null;
    for (let it = 0; it < 60; it++) {
        if (Math.abs(b.f) <= tol) break;
        const df = b.f - a.f;
        // A secant that no longer moves has met the plane to rounding (far
        // from the origin `f` cannot get below the coordinates' last bit):
        // the acceptance test below decides (ADR-108 K4, found on a raised
        // circle's rim at building scale).
        if (df === 0) break;
        const w2 = Math.min(1, Math.max(0, w1 - b.f * (w1 - w0) / df));
        if (w2 === w1) break;
        const c = at(w2);
        if (!c) return null;
        w0 = w1; a = b;
        w1 = w2; b = c;
    }
    if (!(Math.abs(b.f) <= Math.sqrt(tol * ON_SURFACE_REL * pair.scale))) return null;
    if (!within(b.raw.v, PARAM_EPS) || !within(b.raw.t, PARAM_EPS)) return null;
    const node = finish(pair, b.raw);
    return node.point.distanceTo(p) <= maxDistance ? node : null;
}
