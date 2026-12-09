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
