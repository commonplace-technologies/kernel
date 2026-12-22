/**
 * An imprinted arc's ends put on the vertices it joins, where they miss
 * them by a hair. A stretch's ends come from the crossing solver, and
 * where one lands on an existing vertex on the circle (a corner the circle
 * was drawn through) the solver's angle was 1.5e-8 rad off the vertex's
 * own (found by the tool fuzzer). Where the vertices are a hair off the circle
 * across it too (an imported part whose edges meet a hole's wall 1e-11
 * off its circle, ABC 00064576), the arc is the circle through them
 * nearest its own: its center moved along the chord's bisector.
 *
 * An end may also turn along the circle by up to `reach` (a length: the
 * band the imprint matched the vertex in) where the vertex lies on the
 * circle within a hair across it: the arc stays on its own circle, so on
 * both surfaces it was solved on. A crossing at a patch's corner that the
 * circle passes through was solved 5.5e-5 rad (6.2e-8) short of the
 * corner, inside the band (ABC 0007-72586).
 */
import type { Vector3 } from '../math/linear';
import type { ArcCurve, EllipseCurve } from './EdgeCurve';
import { ellipseMajorRadius, pointOnEllipse, pointOnEllipseAtAngle, pointToEllipseAngle } from '../math/EllipseMath';
import { pointOnArc, pointToArcAngle } from '../math/ArcMath';
import { ARC_END_ANGLE_HAIR } from '../math/tolerances/halfEdge';
import { curveEndTolerance } from './CurveEndChecks';
import * as libm from '../math/fdlibm';

/**
 * `curve` through `a` and `b` (in either order), or `curve` itself when an
 * end, its center or its radius would move by more than a hair (an angle
 * of `ARC_END_ANGLE_HAIR`, a length of that times the radius; an end
 * on the circle, a length of `reach` along it).
 * @internal
 */
export function arcOntoVertices(curve: ArcCurve, a: Vector3, b: Vector3, reach = 0): ArcCurve {
    const forward = pointOnArc(curve, 0).distanceToSquared(a) <= pointOnArc(curve, 0).distanceToSquared(b);
    const [p0, p1] = forward ? [a, b] : [b, a];
    const HAIR = ARC_END_ANGLE_HAIR;
    let center = curve.center, radius = curve.radius, normal = curve.normal, refAxis = curve.refAxis;
    const chord = p1.clone().sub(p0);
    if (chord.lengthSq() > 0) {
        const e = chord.normalize();
        // Ends a hair off the arc's plane: the plane tilted about the chord's
        // square until it holds both, and the center put on it.
        const tilted = normal.clone().addScaledVector(e, -normal.dot(e));
        if (tilted.lengthSq() > 0 && tilted.normalize().angleTo(normal) <= HAIR) {
            const lift = p0.clone().sub(center).dot(tilted);
            if (lift !== 0 || !tilted.equals(normal)) {
                normal = tilted;
                refAxis = refAxis.clone().addScaledVector(tilted, -refAxis.dot(tilted)).normalize();
                center = center.clone().addScaledVector(tilted, lift);
            }
        }
        const mid = p0.clone().add(p1).multiplyScalar(0.5);
        const moved = center.clone().addScaledVector(e, -center.clone().sub(mid).dot(e));
        const r = moved.distanceTo(p0);
        if (moved.distanceTo(curve.center) <= HAIR * curve.radius && Math.abs(r - curve.radius) <= HAIR * curve.radius) {
            center = moved;
            radius = r;
        }
    } else {
        const r = p0.distanceTo(curve.center);
        if (Math.abs(r - curve.radius) <= HAIR * curve.radius) radius = r;
    }
    const fitted: ArcCurve = { ...curve, center, radius, normal, refAxis };
    const turn = (d: number) => libm.atan2(libm.sin(d), libm.cos(d));
    const d0 = turn(pointToArcAngle(fitted, p0) - curve.startAngle);
    const d1 = turn(pointToArcAngle(fitted, p1) - (curve.startAngle + curve.sweepAngle));
    const onCircle = (p: Vector3) => Math.abs(p.distanceTo(fitted.center) - radius) <= HAIR * radius;
    const turnMax = (p: Vector3) => (onCircle(p) ? Math.max(HAIR, reach / radius) : HAIR);
    if (Math.abs(d0) > turnMax(p0) || Math.abs(d1) > turnMax(p1)) return curve;
    if (d0 === 0 && d1 === 0 && center === curve.center && radius === curve.radius && normal === curve.normal) return curve;
    return {
        ...curve,
        center: center.clone(),
        radius,
        normal: normal.clone(),
        refAxis: refAxis.clone(),
        startAngle: curve.startAngle + d0,
        sweepAngle: curve.sweepAngle + d1 - d0,
    };
}

