/**
 * A right cylinder's rail pair as two circles. A wall drawn square to its
 * axis and cut aslant at one end (a Boolean's slanted floor) has one rail
 * an ellipse, the plane's section, and the other a circle; the surface is
 * the same cylinder as the one between two circles, which the sweep of an
 * Offset reads (`TrimmedRailSweepPlan`). The circle that stands in for
 * the ellipse lies square to the axis at the ellipse's far reach, so the
 * pair spans the whole face.
 */
import { Vector3 } from '../math/linear';
import { hypot2 } from '../math/hypot';
import { railPairPoint, railPoint, type RailCurveValue, type RailPairValue } from '../math/RailPairEval';

/** Sample rulings along `u` that must lie on the cylinder. */
const CHECKS = 12;

/**
 * `rails` as two circles of one right cylinder, or `null` when they are
 * not a circle and an ellipse (or two circles) on one (within `tol`).
 * @internal
 */
export function railPairAsCircles(rails: RailPairValue, tol: number): RailPairValue | null {
    const a = rails.railA, b = rails.railB;
    if (a.type === 'arc' && b.type === 'arc') return rails;
    const circle = a.type === 'arc' ? a : b.type === 'arc' ? b : null;
    const other = circle === a ? b : a;
    if (!circle || other.type !== 'ellipse') return null;
    const axis = circle.normal.clone().normalize();
    // On the cylinder: radius `r` from the axis line through the circle's center.
    const off = (p: Vector3): number => {
        const q = new Vector3().subVectors(p, circle.center);
        return Math.abs(q.addScaledVector(axis, -q.dot(axis)).length() - circle.radius);
    };
    for (let i = 0; i <= CHECKS; i++) {
        const u = i / CHECKS;
        // The rulings, not only the ends: a twisted pair is no cylinder.
        if (off(railPoint(other, u)) > tol || off(railPairPoint(rails, u, 0.5)) > tol) return null;
        const along = new Vector3().subVectors(railPairPoint(rails, u, 1), railPairPoint(rails, u, 0));
        if (along.clone().addScaledVector(axis, -along.dot(axis)).length() > tol) return null;
    }
    // The ellipse's reach along the axis from the circle's plane.
    const z = new Vector3().subVectors(other.center, circle.center).dot(axis);
    const reach = hypot2(other.axisU.dot(axis), other.axisV.dot(axis));
    const far = Math.abs(z + reach) > Math.abs(z - reach) ? z + reach : z - reach;
    const stand: RailCurveValue = { ...circle, center: circle.center.clone().addScaledVector(axis, far) };
    return circle === a ? { ...rails, railB: stand } : { ...rails, railA: stand };
}
