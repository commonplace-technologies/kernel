/**
 * An imprinted ellipse's ends put on the vertices it joins, where they
 * miss them by a hair: the ellipse counterpart of `ArcOntoEnds`.
 *
 * Two faces crossing the same curved wall take one crossing ellipse, and
 * each face's copy is put between its own end vertices. Where one end
 * landed on a vertex already there (a box corner the ellipse passes
 * within 5e-8 of) and the other face's copy ended on a vertex made at the
 * solved point, the shared curve missed the first copy's vertex by more
 * than the curve-end check allows (fuzz hunt bucket b23d14feb3): hidden
 * while both copies shared one curve object, found once a save or an
 * undo gave each its own.
 *
 * The fit keeps the curve's parameters (`startAngle`, `sweepAngle`) and
 * moves `center`, `axisU` and `axisV` by the least change (in the sum of
 * squares) that puts the two ends on the vertices: each coordinate of
 * the point at angle θ is linear in (1, cos θ, sin θ), so the change is
 * the minimum-norm solution of two linear conditions (the Moore-Penrose
 * pseudoinverse of a 2 × 3 system). `axisU` and `axisV` are conjugate
 * semi-diameters (`EllipseCurve`), so the result is still an ellipse.
 */
import type { Vector3 } from '../math/linear';
import type { EllipseCurve } from './EdgeCurve';
import { ellipseMajorRadius, pointOnEllipse } from '../math/EllipseMath';
import { ARC_END_ANGLE_HAIR } from '../math/tolerances/halfEdge';
import * as libm from '../math/fdlibm';

/**
 * `curve` through `a` and `b` (in either order), or `curve` itself when the
 * ends are already on them, when either misses by more than a hair (an
 * angle of `ARC_END_ANGLE_HAIR` times the major radius), when it is closed
 * or nearly so (its two ends are one condition), or when the fit would
 * move the curve by more than that hair.
 * @internal
 */
export function ellipseFitOntoVertices(curve: EllipseCurve, a: Vector3, b: Vector3): EllipseCurve {
    const e0 = pointOnEllipse(curve, 0);
    const e1 = pointOnEllipse(curve, 1);
    const forward = e0.distanceToSquared(a) + e1.distanceToSquared(b) <= e0.distanceToSquared(b) + e1.distanceToSquared(a);
    const [p0, p1] = forward ? [a, b] : [b, a];
    const d0 = p0.clone().sub(e0);
    const d1 = p1.clone().sub(e1);
    if (d0.lengthSq() === 0 && d1.lengthSq() === 0) return curve;
    const hair = ARC_END_ANGLE_HAIR * ellipseMajorRadius(curve);
    if (!(d0.length() <= hair && d1.length() <= hair)) return curve;
    const t0 = curve.startAngle;
    const t1 = curve.startAngle + curve.sweepAngle;
    const c0 = libm.cos(t0), s0 = libm.sin(t0), c1 = libm.cos(t1), s1 = libm.sin(t1);
    // The Gram matrix of f(θ) = (1, cos θ, sin θ) at the two ends is
    // [[2, g], [g, 2]] with g = 1 + cos(θ1 − θ0): singular for a closed curve.
    const g = 1 + c0 * c1 + s0 * s1;
    const det = 4 - g * g;
    if (!(det > ARC_END_ANGLE_HAIR)) return curve;
    const w0 = d0.clone().multiplyScalar(2).addScaledVector(d1, -g).divideScalar(det);
    const w1 = d1.clone().multiplyScalar(2).addScaledVector(d0, -g).divideScalar(det);
    const dc = w0.clone().add(w1);
    const du = w0.clone().multiplyScalar(c0).addScaledVector(w1, c1);
    const dv = w0.clone().multiplyScalar(s0).addScaledVector(w1, s1);
    // |Δc + ΔU cos θ + ΔV sin θ| bounds how far any point of the curve moves.
    if (dc.length() + du.length() + dv.length() > hair) return curve;
    return {
        ...curve,
        center: curve.center.clone().add(dc),
        axisU: curve.axisU.clone().add(du),
        axisV: curve.axisV.clone().add(dv),
    };
}