/**
 * The ellipse analog of {@link arcOntoVertices}, ends only: `curve` with
 * each end turned along its own ellipse onto the vertex it joins, where
 * the turned end lands on the vertex (within validator rule 26's band),
 * moves no farther than twice the gap it closes or `reach`, and turns by
 * at most a hair (an angle of `ARC_END_ANGLE_HAIR`) or twice `reach` along
 * the curve; the sweep keeps its sense. Else `curve` itself. A plane section
 * of a cylinder that ends where it touches the other face's edge (a box
 * corner on the cylinder, its vertical edge tangent to the wall) is
 * clipped only to the square root of rounding: its end was 1.8e-8 rad
 * short of the corner, which lies on the ellipse. The bounds are lengths,
 * not the angle alone: a nearly flat ellipse (ABC 00060088: 5e5 across,
 * a sweep of 1.2e-9 rad, standing in for a short straight seam) reads a
 * vertex 9e-11 off its end as 5.6e-8 rad away, a turn that reverses it.
 * @internal
 */
export function ellipseOntoVertices(curve: EllipseCurve, a: Vector3, b: Vector3, reach = 0): EllipseCurve {
    const forward = pointOnEllipse(curve, 0).distanceToSquared(a) <= pointOnEllipse(curve, 0).distanceToSquared(b);
    const [p0, p1] = forward ? [a, b] : [b, a];
    const size = ellipseMajorRadius(curve);
    if (!(size > 0)) return curve;
    const band = curveEndTolerance([a, b, curve.center.clone().addScalar(size), curve.center.clone().subScalar(size)]);
    const turn = (d: number) => libm.atan2(libm.sin(d), libm.cos(d));
    // `reach` is a length along the curve: read as an angle at the end's
    // own speed (|dP/dθ|), not the major radius's, which is the fastest the
    // ellipse runs and so the least turn. Twice it: a clipped end lies up
    // to a band past the face it was clipped to (`clipToFacesOf` reads a
    // point within the band of the face's loop as on it), and the vertex up
    // to a band from the true point.
    const speedAt = (at: number): number => curve.axisU.clone().multiplyScalar(-libm.sin(at)).addScaledVector(curve.axisV, libm.cos(at)).length();
    const delta = (p: Vector3, at: number): number | null => {
        const th = pointToEllipseAngle(curve, p);
        const d = turn(th - at);
        if (d === 0) return 0;
        if (Math.abs(d) > Math.max(ARC_END_ANGLE_HAIR, 2 * reach / speedAt(at))) return null;
        const was = pointOnEllipseAtAngle(curve, at), now = pointOnEllipseAtAngle(curve, at + d);
        if (now.distanceTo(p) > band || now.distanceTo(was) > Math.max(reach, 2 * was.distanceTo(p))) return null;
        return d;
    };
    const d0 = delta(p0, curve.startAngle);
    const d1 = delta(p1, curve.startAngle + curve.sweepAngle);
    if (d0 === null || d1 === null || (d0 === 0 && d1 === 0)) return curve;
    const sweep = curve.sweepAngle + d1 - d0;
    if (Math.sign(sweep) !== Math.sign(curve.sweepAngle)) return curve;
    return { ...curve, startAngle: curve.startAngle + d0, sweepAngle: sweep };
}
