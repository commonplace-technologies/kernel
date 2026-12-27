/**
 * The curve × curve solver's kept points (`CurveIntersectionSolver.ts`).
 * @internal
 */
import type { Vector3 } from './linear';
import type { EdgeCurve } from '../half-edge/EdgeCurve';

/**
 * Points a curve read only by evaluation keeps across solves, per curve
 * object. The imprint asks one such curve against every edge of a face's
 * loops (`Imprint.cutsOf`), and each solve starts from the same pieces,
 * so it reads the same parameters again: on ABC 00069438's carve, a
 * ruled × ruled `surface-intersection` curve against each loop edge, each
 * point a Newton solve on both rulings. The evaluators are functions of
 * the curve's value and `t` alone, so a kept point is the point a fresh
 * read would give.
 * @internal
 */
export const SAMPLED_MEMO_POINTS = 4096;
const CURVE_MEMOS = new WeakMap<EdgeCurve, Map<number, Vector3>>();

/**
 * The kept points of `curve`, by parameter.
 * @internal
 */
export function curveMemo(curve: EdgeCurve): Map<number, Vector3> {
    let m = CURVE_MEMOS.get(curve);
    if (!m) { m = new Map(); CURVE_MEMOS.set(curve, m); }
    return m;
}

const CURVE_PIECES = new WeakMap<EdgeCurve, readonly unknown[]>();

/**
 * The curve's first pieces, built once per curve object (`make`) and
 * handed back after: the same pieces every solve starts from, each a
 * function of the curve's value alone. The solver only reads them.
 * @internal
 */
export function curvePieces<P>(curve: EdgeCurve, make: () => P[]): readonly P[] {
    let kept = CURVE_PIECES.get(curve) as readonly P[] | undefined;
    if (!kept) { kept = make(); CURVE_PIECES.set(curve, kept); }
    return kept;
}

/**
 * Points a sampled curve (a surface or patch intersection, a row edge,
 * each point a solve of its own on the surfaces) computes, and the count
 * past which the solve now running gives up ({@link withSampledBudget}).
 */
let pointsComputed = 0, pointsLimit = Infinity;

/**
 * Thrown when a sampled curve computes a point past the budget of the
 * solve now running ({@link withSampledBudget}).
 * @internal
 */
export class SampledEvaluationsSpent extends Error {}

/**
 * `run`, with at most `points` new points computed by sampled curves
 * inside it; past that, the next point throws
 * {@link SampledEvaluationsSpent}. Budgets nest: the tighter one holds.
 * @internal
 */
export function withSampledBudget<T>(points: number, run: () => T): T {
    const saved = pointsLimit;
    pointsLimit = Math.min(saved, pointsComputed + points);
    try { return run(); } finally { pointsLimit = saved; }
}

/**
 * `run()` within a budget of `points` ({@link withSampledBudget}), or
 * `null` once it spends it.
 * @internal
 */
export function withinSampledBudget<T>(points: number, run: () => T): T | null {
    try { return withSampledBudget(points, run); } catch (err) {
        if (err instanceof SampledEvaluationsSpent) return null;
        throw err;
    }
}

/**
 * `evalAt`, counted against the budget of the solve now running.
 * @internal
 */
export function countedEvaluator<P>(evalAt: (t: number) => P): (t: number) => P {
    return (t) => {
        if (++pointsComputed > pointsLimit) throw new SampledEvaluationsSpent();
        return evalAt(t);
    };
}

/**
 * Points sampled curves may compute in the first resolution of a crossing
 * solve that already knows a stretch the two curves share; each finer
 * resolution may take four times the last (a chord's sag goes with the
 * square of its length, and each resolution is 16 times flatter).
 * Crossings outside the stretch take a few thousand at first; curves lying
 * almost along each other past the stretch seed a Newton–Raphson
 * refinement from every pair of pieces, hundreds of thousands at the
 * first resolution (fuzz hunt bucket hang-verbs-revolve-push, run 101:
 * one push's union ran past 15 minutes). Past it the pair is
 * `unresolved-topology`.
 * @internal
 */
export const STRETCH_LEVEL_POINTS = 50_000;
