/**
 * A point's `(u, v)` on a rail pair, read on the side of a closed band's
 * seam that a walk along a loop comes from.
 */
import type { Vector3 } from '../math/linear';
import type { UvPoint } from '../math/RuledStripTrim';
import { LINEAR_REL } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import { projectToRailPair, railPairIsClosed, railPairPoint, railPairScale, type RailPairValue } from '../math/RailPairSurface';

/**
 * How far from the seam ruling a point is still read on it, in
 * `railPairScale` lengths: the weld (`LINEAR_REL`), the least distance a
 * vertex kept apart from the seam's own vertex can be from it, plus the
 * band a cut's end is snapped within (`imprintEndSnapRel`). A cut across
 * a cone's base circle ended 3.7e-6 past the seam on a 3.4-long cone
 * (1.1 bands), and was read a whole turn away; the old box-diagonal scale
 * let it through only in frames where the box was bigger.
 */
const SEAM_REACH_REL = LINEAR_REL + TOLERANCES.imprintEndSnapRel;

/**
 * The foot of `p` on `rails`, found from `prev` (the point before it on
 * a walk), on `prev`'s side of a closed band's seam when `p` lies on the
 * seam ruling within {@link SEAM_REACH_REL}. The foot itself is exact: a
 * point a rounding past the seam (a cut's end 3e-7 below a jittered
 * cylinder's seam ruling) is at `u ≈ 1` while the walk arrives at `u ≈ 0`,
 * and that jump turned a whole wall's loop into a sliver one cell wide
 * (run-45 hunt, a box united with a cylinder whose axis lay along a box
 * edge: the wall measured 1e-6 in one order, 1.57 in the other).
 * @internal
 */
export function footOnWalkSide(rails: RailPairValue, p: Vector3, prev: UvPoint): UvPoint {
    const r = projectToRailPair(rails, p, { u: prev[0], v: prev[1] });
    if (Math.abs(r.u - prev[0]) <= 0.5) return [r.u, r.v];
    const tol = SEAM_REACH_REL * railPairScale(rails);
    const side = prev[0] < 0.5 ? 0 : 1;
    if (!railPairIsClosed(rails, tol) || railPairPoint(rails, side, r.v).distanceTo(p) > tol) return [r.u, r.v];
    return [side, r.v];
}
