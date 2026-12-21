/**
 * ADR-106 D6 — where the curve two ruled surfaces share crosses itself.
 *
 * Two ruled surfaces meet where a ruling of each lies in one plane with a
 * ruling of the other: `g(u, s) = 0` ({@link ruledPairResidual}). Where
 * the surfaces touch, the curve they share crosses itself (two cylinders
 * of one radius whose axes cross meet in two ellipses, crossing at the
 * two points where the walls are tangent). There `g` has a saddle on its
 * zero set: `g = 0` and `∇g = 0`. A cut vertex of the BSP re-fit that the
 * curve's branches meet at belongs at that point, not at the point of
 * one branch nearest the facets' corner, which near a tangency can be far
 * along the branch from it (the facets' error there is tangential).
 * @internal
 */
import type { Vector3 } from './linear';
import { railPairPoint } from './RailPairEval';
import { type RuledPair, meetRulings, ruledPairGradient, ruledPairResidual } from './RuledRuledIntersection';
import { CENTRAL_DIFFERENCE_STEP, FLOAT64_EPSILON, PARAM_RESOLUTION } from './tolerances/basis';

/** A Newton step longer than this (a tenth of the patch, in rail parameter) has left the crossing's basin. */
const MAX_STEP = 0.1;

/** Newton steps on `∇g`. */
const MAX_STEPS = 40;

/** Central-difference step for `∇g`'s derivatives, in rail parameter. */
const DIFF_STEP = CENTRAL_DIFFERENCE_STEP;

/** Rounding of `g` and of the two rulings' meeting point, per unit of the patches' size (cubed for `g`). */
const ON_CURVE_ROUNDING = 1024 * FLOAT64_EPSILON;

/**
 * The self-crossing of `pair`'s shared curve nearest the parameters
 * `(u, s)`, with the ruling parameters `(v, t)` and the point; `null`
 * when Newton on `∇g` does not settle, `g` is not zero there (an extremum
 * of `g` off the curve), or the point is off either patch.
 * @internal
 */
export function ruledIntersectionCrossing(
    pair: RuledPair, u0: number, s0: number,
): { u: number; v: number; s: number; t: number; point: Vector3 } | null {
    let u = u0, s = s0;
    const h = DIFF_STEP;
    for (let i = 0; ; i++) {
        if (i >= MAX_STEPS) return null;
        const g0 = ruledPairGradient(pair, u, s);
        const gu1 = ruledPairGradient(pair, u + h, s), gu2 = ruledPairGradient(pair, u - h, s);
        const gs1 = ruledPairGradient(pair, u, s + h), gs2 = ruledPairGradient(pair, u, s - h);
        const huu = (gu1.gu - gu2.gu) / (2 * h);
        const hus = 0.5 * ((gu1.gs - gu2.gs) + (gs1.gu - gs2.gu)) / (2 * h);
        const hss = (gs1.gs - gs2.gs) / (2 * h);
        const det = huu * hss - hus * hus;
        if (!(Math.abs(det) > 0)) return null;
        const du = -(hss * g0.gu - hus * g0.gs) / det;
        const ds = -(huu * g0.gs - hus * g0.gu) / det;
        if (!(Math.abs(du) <= MAX_STEP && Math.abs(ds) <= MAX_STEP)) return null;
        u += du;
        s += ds;
        if (Math.abs(du) + Math.abs(ds) <= 64 * FLOAT64_EPSILON) break;
    }
    if (pair.closed1) u -= Math.floor(u);
    if (pair.closed2) s -= Math.floor(s);
    const inside = (x: number): boolean => x >= -PARAM_RESOLUTION && x <= 1 + PARAM_RESOLUTION;
    if (!inside(u) || !inside(s)) return null;
    const meet = meetRulings(pair, u, s);
    if (!Number.isFinite(meet.v) || !inside(meet.v) || !inside(meet.t)) return null;
    // `g` is a triple product of three vectors of the patches' size: zero
    // on the curve to the rounding of that.
    const g = Math.abs(ruledPairResidual(pair, u, s));
    if (!(g <= ON_CURVE_ROUNDING * pair.scale ** 3)) return null;
    const point = railPairPoint(pair.s1, u, meet.v);
    const other = railPairPoint(pair.s2, s, meet.t);
    if (!(point.distanceTo(other) <= ON_CURVE_ROUNDING * pair.scale)) return null;
    return { u, v: meet.v, s, t: meet.t, point };
}
